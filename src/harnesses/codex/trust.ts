import { createHash } from "node:crypto";
import { EVENTS, HANDLER, TIMEOUTS, UNBOUND_EVENTS } from "./profile.js";

/** A command handler as Codex normalizes it before hashing. */
export interface CommandDeclaration {
  command: string;
  timeout: number | undefined;
  async: boolean;
  statusMessage: string | undefined;
  onFailure: string | undefined;
  includeWorkspaceRoots: boolean;
  additionalContextLimit: number | undefined;
}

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

/** The `trusted_hash` Codex expects for one command handler of a matcher group. */
export function hookHash(
  event: string,
  matcher: string | undefined,
  declaration: CommandDeclaration,
): string {
  const handler: Record<string, unknown> = {
    type: HANDLER.runnableType,
    command: declaration.command,
    timeout: timeoutSeconds(event, declaration.timeout),
    async: declaration.async,
  };
  if (declaration.statusMessage !== undefined) handler.statusMessage = declaration.statusMessage;
  if (declaration.onFailure !== undefined) handler.onFailure = declaration.onFailure;
  if (declaration.includeWorkspaceRoots) handler.includeWorkspaceRoots = true;
  const limit = declaration.additionalContextLimit;
  const keepsLimit =
    EVENTS[event as keyof typeof EVENTS]?.contextLimit ?? event === "SubagentStart";
  if (limit !== undefined && keepsLimit && limit !== HANDLER.defaultContextLimit)
    handler.additionalContextLimit = limit;
  const identity: Record<string, unknown> = { event_name: eventLabel(event), hooks: [handler] };
  if (matcher !== undefined && usesMatcher(event)) identity.matcher = matcher;
  return versionForToml(identity);
}

/** The `[hooks.state]` key of a handler: `<source>:<event label>:<group>:<handler>`. */
export function hookKey(source: string, event: string, group: number, handler: number): string {
  return `${source}:${eventLabel(event)}:${group}:${handler}`;
}
