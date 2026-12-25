import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface OverrideRecord {
  selector: string;
  target: string;
  affected: string;
  advisories: string[];
  reason: string;
  created: string;
  expires: string;
}

export const OVERRIDES_FILE = ".github/security-overrides.json";

export function overrideRecords(root: string): OverrideRecord[] {
  const data = JSON.parse(readFileSync(join(root, OVERRIDES_FILE), "utf8")) as {
    overrides?: OverrideRecord[];
  };
  return data.overrides ?? [];
}

/** The `overrides:` block of pnpm-workspace.yaml, as selector to target. */
export function workspaceOverrides(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const block = /^overrides:\n((?:[ \t]+[^\n]*\n?)*)/m.exec(text)?.[1] ?? "";
  for (const line of block.split("\n")) {
    const match = /^\s+['"]?([^'"\s]+?)['"]?:\s*['"]?([^'"\s]+)['"]?\s*$/.exec(line);
    if (match) out.set(match[1] as string, match[2] as string);
  }
  return out;
}
