import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "./source.ts";

export interface CapturedHook {
  event: string;
  index: number;
  cwd: string;
  env: Record<string, string>;
  payload: Record<string, unknown>;
  reply: { stdout?: unknown; stderr?: string; exit?: number };
}

export interface Capture {
  scenario: string;
  grok: string;
  cwd: string;
  prompt: string | null;
  files: Record<string, string>;
  hooks: CapturedHook[];
  messages: Record<string, unknown>[];
}

export function grokCapture(scenario: string): Capture {
  const file = join(repoRoot, "evidence", "captures", "grok-capture", `${scenario}.json`);
  return JSON.parse(readFileSync(file, "utf8")) as Capture;
}

export const capturedPayloads = (capture: Capture, event: string) =>
  capture.hooks.filter((hook) => hook.event === event).map((hook) => hook.payload);

export function placeholders(
  value: unknown,
  pairs: ReadonlyArray<readonly [string, string]>,
): unknown {
  if (typeof value === "string")
    return pairs.reduce((text, [from, to]) => text.split(from).join(to), value);
  if (Array.isArray(value)) return value.map((item) => placeholders(item, pairs));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        placeholders(key, pairs) as string,
        placeholders(item, pairs),
      ]),
    );
  return value;
}
