import type { Usage } from "@vmbridge/contracts";

/**
 * When a VM has room for one more top-level thread. CPU use is no guide: it is full at 2 turns and cannot tell
 * 2 from 20. CPU pressure (PSI) can: it is the share of time some task waited for a CPU, which stays low while
 * turns mostly wait on their model and climbs once builds and tests queue for cores. A load test on 2 vCPU / 8 GB
 * with each turn installing, testing and building found timing-sensitive tests failing from 3 turns per vCPU, so
 * a VM stops taking threads once tasks wait for a CPU 20% of the time.
 */
export const maxCpuPressure = 20;
/** Memory PSI at which `highMemory` calls a VM short of memory: tasks stall on it 10% of the time. */
export const maxMemoryPressure = 10;
/** Without a CPU pressure reading (no PSI), the turn count from the load test is all there is. */
export const turnsPerVcpu = 2;
/** Even with low pressure, at most this many turns per vCPU, so turns that all wake at once cannot swamp it. */
export const maxTurnsPerVcpu = 4;
/** Used memory leaves out what the kernel can reclaim, so this leaves room for another turn. */
export const maxMemoryUsed = 0.8;
/**
 * Memory set aside for each thread placed since the last reading (and the 30 s before it, while it starts up),
 * so a batch of threads placed at once does not all fit under one reading taken before any of them ran.
 */
export const memoryPerNewTurn = 1024 ** 3;
export const minDiskFree = 3 * 1024 ** 3;
/** A project gets at most this many VMs, so a miscount can never create VMs without end. */
export const maxVmsPerProject = 8;
/** After a failed attempt to add a VM (quota, billing), new threads stop trying for this long. */
export const overflowRetryMs = 10 * 60_000;

/** What VM Bridge knows about one of a project's VMs when placing a thread. Unknown readings are null. */
export interface VmLoad {
  vmId: string;
  /** Connected now. A VM that is not has no running turns. */
  awake: boolean;
  /** Turns running, queued or waiting on an approval, plus threads just placed there that have not shown up yet. */
  turns: number;
  vcpus: number;
  memory: Usage | null;
  disk: Usage | null;
  /** CPU PSI `some avg10`, 0 to 100. Null without PSI, or while the VM sleeps. */
  cpuPressure: number | null;
  /** Memory PSI `some avg10`, 0 to 100. */
  memoryPressure: number | null;
  /** Threads placed here that the last memory reading cannot show yet (see `memoryPerNewTurn`). */
  starting: number;
}

export type Choice = { kind: "use"; load: VmLoad; room: boolean } | { kind: "create" };

/** Why a VM has no room for another thread, or null when it has room. */
export function fullBecause(load: VmLoad): "turns" | "cpu" | "memory" | "disk" | null {
  const turnCap = (load.cpuPressure === null ? turnsPerVcpu : maxTurnsPerVcpu) * load.vcpus;
  if (load.turns >= turnCap) return "turns";
  if (load.cpuPressure !== null && load.cpuPressure >= maxCpuPressure) return "cpu";
  if (load.memoryPressure !== null && load.memoryPressure >= maxMemoryPressure) return "memory";
  if (load.memory && load.memory.used + load.starting * memoryPerNewTurn >= load.memory.total * maxMemoryUsed) return "memory";
  if (load.disk && load.disk.total - load.disk.used < minDiskFree) return "disk";
  return null;
}

export const hasRoom = (load: VmLoad) => fullBecause(load) === null;

const share = (load: VmLoad) => load.turns / load.vcpus;
const leastLoadedAwake = (loads: readonly VmLoad[]) => loads.filter((load) => load.awake).sort((a, b) => share(a) - share(b));

/** The least loaded awake VM with room, else the first sleeping one with room. */
export function roomiest(loads: readonly VmLoad[]) {
  return leastLoadedAwake(loads).find(hasRoom) ?? loads.find((load) => !load.awake && hasRoom(load));
}

/**
 * Where a new top-level thread goes, given its project's VMs with the primary first: the least loaded awake
 * VM with room, else a sleeping one with room, else another VM when allowed, else the least loaded awake VM
 * (the primary when none is awake) even without room. Null when there is no VM and none may be added.
 */
export function choose(loads: readonly VmLoad[], canCreate: boolean): Choice | null {
  const roomy = roomiest(loads);
  if (roomy) return { kind: "use", load: roomy, room: true };
  if (canCreate) return { kind: "create" };
  const fallback = leastLoadedAwake(loads)[0] ?? loads[0];
  return fallback ? { kind: "use", load: fallback, room: false } : null;
}

/** Shown on a thread placed on a VM without room. */
export function busyNotice(load: VmLoad) {
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  switch (fullBecause(load)) {
    case "cpu":
      return `This VM's threads are waiting on its ${plural(load.vcpus, "vCPU")} ${Math.round(load.cpuPressure ?? 0)}% of the time, so this one may be slow.`;
    case "memory":
      if (load.memory && load.memory.used >= load.memory.total * maxMemoryUsed) {
        return `This VM is using ${Math.round((load.memory.used / load.memory.total) * 100)}% of its memory, so this one may be slow.`;
      }
      return "This VM is short of memory, so this one may be slow.";
    case "disk":
      return "This VM is low on disk space, so this thread may fail to write files.";
    default:
      return `This VM is running ${plural(load.turns, "thread")} on ${plural(load.vcpus, "vCPU")}, so this one may be slow.`;
  }
}

/** The vCPU count a provider's size label states, such as "2 vCPU, 8 GB". */
export const labelVcpus = (label: string) => Number(/(\d+(?:\.\d+)?) vCPU/.exec(label)?.[1] ?? 1);
