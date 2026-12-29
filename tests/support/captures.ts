import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "./source.ts";

export interface CapturedHook {
  event: string;
  index: number;
  mark?: string;
  cwd: string;
  env: Record<string, string>;
  payload: Record<string, unknown>;
  reply: { stdout?: unknown; stderr?: string; exit?: number; envFile?: string };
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

export interface ClaudeCapture {
  scenario: string;
  claude: string;
  cwd: string;
  prompt: string;
  args: string[];
  files: Record<string, string>;
  home?: Record<string, string>;
  outside?: Record<string, string>;
  settings: Record<string, Record<string, unknown>>;
  hooks: CapturedHook[];
  messages: Record<string, unknown>[];
  context: Record<string, unknown>[];
}

export function claudeCapture(scenario: string): ClaudeCapture {
  const file = join(repoRoot, "evidence", "captures", "claude-capture", `${scenario}.json`);
  return JSON.parse(readFileSync(file, "utf8")) as ClaudeCapture;
}

export interface CodexListedHook {
  key: string;
  eventName: string;
  command: string;
  matcher: string | null;
  sourcePath: string;
  source: string;
  enabled: boolean;
  currentHash: string;
  trustStatus: string;
  [field: string]: unknown;
}

export interface CodexHookList {
  hooks: CodexListedHook[];
  warnings: string[];
  errors: unknown[];
}

export interface CodexPromptInput {
  messages: Array<{ type: string; role?: string; content?: unknown }>;
  agentTypes: string | null;
}

export interface CodexCapture {
  scenario: string;
  codex: string;
  model: string;
  cwd: string;
  prompt: string | null;
  projectTrust: "trusted" | "untrusted" | "unset";
  files: Record<string, string>;
  codexHome?: Record<string, string>;
  codexHomeName?: string;
  home?: Record<string, string>;
  outside?: Record<string, string>;
  links?: Record<string, string>;
  config: string;
  lateConfig?: string;
  hookFiles: Record<
    string,
    Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>>
  >;
  hookList?: {
    before: CodexHookList;
    writes: Record<string, Record<string, unknown>>;
    after: CodexHookList;
  };
  hooks: CapturedHook[];
  events: Record<string, unknown>[];
  transcript: Array<{
    type: string;
    role?: string;
    content?: unknown;
    output?: unknown;
    input?: unknown;
    name?: string;
  }>;
  stderr: string[];
  promptInput?: Record<string, CodexPromptInput>;
}

export function codexCapture(scenario: string): CodexCapture {
  const file = join(repoRoot, "evidence", "captures", "codex-capture", `${scenario}.json`);
  return JSON.parse(readFileSync(file, "utf8")) as CodexCapture;
}

export const capturedPayloads = (capture: Pick<Capture, "hooks">, event: string) =>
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
