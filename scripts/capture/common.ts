import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export interface Reply {
  stdout?: Json;
  stderr?: string;
  exit?: number;
  envFile?: string;
}
export interface HookRecord {
  event: string;
  index: number;
  mark?: string;
  cwd: string;
  env: Record<string, string>;
  payload: Json;
  reply: Reply;
}
export type Walk = (value: Json, key?: string) => Json;

export const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const recorder = join(root, "scripts", "capture", "recorder.mjs");

export const field = (value: Json | undefined, key: string): Json | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value[key] : undefined;
export const need = (ok: boolean, why: string) => (ok ? undefined : why);

export function run(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  input?: string,
) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: 300_000,
    maxBuffer: 64 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });
  if (result.error) throw result.error;
  return result;
}

export function which(command: string): string {
  if (command.includes("/")) return command;
  const found = spawnSync("/usr/bin/which", [command], { encoding: "utf8" }).stdout.trim();
  if (!found) throw new Error(`${command} is not on PATH`);
  return found;
}

export function writeTree(dir: string, files: Record<string, string>, base: string) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text.split("<capture>").join(base));
  }
}

export function linkTree(dir: string, links: Record<string, string>) {
  for (const [link, target] of Object.entries(links)) {
    mkdirSync(dirname(join(dir, link)), { recursive: true });
    symlinkSync(target, join(dir, link));
  }
}

export function readRecords(dir: string): HookRecord[] {
  const file = join(dir, "records.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const record = JSON.parse(line) as Omit<HookRecord, "payload"> & { stdin: string };
      let payload: Json;
      try {
        payload = JSON.parse(record.stdin) as Json;
      } catch {
        payload = record.stdin;
      }
      const { stdin: _stdin, ...rest } = record;
      return { ...rest, payload };
    });
}

export function jsonLines(text: string): Json[] {
  return text
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => JSON.parse(line) as Json);
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g;
const VOLATILE_NUMBERS = new Set([
  "durationMs",
  "duration_ms",
  "duration_api_ms",
  "createdAtMs",
  "total_bytes",
  "input_tokens",
  "output_tokens",
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
  "inputTokens",
  "outputTokens",
  "cacheReadInputTokens",
  "cacheCreationInputTokens",
  "reasoningTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "modelCalls",
  "total_cost_usd",
  "costUsd",
]);

export function normalizer(
  pairs: ReadonlyArray<readonly [string, string]>,
  extra: {
    volatile?: ReadonlySet<string>;
    patterns?: ReadonlyArray<readonly [RegExp, string]>;
  } = {},
): Walk {
  const text = (value: string) => {
    let out = value;
    for (const [from, to] of pairs) out = out.split(from).join(to);
    for (const [pattern, to] of extra.patterns ?? []) out = out.replace(pattern, to);
    return out.replace(TIMESTAMP, "<timestamp>").replace(UUID, "<uuid>");
  };
  const volatile = (key: string) => VOLATILE_NUMBERS.has(key) || extra.volatile?.has(key);
  const walk: Walk = (value, key) => {
    if (typeof value === "string") return text(value);
    if (typeof value === "number" && key && volatile(key)) return "<number>";
    if (Array.isArray(value)) return value.map((item) => walk(item));
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [text(k), walk(v, k)]));
    return value;
  };
  return walk;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export interface Recorded<R> {
  raw: R;
  base: string;
  walk: Walk;
  document: () => Record<string, Json>;
}

export interface CaptureRun<S extends { name: string }, R> {
  system: string;
  artifact: string;
  script: string;
  version: string;
  scenarios: readonly S[];
  capture: (scenario: S) => Recorded<R> | Promise<Recorded<R>>;
  expect: (scenario: S, raw: R) => string | undefined;
  guard?: (text: string) => string | undefined;
}

export async function captureAll<S extends { name: string }, R>(options: CaptureRun<S, R>) {
  const { system, artifact, version } = options;
  const outDir = join(root, "evidence", "captures", artifact);
  const ledgerFile = join(root, "evidence", `${system}.json`);
  const attempts = Number(process.env.CAPTURE_ATTEMPTS ?? 3);
  const failedDir = process.env.CAPTURE_FAILED_DIR;
  const ledger = JSON.parse(readFileSync(ledgerFile, "utf8"));
  const binary = Object.entries(
    ledger.artifacts as Record<string, { kind: string; version?: string }>,
  ).find(([, a]) => a.kind === "binary" && a.version === version);
  if (!binary) throw new Error(`no ${system} binary artifact at ${version} in ${ledgerFile}`);
  const only = new Set(process.argv.slice(2));
  const unknown = [...only].filter((name) => !options.scenarios.some((s) => s.name === name));
  if (unknown.length) throw new Error(`unknown scenarios: ${unknown.join(", ")}`);
  const chosen = options.scenarios.filter((s) => only.size === 0 || only.has(s.name));
  mkdirSync(outDir, { recursive: true });
  if (only.size === 0) for (const file of readdirSync(outDir)) rmSync(join(outDir, file));
  for (const scenario of chosen) {
    let problem: string | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const { raw, base, walk, document } = await options.capture(scenario);
      problem = options.expect(scenario, raw);
      if (problem === undefined) {
        const text = `${JSON.stringify(document(), null, 2)}\n`;
        const leak = options.guard?.(text);
        rmSync(base, { recursive: true, force: true });
        if (leak) throw new Error(`${scenario.name}: ${leak}`);
        writeFileSync(join(outDir, `${scenario.name}.json`), text);
        console.log(`captured ${scenario.name} (attempt ${attempt})`);
        break;
      }
      console.log(`${scenario.name}: attempt ${attempt} did not hold: ${problem}`);
      if (failedDir)
        writeFileSync(
          join(failedDir, `${scenario.name}-${attempt}.json`),
          `${JSON.stringify(walk(raw as unknown as Json), null, 2)}\n`,
        );
      rmSync(base, { recursive: true, force: true });
    }
    if (problem !== undefined) throw new Error(`${scenario.name}: ${problem}`);
  }
  const files = Object.fromEntries(
    readdirSync(outDir)
      .sort()
      .map((file) => [file, sha256(readFileSync(join(outDir, file), "utf8"))]),
  );
  const existing = ledger.artifacts[artifact] ?? {};
  ledger.artifacts[artifact] = {
    ...existing,
    kind: "capture",
    binary: binary[0],
    version,
    captured: new Date().toISOString().slice(0, 10),
    script: options.script,
    files,
  };
  writeFileSync(ledgerFile, `${JSON.stringify(ledger, null, 2)}\n`);
  console.log(
    `evidence/${system}.json ${artifact}: ${Object.keys(files).length} files at ${version}`,
  );
}
