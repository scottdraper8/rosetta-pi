import { type ChildProcess, spawn } from "node:child_process";
import type { EnvPlan, ExecResult, SpawnPlan } from "../harnesses/types.js";
import { errorMessage } from "../shared.js";

export interface ExecOptions {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  stdin: string;
  timeoutMs: number | undefined;
  outputLimitBytes: number;
  signal: AbortSignal | undefined;
}

export function applyEnv(plan: EnvPlan): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of plan.unset) delete env[name];
  for (const [name, value] of Object.entries(plan.set)) env[name] = value;
  return env;
}

class Capture {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  private readonly limit: number;
  truncated = false;
  overflowBlank = true;

  constructor(limit: number) {
    this.limit = limit;
  }

  private overflow(bytes: Buffer): void {
    this.truncated = true;
    if (this.overflowBlank)
      this.overflowBlank = bytes.every(
        (byte) => byte === 32 || byte === 9 || byte === 10 || byte === 13,
      );
  }

  push(chunk: Buffer): void {
    if (this.size >= this.limit) {
      this.overflow(chunk);
      return;
    }
    const room = this.limit - this.size;
    if (chunk.length > room) {
      this.chunks.push(chunk.subarray(0, room));
      this.size = this.limit;
      this.overflow(chunk.subarray(room));
      return;
    }
    this.chunks.push(chunk);
    this.size += chunk.length;
  }

  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

/** Node fires a longer setTimeout after 1 ms; a hook's configured timeout must never shorten it. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export function execHook(plan: SpawnPlan, options: ExecOptions): Promise<ExecResult> {
  const started = performance.now();
  return new Promise((done) => {
    const detached = process.platform !== "win32";
    const stdout = new Capture(options.outputLimitBytes);
    const stderr = new Capture(options.outputLimitBytes);
    let timedOut = false;
    let finished = false;
    let child: ChildProcess;
    const finish = (exitCode: number | null, signal: string | null, spawnError?: string) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      done({
        exitCode,
        signal,
        stdout: stdout.text(),
        stderr: stderr.text(),
        stdoutTruncated: stdout.truncated,
        ...(stdout.truncated ? { stdoutOverflowBlank: stdout.overflowBlank } : {}),
        timedOut,
        spawnError,
        durationMs: Math.round(performance.now() - started),
      });
    };
    const kill = () => {
      timedOut = true;
      try {
        if (detached && child?.pid) process.kill(-child.pid, "SIGKILL");
        else child?.kill("SIGKILL");
      } catch {}
    };
    const onAbort = () => kill();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const spawnOptions = {
        cwd: options.cwd,
        env: options.env as NodeJS.ProcessEnv,
        detached,
        stdio: "pipe" as const,
        windowsHide: true,
      };
      child =
        plan.kind === "exec"
          ? spawn(plan.file, [...plan.args], spawnOptions)
          : spawn(plan.shell, [...plan.shellArgs, plan.command], spawnOptions);
    } catch (error) {
      finish(null, null, errorMessage(error));
      return;
    }
    if (options.timeoutMs !== undefined)
      timer = setTimeout(kill, Math.min(MAX_TIMER_MS, Math.max(1, options.timeoutMs)));
    if (options.signal?.aborted) kill();
    else options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) => finish(null, null, error.message));
    child.on("close", (code, signal) => finish(code, signal));
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.stdin);
  });
}
