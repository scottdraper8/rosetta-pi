import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface HookRun {
  raw: string;
  input: Record<string, unknown> | undefined;
  env: Record<string, string>;
  cwd: string;
  argv: string[];
}

export interface HookReply {
  exit?: number;
  stdout?: string;
  stderr?: string;
}

export interface HookScriptOptions extends HookReply {
  /** Replies by run, the last one repeating; replaces exit, stdout and stderr. */
  sequence?: readonly HookReply[];
  sleepSeconds?: number;
  signal?: "KILL" | "SEGV";
}

export interface HookScript {
  name: string;
  path: string;
  command: string;
  runs(): HookRun[];
}

export const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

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
    const runs = join(this.records, name);
    const replies = options.sequence?.length ? options.sequence : [options];
    replies.forEach((reply, index) => {
      writeFileSync(join(this.dir, `${name}.stdout.${index}`), reply.stdout ?? "");
      writeFileSync(join(this.dir, `${name}.stderr.${index}`), reply.stderr ?? "");
      writeFileSync(join(this.dir, `${name}.exit.${index}`), String(reply.exit ?? 0));
    });
    const base = shellQuote(join(this.dir, name));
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
      `r=$i; [ "$r" -lt ${replies.length} ] || r=${replies.length - 1}`,
      `cat ${base}.stdout.$r`,
      `cat ${base}.stderr.$r >&2`,
      `printf '%s\\n' ${shellQuote(name)} >> ${shellQuote(join(this.records, "order"))}`,
      `exit "$(cat ${base}.exit.$r)"`,
      "",
    );
    writeFileSync(path, lines.join("\n"), { mode: 0o755 });
    const command = /^[\w./-]+$/.test(path) ? path : shellQuote(path);
    return { name, path, command, runs: () => readRuns(runs) };
  }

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
