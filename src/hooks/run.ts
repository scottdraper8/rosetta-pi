import { type ChildProcess, spawn } from "node:child_process";
import { isAbsolute, resolve } from "node:path";
import { errorMessage } from "../shared.js";
import type { HookHandler } from "./config.js";
import { type EventData, type ExecResult, grokEventName } from "./protocol.js";

const OUTPUT_LIMIT = 1_000_000;

function shellQuote(path: string): string {
  if (process.platform === "win32") return `"${path}"`;
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

function expandPlaceholders(text: string, env: NodeJS.ProcessEnv): string {
  return text.replace(/\$\{(\w+)\}/g, (whole, name: string) => env[name] ?? whole);
}

export function resolvedCommand(handler: HookHandler): string {
  const command = handler.command ?? "";
  if (handler.format !== "grok" || handler.args) return command;
  if (/[ |&;<>$]/.test(command) || command.startsWith("~") || isAbsolute(command)) return command;
  return shellQuote(resolve(handler.baseDir, command));
}

export function hookCwd(handler: HookHandler, data: EventData): string {
  switch (handler.format) {
    case "grok":
      return data.root;
    case "antigravity":
      return handler.baseDir;
    default:
      return data.cwd;
  }
}

export function hookEnv(handler: HookHandler, data: EventData): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...handler.env, CLAUDE_PROJECT_DIR: data.root };
  if (handler.format === "grok") {
    env.GROK_HOOK_EVENT = grokEventName(handler.nativeEvent);
    env.GROK_HOOK_NAME = handler.name;
    env.GROK_SESSION_ID = data.sessionId;
    env.GROK_WORKSPACE_ROOT = data.root;
  }
  return env;
}

export function execHook(
  handler: HookHandler,
  payload: Record<string, unknown>,
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<ExecResult> {
  return new Promise((done) => {
    const detached = process.platform !== "win32";
    let child: ChildProcess;
    try {
      child = handler.args
        ? spawn(
            expandPlaceholders(resolvedCommand(handler), options.env),
            handler.args.map((arg) => expandPlaceholders(arg, options.env)),
            { cwd: options.cwd, env: options.env, detached, stdio: "pipe" },
          )
        : spawn(resolvedCommand(handler), {
            cwd: options.cwd,
            env: options.env,
            detached,
            shell: true,
            stdio: "pipe",
          });
    } catch (error) {
      done({ code: null, stdout: "", stderr: "", timedOut: false, error: errorMessage(error) });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (stdout.length < OUTPUT_LIMIT) stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < OUTPUT_LIMIT) stderr += chunk;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (detached && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {}
    }, options.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ code: null, stdout, stderr, timedOut, error: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, stdout, stderr, timedOut });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(payload));
  });
}
