import type { McpServer } from "@vmbridge/contracts";
import { envNameProblem, quote, root } from "./runtime.ts";

/**
 * The MCP servers VM Bridge registers with Claude Code, Codex and OpenCode on a VM: the screen tools on Kubi VMs (see
 * screen-tools.ts) and the remote servers set in the dashboard, on every VM. A remote server's key reaches the agents
 * only as the name of an environment variable, which the env file sets; the configs never hold it.
 */

export interface LocalServer {
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** Codex waits this long for the server to start. */
  startupTimeoutSec?: number;
}

export interface RemoteServer {
  url: string;
  /** The environment variable holding the bearer token, or null for a server that needs none. */
  tokenVar: string | null;
}

export interface AgentServers {
  local: Record<string, LocalServer>;
  remote: Record<string, RemoteServer>;
}

/** Names VM Bridge's own servers use, which the dashboard cannot give a server. */
export const reservedMcpNames = new Set(["browser", "desktop", "kubi"]);

const paths = () => ({
  opencode: `${root}/opencode.json`,
  claude: `${root}/claude/.claude.json`,
  /** The servers VM Bridge last set in `.claude.json`, so it can remove one that is gone. */
  claudeSet: `${root}/claude-mcp.json`,
  codexStaged: `${root}/codex-system.toml`,
  codex: "/etc/codex/config.toml",
});

/** The OpenCode config file VMs with MCP servers point OPENCODE_CONFIG at. OpenCode merges it with the user's own. */
export const opencodeConfigPath = () => paths().opencode;

/** Why a server from the dashboard cannot be saved, or null when it can. */
export function mcpServerProblem(server: McpServer) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(server.name)) return "Name it with letters, digits, - and _, at most 64.";
  if (reservedMcpNames.has(server.name)) return `${server.name} is reserved for VM Bridge's own tools.`;
  let url: URL;
  try {
    url = new URL(server.url);
  } catch {
    return "Give the server's full URL, such as https://example.com/mcp.";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "The URL must start with https:// or http://.";
  if (server.url.length > 2048) return "Use a URL of at most 2,048 characters.";
  if (server.tokenVar !== null) {
    const problem = envNameProblem(server.tokenVar);
    if (problem) return `Key variable: ${problem}`;
  }
  return null;
}

/** The dashboard's servers, as the agents' configs take them. */
export const remoteServers = (servers: McpServer[]): Record<string, RemoteServer> =>
  Object.fromEntries(servers.map(({ name, url, tokenVar }) => [name, { url, tokenVar }]));

/** Claude Code's user-level servers, in `.claude.json`. Claude expands `${VAR}` in headers when it connects. */
export function claudeServers({ local, remote }: AgentServers) {
  const entries: Record<string, unknown> = {};
  for (const [name, { command, args, env }] of Object.entries(local)) entries[name] = { type: "stdio", command, args, ...(env ? { env } : {}) };
  for (const [name, { url, tokenVar }] of Object.entries(remote)) {
    entries[name] = { type: "http", url, ...(tokenVar ? { headers: { Authorization: `Bearer \${${tokenVar}}` } } : {}) };
  }
  return entries;
}

/** Codex's system config, below the user's own config.toml, so VM Bridge owns the whole file. */
export function codexConfig({ local, remote }: AgentServers) {
  // JSON strings are valid TOML basic strings, and server names are bare keys (see `mcpServerProblem`).
  const string = (value: string) => JSON.stringify(value);
  const lines = ["# Written by VM Bridge, which replaces it each time the VM connects."];
  for (const [name, server] of Object.entries(local)) {
    lines.push("", `[mcp_servers.${name}]`, `command = ${string(server.command)}`, `args = [${server.args.map(string).join(", ")}]`);
    // Codex passes servers only a few variables of its own.
    if (server.env) lines.push(`env = { ${Object.entries(server.env).map(([key, value]) => `${key} = ${string(value)}`).join(", ")} }`);
    if (server.startupTimeoutSec) lines.push(`startup_timeout_sec = ${server.startupTimeoutSec}`);
  }
  for (const [name, { url, tokenVar }] of Object.entries(remote)) {
    lines.push("", `[mcp_servers.${name}]`, `url = ${string(url)}`);
    if (tokenVar) lines.push(`bearer_token_env_var = ${string(tokenVar)}`);
  }
  return `${lines.join("\n")}\n`;
}

/** OpenCode's config, which VMs with MCP servers name in OPENCODE_CONFIG. */
export function opencodeConfig({ local, remote }: AgentServers) {
  const mcp: Record<string, unknown> = {};
  for (const [name, { command, args, env }] of Object.entries(local)) {
    mcp[name] = { type: "local", command: [command, ...args], ...(env ? { environment: env } : {}), enabled: true };
  }
  for (const [name, { url, tokenVar }] of Object.entries(remote)) {
    mcp[name] = { type: "remote", url, oauth: false, ...(tokenVar ? { headers: { Authorization: `Bearer {env:${tokenVar}}` } } : {}), enabled: true };
  }
  return `${JSON.stringify({ $schema: "https://opencode.ai/config.json", mcp }, null, 2)}\n`;
}

/** The files to write. Codex's goes to VM Bridge's folder first; `agentMcpSetup` copies it into /etc. */
export function agentMcpFiles(servers: AgentServers): Record<string, string> {
  return { [paths().opencode]: opencodeConfig(servers), [paths().codexStaged]: codexConfig(servers) };
}

/**
 * Sets VM Bridge's servers in Claude Code's `.claude.json`, which Claude itself rewrites, and removes those VM Bridge
 * set before that are gone: the ones it recorded last time, and `drop`, for VMs set up before it recorded them. A
 * server the user changed is theirs and stays.
 */
const claudeMergeScript = `const fs = require("fs");
const [path, setPath, set, drop] = process.argv.slice(1).map((value, index) => (index > 1 ? JSON.parse(value) : value));
const read = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return error.code === "ENOENT" ? {} : undefined;
  }
};
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const write = (file, value) => {
  // A new name each time, as for \`put\`.
  const temp = file + ".vmbridge-" + require("crypto").randomUUID();
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\\n");
  fs.renameSync(temp, file);
};
const config = read(path);
if (!isObject(config)) process.exit(0);
const before = read(setPath);
const previous = { ...drop, ...(isObject(before) ? before : {}) };
const servers = { ...config.mcpServers };
for (const [name, server] of Object.entries(previous)) {
  if (!(name in set) && JSON.stringify(servers[name]) === JSON.stringify(server)) delete servers[name];
}
const next = { ...config, mcpServers: { ...servers, ...set } };
if (JSON.stringify(next) !== JSON.stringify(config)) write(path, next);
write(setPath, set);`;

/**
 * Shell lines registering the servers with Claude Code and Codex, after `agentMcpFiles` are written. Optional: the VM
 * sets up without them. Codex's system config needs root, which some providers give and others reach through sudo.
 */
export function agentMcpSetup(servers: AgentServers, drop: Record<string, unknown> = {}) {
  const { claude, claudeSet, codexStaged, codex } = paths();
  const install = `install -D -m 644 ${codexStaged} ${codex}`;
  return `agent_mcp() {
  mkdir -p ${root}/claude && node -e ${quote(claudeMergeScript)} ${claude} ${claudeSet} ${quote(JSON.stringify(claudeServers(servers)))} ${quote(JSON.stringify(drop))} || return 1
  cmp -s ${codexStaged} ${codex} || if [ "$(id -u)" = 0 ]; then ${install}; else sudo -n ${install}; fi
}
agent_mcp >&2 || echo "Could not register MCP servers with Claude Code and Codex. Setup goes on without them." >&2`;
}

/**
 * Shell lines for a VM that gets no servers: when VM Bridge set some there before, it empties the configs, so the agents
 * drop them. A VM that never had any is left alone.
 */
export function clearAgentMcp(drop: Record<string, unknown> = {}) {
  const none: AgentServers = { local: {}, remote: {} };
  const files = Object.entries(agentMcpFiles(none)).map(([path, text]) => `printf '%s' ${quote(text)} > ${path}`);
  return [`if [ -f ${paths().claudeSet} ]; then`, ...files, agentMcpSetup(none, drop), "fi"].join("\n");
}
