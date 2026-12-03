import { EventEmitter } from "node:events";
import { describe, expect, test } from "bun:test";
import { Clients } from "../src/auth/clients.ts";
import { openDatabase } from "../src/bun/sqlite.ts";
import type { Fleet } from "../src/fleet.ts";
import { T3Gateway } from "../src/gateway/http.ts";
import { Hub } from "../src/gateway/hub.ts";
import { Rpc } from "../src/gateway/rpc.ts";
import type { Wire } from "../src/gateway/types.ts";
import { Settings } from "../src/settings.ts";
import { Store } from "../src/store.ts";
import type { Traffic } from "../src/traffic.ts";
import type { Backend } from "../src/vm/backend.ts";
import { testEncryption } from "./key.ts";

const unmeasured = { get: () => null, lastDisk: () => null };
const traffic = { record: () => {}, refused: () => {} } as unknown as Traffic;

/** A VM's T3 server answering the diff endpoint, recording what it was asked. */
function fakeVm() {
  const asked: { path: string; body: Wire }[] = [];
  const backend = {
    http: async (path: string, init: RequestInit) => {
      asked.push({ path, body: JSON.parse(String(init.body)) as Wire });
      return Response.json({ patch: "diff --git a/x b/x", truncated: false, nextCursor: null });
    },
  } as unknown as Backend;
  return { asked, backend };
}

/** Project p1 is on vm1 (primary, sleeping) and vm2. p2 is on no VM. The test gives the fleet whichever VMs are awake. */
function setup(backends: Record<string, Backend | undefined>) {
  const store = new Store(openDatabase(":memory:"), testEncryption);
  store.insertVm({ id: "vm1", provider: "boxd", name: "vm1", size: "medium", state: "sleeping", createdAt: 0 });
  store.insertVm({ id: "vm2", provider: "boxd", name: "vm2", size: "medium", state: "ready", createdAt: 0 });
  store.insertProject({ id: "p1", url: "https://github.com/acme/app.git", branch: null, title: "app", createdAt: 0 });
  store.insertProject({ id: "p2", url: "https://github.com/acme/other.git", branch: null, title: "other", createdAt: 0 });
  store.addProjectVm("p1", "vm1");
  store.addProjectVm("p1", "vm2");
  const woken: string[] = [];
  const fleet = Object.assign(new EventEmitter(), {
    backend: (id: string) => backends[id],
    connected: () => Object.keys(backends).filter((id) => backends[id]),
    lease: () => () => {},
    ensure: (id: string) => {
      woken.push(id);
      return new Promise(() => {});
    },
  }) as unknown as Fleet;
  const hub = new Hub(store, new Settings(store.db), fleet, traffic, unmeasured);
  const clients = new Clients(store.db);
  const gateway = new T3Gateway(hub, new Rpc(hub, {} as never, {} as never, traffic, () => false), clients);
  const bearer = clients.exchange(clients.createLink("Laptop").token)!;
  const diff = async (payload: Wire) => {
    const request = new Request("http://bridge/api/pull-requests/diff", {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const response = (await gateway.fetch(request, () => null, () => null))!;
    return { status: response.status, body: (await response.json()) as Wire };
  };
  const close = () => {
    gateway.close();
    hub.close();
  };
  return { diff, woken, close };
}

const ref = { projectId: "p1", repository: "acme/app", number: 7 };

describe("a pull request's diff", () => {
  test("is read from an awake VM of its project when the primary sleeps, waking none", async () => {
    const vm2 = fakeVm();
    const { diff, woken, close } = setup({ vm2: vm2.backend });
    const { status, body } = await diff({ ...ref, cursor: "c1" });
    expect(status).toBe(200);
    expect(body).toEqual({ patch: "diff --git a/x b/x", truncated: false, nextCursor: null });
    expect(vm2.asked).toEqual([{ path: "/api/pull-requests/diff", body: { ...ref, cursor: "c1" } }]);
    expect(woken).toEqual([]);
    close();
  });

  test("with every VM of its project asleep starts waking the primary and answers at once, as T3's error", async () => {
    const { diff, woken, close } = setup({});
    const { status, body } = await diff(ref);
    expect(status).toBe(502);
    expect(body).toMatchObject({ _tag: "PullRequestOperationError", operation: "diff" });
    expect(String(body.detail)).toContain("Waking this project's VM.");
    expect(woken).toEqual(["vm1"]);

    const other = await diff({ ...ref, projectId: "p2" });
    expect(String(other.body.detail)).toBe("This project is not on a VM yet.");
    close();
  });
});
