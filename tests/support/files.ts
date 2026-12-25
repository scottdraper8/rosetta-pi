import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import type { TestEnv } from "./env.ts";
import { json } from "./env.ts";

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

export function claudeSettings(
  env: TestEnv,
  path: string,
  events: Record<string, MatcherGroup[]>,
  extra: Record<string, unknown> = {},
): string {
  return env.write(path, json({ ...extra, hooks: groups(events) }));
}

export function grokHookFile(env: TestEnv, name: string, events: Record<string, MatcherGroup[]>) {
  return env.write(join(env.grokHome, "hooks", `${name}.json`), json({ hooks: groups(events) }));
}

export function disableGrokClaudeCompat(env: TestEnv): void {
  env.write(
    join(env.grokHome, "config.toml"),
    "[compat.claude]\nskills = false\nrules = false\nagents = false\nmcps = false\nhooks = false\n",
  );
}

export function antigravityHooks(
  path: string,
  env: TestEnv,
  spec: Record<string, Record<string, unknown>>,
): string {
  return env.write(path, json(spec));
}

export function saveTrust(env: TestEnv, cwd: string, trusted: boolean): void {
  new ProjectTrustStore(env.agentDir).set(cwd, trusted);
}
