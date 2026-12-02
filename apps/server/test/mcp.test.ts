import { describe, expect, test } from "bun:test";
import { claudeServers, codexConfig, mcpServerProblem, opencodeConfig, remoteServers } from "../src/vm/mcp.ts";

const servers = { local: {}, remote: remoteServers([{ name: "open", url: "https://open.example/mcp", tokenVar: null }]) };

describe("remote MCP servers from the dashboard", () => {
  test("one without a key variable gets no Authorization header", () => {
    expect(claudeServers(servers)).toEqual({ open: { type: "http", url: "https://open.example/mcp" } });
    expect(Bun.TOML.parse(codexConfig(servers))).toEqual({ mcp_servers: { open: { url: "https://open.example/mcp" } } });
    expect(JSON.parse(opencodeConfig(servers)).mcp).toEqual({ open: { type: "remote", url: "https://open.example/mcp", oauth: false, enabled: true } });
  });

  test.each([
    [{ name: "hub", url: "https://hub.example/mcp", tokenVar: "HUB_MCP_TOKEN" }, null],
    [{ name: "local-dev_2", url: "http://10.0.0.2:3000/mcp", tokenVar: null }, null],
    [{ name: "has space", url: "https://hub.example/mcp", tokenVar: null }, "Name it with letters, digits, - and _, at most 64."],
    [{ name: "a.b", url: "https://hub.example/mcp", tokenVar: null }, "Name it with letters, digits, - and _, at most 64."],
    [{ name: "kubi", url: "https://hub.example/mcp", tokenVar: null }, "kubi is reserved for VM Bridge's own tools."],
    [{ name: "hub", url: "hub.example/mcp", tokenVar: null }, "Give the server's full URL, such as https://example.com/mcp."],
    [{ name: "hub", url: "ftp://hub.example/mcp", tokenVar: null }, "The URL must start with https:// or http://."],
    [{ name: "hub", url: "https://hub.example/mcp", tokenVar: "KUBI_API_KEY" }, "Key variable: KUBI_API_KEY is reserved. VM Bridge or the VM sets it."],
    [{ name: "hub", url: "https://hub.example/mcp", tokenVar: "1BAD" }, "Key variable: Use letters, digits and underscores, not starting with a digit."],
  ])("checks %o", (server, problem) => {
    expect(mcpServerProblem(server)).toBe(problem);
  });
});
