import { useState } from "react";
import { toast } from "sonner";
import { HugeiconsIcon } from "@hugeicons/react";
import { Add01Icon, Delete02Icon, PencilEdit02Icon } from "@hugeicons/core-free-icons";
import type { McpServer, Overview } from "@vmbridge/contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAction } from "@/hooks/use-action";
import { api } from "./api.ts";
import { Section } from "./Page.tsx";

/**
 * Remote MCP servers every VM's agents get. A server's key is an environment variable from the section above, named
 * here, so it stays write-only like the other values.
 */
export function McpServers({ overview }: { overview: Overview }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [tokenVar, setTokenVar] = useState("");
  const action = useAction();
  const key = name.trim();
  const exists = overview.mcpServers.some((server) => server.name === key);
  const variable = tokenVar.trim();
  const missing = variable !== "" && !overview.env.includes(variable);

  const edit = (server: McpServer) => {
    setName(server.name);
    setUrl(server.url);
    setTokenVar(server.tokenVar ?? "");
  };

  const remove = (target: string) =>
    void action.run(() => api(`/mcp/${encodeURIComponent(target)}`, { method: "DELETE" })).then((ok) => ok && toast.success(`${target} removed from every VM's agents.`));

  return (
    <Section title="MCP servers" actions={overview.mcpServers.length > 0 && <Badge variant="secondary">{overview.mcpServers.length}</Badge>}>
      <div className="flex flex-col gap-3">
        <div className="divide-y overflow-hidden rounded-xl border bg-card">
          {overview.mcpServers.map((server) => (
            <div key={server.name} className="flex items-center gap-3 py-2 pr-2 pl-3.5">
              <div className="min-w-0 flex-1">
                <code className="block truncate font-mono text-sm">{server.name}</code>
                <span className="block truncate text-[13px] text-muted-foreground">{server.url}</span>
              </div>
              {server.tokenVar ? (
                <Badge variant={overview.env.includes(server.tokenVar) ? "outline" : "destructive"} className="font-mono">
                  {server.tokenVar}
                </Badge>
              ) : (
                <span className="text-[13px] text-faint">No key</span>
              )}
              <div className="flex">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={`Change ${server.name}`} className="text-muted-foreground" disabled={action.busy} onClick={() => edit(server)}>
                      <HugeiconsIcon icon={PencilEdit02Icon} strokeWidth={1.75} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Change</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove ${server.name}`}
                      className="text-muted-foreground hover:text-destructive"
                      disabled={action.busy}
                      onClick={() => remove(server.name)}
                    >
                      <HugeiconsIcon icon={Delete02Icon} strokeWidth={1.75} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Remove</TooltipContent>
                </Tooltip>
              </div>
            </div>
          ))}
          <form
            className="flex flex-col gap-2 bg-muted/30 p-3 sm:flex-row sm:items-start"
            // The fields stay read-only while a save is pending, so clearing them after it cannot drop a newer draft.
            onSubmit={(event) => {
              event.preventDefault();
              void action
                .run(() => api(`/mcp/${encodeURIComponent(key)}`, { method: "PUT", body: { url, tokenVar: variable || null } }))
                .then((ok) => {
                  if (!ok) return;
                  toast.success(`${key} saved. VMs get it as soon as nothing is running on them.`);
                  setName("");
                  setUrl("");
                  setTokenVar("");
                });
            }}
          >
            <Input
              aria-label="Name"
              placeholder="name"
              className="h-8 font-mono sm:w-32"
              autoComplete="off"
              spellCheck={false}
              value={name}
              readOnly={action.busy}
              onChange={(event) => setName(event.target.value)}
            />
            <Input
              aria-label="URL"
              placeholder="https://example.com/mcp"
              className="h-8 flex-1 font-mono"
              autoComplete="off"
              spellCheck={false}
              value={url}
              readOnly={action.busy}
              onChange={(event) => setUrl(event.target.value)}
            />
            <Input
              aria-label="Key variable"
              placeholder="KEY_VARIABLE"
              className="h-8 font-mono sm:w-40"
              autoComplete="off"
              spellCheck={false}
              value={tokenVar}
              readOnly={action.busy}
              onChange={(event) => setTokenVar(event.target.value)}
            />
            <Button type="submit" size="sm" className="h-8 px-3" disabled={action.busy || !key || !url.trim()}>
              {!exists && <HugeiconsIcon icon={Add01Icon} data-icon="inline-start" strokeWidth={2} />}
              {exists ? "Save" : "Add"}
            </Button>
          </form>
        </div>
        {action.error && <FieldError>{action.error}</FieldError>}
        {missing && <FieldError>{variable} is not set yet. Add it under Environment variables, or agents will send no key.</FieldError>}
        <p className="text-[13px] text-muted-foreground">
          Claude Code, Codex and OpenCode on every VM get these, over streamable HTTP. A server with a key variable gets{" "}
          <code className="font-mono">Authorization: Bearer</code> and the value of that variable, which only the VM&apos;s environment holds.
        </p>
      </div>
    </Section>
  );
}
