import { createHash } from "node:crypto";
import { EVENTS, HANDLER, TIMEOUTS, UNBOUND_EVENTS } from "./profile.js";

interface SharedDeclaration {
  timeout: number | undefined;
  statusMessage: string | undefined;
  onFailure: string | undefined;
  includeWorkspaceRoots: boolean;
  additionalContextLimit: number | undefined;
}

/** A command handler as Codex normalizes it before hashing. */
export interface CommandDeclaration extends SharedDeclaration {
  type: "command";
  command: string;
  async: boolean;
}

/** An mcp_tool handler as Codex normalizes it before hashing. */
export interface McpToolDeclaration extends SharedDeclaration {
  type: "mcp_tool";
  server: string;
  tool: string;
  input: Readonly<Record<string, unknown>>;
}

export type Declaration = CommandDeclaration | McpToolDeclaration;

export function eventLabel(event: string): string {
  return (
    EVENTS[event as keyof typeof EVENTS]?.label ??
    UNBOUND_EVENTS[event as keyof typeof UNBOUND_EVENTS]?.label ??
    event
  );
}

/** Whether Codex tests (and hashes) the matcher of this event. */
export function usesMatcher(event: string): boolean {
  const bound = EVENTS[event as keyof typeof EVENTS];
  if (bound) return bound.matcher !== "none";
  return UNBOUND_EVENTS[event as keyof typeof UNBOUND_EVENTS]?.matcher ?? false;
}

/** Codex's timeout in seconds: 600 by default with a 1 s floor, or 1..3 s for SessionEnd and Interrupt. */
export function timeoutSeconds(event: string, timeout: number | undefined): number {
  if ((TIMEOUTS.shortEvents as readonly string[]).includes(event))
    return Math.min(
      Math.max(timeout ?? TIMEOUTS.shortDefaultSeconds, TIMEOUTS.minSeconds),
      TIMEOUTS.shortMaxSeconds,
    );
  return Math.max(timeout ?? TIMEOUTS.defaultSeconds, TIMEOUTS.minSeconds);
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  return value;
}

/** Codex's `version_for_toml`: sha256 of the value as JSON with every object's keys sorted. */
export function versionForToml(value: unknown): string {
  return `sha256:${createHash("sha256")
    .update(JSON.stringify(sortKeys(value)))
    .digest("hex")}`;
}

/** Codex's `additionalContextLimit` after normalization, or undefined when it is not kept. */
function contextLimit(event: string, declaration: Declaration): number | undefined {
  const keeps = EVENTS[event as keyof typeof EVENTS]?.contextLimit ?? event === "SubagentStart";
  const limit = declaration.additionalContextLimit;
  if (limit === undefined || !keeps) return undefined;
  const clamped =
    declaration.type === "mcp_tool" && !(limit >= 1 && limit <= HANDLER.mcpContextLimitMax)
      ? HANDLER.mcpContextLimitMax
      : limit;
  return clamped === HANDLER.defaultContextLimit ? undefined : clamped;
}

/** The `trusted_hash` Codex expects for one handler of a matcher group. */
export function hookHash(
  event: string,
  matcher: string | undefined,
  declaration: Declaration,
): string {
  const handler: Record<string, unknown> =
    declaration.type === "command"
      ? { type: declaration.type, command: declaration.command, async: declaration.async }
      : {
          type: declaration.type,
          server: declaration.server,
          tool: declaration.tool,
          input: declaration.input,
        };
  handler.timeout = timeoutSeconds(event, declaration.timeout);
  if (declaration.statusMessage !== undefined) handler.statusMessage = declaration.statusMessage;
  if (declaration.onFailure !== undefined) handler.onFailure = declaration.onFailure;
  if (declaration.includeWorkspaceRoots) handler.includeWorkspaceRoots = true;
  const limit = contextLimit(event, declaration);
  if (limit !== undefined) handler.additionalContextLimit = limit;
  const identity: Record<string, unknown> = { event_name: eventLabel(event), hooks: [handler] };
  if (matcher !== undefined && usesMatcher(event)) identity.matcher = matcher;
  return versionForToml(identity);
}

/** The `[hooks.state]` key of a handler: `<source>:<event label>:<group>:<handler>`. */
export function hookKey(source: string, event: string, group: number, handler: number): string {
  return `${source}:${eventLabel(event)}:${group}:${handler}`;
}
