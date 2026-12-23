import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface HookRun {
  /** Raw stdin text. */
  raw: string;
  /** stdin parsed as JSON, or undefined when it is not JSON. */
  input: Record<string, unknown> | undefined;
  env: Record<string, string>;
  /** `pwd -P` inside the hook process. */
  cwd: string;
  argv: string[];
}

export interface HookScriptOptions {
  exit?: number;
  stdout?: string;
  stderr?: string;
  sleepSeconds?: number;
  /** Kill the script's own shell with this signal after recording (a crash). */
  signal?: "KILL" | "SEGV";
}

export interface HookScript {
  name: string;
  path: string;
  /** The script path for a `command` field, shell-quoted only when it needs quoting. */
  command: string;
  runs(): HookRun[];
}

export const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * Real `sh` hook scripts. Each run records stdin, environment, working directory and argv under
 * `<dir>/records/<name>/<n>/`, then sleeps, prints the configured stdout and stderr, and exits.
 * Completed runs append their name to `<dir>/records/order`, so completion order is observable.
 */
export class Recorder {
  readonly dir: string;
  readonly records: string;

  constructor(dir: string) {
    this.dir = dir;
    this.records = join(dir, "records");
    mkdirSync(this.records, { recursive: true });
  }

  script(name: string, options: HookScriptOptions = {}): HookScript {
    const path = join(this.dir, `${name}.sh`);
    const out = join(this.dir, `${name}.stdout`);
    const err = join(this.dir, `${name}.stderr`);
    const runs = join(this.records, name);
    writeFileSync(out, options.stdout ?? "");
    writeFileSync(err, options.stderr ?? "");
    const lines = [
      "#!/bin/sh",
      `d=${shellQuote(runs)}`,
      'mkdir -p "$d"',
      "i=0",
      'while ! mkdir "$d/$i" 2>/dev/null; do i=$((i+1)); done',
      'cat > "$d/$i/stdin.partial"',
      'env -0 > "$d/$i/env"',
      'pwd -P > "$d/$i/cwd"',
      `printf '%s\\0' "$0" "$@" > "$d/$i/argv"`,
      'mv "$d/$i/stdin.partial" "$d/$i/stdin"',
    ];
    if (options.sleepSeconds) lines.push(`sleep ${options.sleepSeconds}`);
    if (options.signal) lines.push(`kill -${options.signal} $$`);
    lines.push(
      `cat ${shellQuote(out)}`,
      `cat ${shellQuote(err)} >&2`,
      `printf '%s\\n' ${shellQuote(name)} >> ${shellQuote(join(this.records, "order"))}`,
      `exit ${options.exit ?? 0}`,
      "",
    );
    writeFileSync(path, lines.join("\n"), { mode: 0o755 });
    const command = /^[\w./-]+$/.test(path) ? path : shellQuote(path);
    return { name, path, command, runs: () => readRuns(runs) };
  }

  /** Names of scripts in the order their runs completed. */
  completionOrder(): string[] {
    const file = join(this.records, "order");
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  }
}

function readRuns(dir: string): HookRun[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((entry) => existsSync(join(dir, entry, "stdin")))
    .sort((a, b) => Number(a) - Number(b))
    .map((entry) => {
      const raw = readFileSync(join(dir, entry, "stdin"), "utf8");
      let input: Record<string, unknown> | undefined;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          input = parsed as Record<string, unknown>;
        }
      } catch {
        input = undefined;
      }
      const env: Record<string, string> = {};
      for (const pair of readFileSync(join(dir, entry, "env"), "utf8").split("\0")) {
        const at = pair.indexOf("=");
        if (at > 0) env[pair.slice(0, at)] = pair.slice(at + 1);
      }
      return {
        raw,
        input,
        env,
        cwd: readFileSync(join(dir, entry, "cwd"), "utf8").trim(),
        argv: readFileSync(join(dir, entry, "argv"), "utf8")
          .split("\0")
          .slice(0, -1),
      };
    });
}
