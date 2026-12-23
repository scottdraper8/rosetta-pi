import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import type { TestEnv } from "./env.ts";
import { json } from "./env.ts";

/** A hook handler; `type` defaults to `command`. */
export interface CommandHook {
  type?: string;
  command?: string;
  [field: string]: unknown;
}

export interface MatcherGroup {
  matcher?: string;
  hooks: CommandHook[];
}

const groups = (events: Record<string, MatcherGroup[]>) =>
  Object.fromEntries(
    Object.entries(events).map(([event, list]) => [
      event,
      list.map((group) => ({
        ...group,
        hooks: group.hooks.map((hook) => ({ type: "command", ...hook })),
      })),
    ]),
  );

/** A Claude Code settings file (`hooks` in the documented matcher-group shape) plus other keys. */
export function claudeSettings(
  env: TestEnv,
  path: string,
  events: Record<string, MatcherGroup[]>,
  extra: Record<string, unknown> = {},
): string {
  return env.write(path, json({ ...extra, hooks: groups(events) }));
}

/** A Grok hook file in `~/.grok/hooks/` (Grok 1.0.116 user guide, "The Hook JSON Format"). */
export function grokHookFile(env: TestEnv, name: string, events: Record<string, MatcherGroup[]>) {
  return env.write(join(env.grokHome, "hooks", `${name}.json`), json({ hooks: groups(events) }));
}

/**
 * Grok scans Claude settings files for hooks, rules and skills by default (Grok 1.0.116 user guide,
 * "Harness compatibility"); turning that off keeps a Claude observation attributable to the Claude
 * harness alone.
 */
export function disableGrokClaudeCompat(env: TestEnv): void {
  env.write(
    join(env.grokHome, "config.toml"),
    "[compat.claude]\nskills = false\nrules = false\nagents = false\nmcps = false\nhooks = false\n",
  );
}

/**
 * An Antigravity hooks.json: `{ <hookName>: { <Event>: [...] } }`; tool events take matcher groups,
 * other events flat handler lists (AG-13).
 */
export function antigravityHooks(
  path: string,
  env: TestEnv,
  spec: Record<string, Record<string, unknown>>,
): string {
  return env.write(path, json(spec));
}

/** Pi's own saved project-trust decision (D3 decision source 1). */
export function saveTrust(env: TestEnv, cwd: string, trusted: boolean): void {
  new ProjectTrustStore(env.agentDir).set(cwd, trusted);
}
