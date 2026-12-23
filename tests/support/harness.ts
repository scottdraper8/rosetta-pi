import { isAbsolute, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import type {
  EventBinding,
  EventData,
  ExecResult,
  Harness,
  HarnessId,
  HookDiscoveryContext,
  HookHandler,
  Parsers,
  PiToolCall,
  ToolView,
} from "../../src/harnesses/types.ts";
import type { TestEnv } from "./env.ts";
import { importSource } from "./source.ts";

const failure = (error: unknown) => ({
  ok: false as const,
  error: error instanceof Error ? error.message : String(error),
});

/** Real parsers for discovery contexts, independent of the engine's own. */
export const parsers: Parsers = {
  toml(text) {
    try {
      return { ok: true, value: parseToml(text) as Record<string, unknown> };
    } catch (error) {
      return failure(error);
    }
  },
  yaml(text) {
    try {
      return { ok: true, value: parseYaml(text) as unknown };
    } catch (error) {
      return failure(error);
    }
  },
  frontmatter(text) {
    const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
    if (!match) return { data: undefined, body: text };
    const body = text.slice(match[0].length);
    try {
      const value = parseYaml(match[1] ?? "") as unknown;
      if (value === null || value === undefined) return { data: { ok: true, value: {} }, body };
      if (typeof value !== "object" || Array.isArray(value)) {
        return { data: { ok: false, error: "frontmatter is not a mapping" }, body };
      }
      return { data: { ok: true, value: value as Record<string, unknown> }, body };
    } catch (error) {
      return { data: failure(error), body };
    }
  },
};

export async function loadHarness(id: HarnessId): Promise<Harness> {
  const module = await importSource<Record<string, Harness>>(`harnesses/${id}/index.ts`);
  const harness = module[id];
  if (!harness) throw new Error(`src/harnesses/${id}/index.ts does not export ${id}`);
  return harness;
}

export function discoveryContext(
  env: TestEnv,
  overrides: Partial<HookDiscoveryContext> = {},
): HookDiscoveryContext {
  return {
    cwd: env.repo,
    homeDir: env.home,
    env: { ...process.env },
    platform: process.platform,
    parse: parsers,
    interactive: false,
    ...overrides,
  };
}

export function binding(harness: Harness, nativeEvent: string): EventBinding {
  const found = harness.hooks.bindings.find((b) => b.nativeEvent === nativeEvent);
  if (!found) throw new Error(`${harness.id} has no binding for ${nativeEvent}`);
  return found;
}

export function eventData(env: TestEnv, overrides: Partial<EventData> = {}): EventData {
  return {
    moment: "tool_call",
    session: {
      id: "0193e1d4-5f0a-7c3e-9b1a-2f4c6d8e0a1b",
      file: undefined,
      cwd: env.repo,
      launchCwd: env.repo,
      startReason: "startup",
      mode: "print",
      hasUI: false,
    },
    model: "faux-model",
    contextWindow: undefined,
    prompt: { id: "prompt-1", index: 0, text: "hello", streaming: undefined },
    turn: { index: 0, id: "turn-1" },
    ...overrides,
  };
}

/** A view with the given match names, for matcher grammar checks. */
export function namedView(name: string, input: Record<string, unknown> = {}): ToolView {
  return {
    name,
    input,
    matchNames: [name],
    part: undefined,
    mapBack: () => ({ ok: false, reason: "not used" }),
  };
}

export function execResult(overrides: Partial<ExecResult> = {}): ExecResult {
  return {
    exitCode: 0,
    signal: null,
    stdout: "",
    stderr: "",
    stdoutTruncated: false,
    timedOut: false,
    spawnError: undefined,
    durationMs: 5,
    ...overrides,
  };
}

/** The handlers a harness discovers, failing with its diagnostics when there are none. */
export function handlersOf(harness: Harness, ctx: HookDiscoveryContext): readonly HookHandler[] {
  const found = harness.hooks.discover(ctx);
  if (found.handlers.length === 0) {
    throw new Error(`no handlers discovered: ${JSON.stringify(found.diagnostics)}`);
  }
  return found.handlers;
}

export function piCall(name: string, input: Record<string, unknown> = {}): PiToolCall {
  return {
    name,
    callId: "call-1",
    parentCallId: undefined,
    input,
    mcp: undefined,
    pathExisted: undefined,
  };
}

/** Event data for a tool_call moment of one Pi call. */
export function toolCallData(env: TestEnv, call: PiToolCall): EventData {
  return eventData(env, { moment: "tool_call", tool: { call } });
}

/** A harness's views of one Pi call, resolving paths against the env's repo as Pi does. */
export function viewsOf(harness: Harness, env: TestEnv, call: PiToolCall): readonly ToolView[] {
  return harness.hooks.toolViews(call, {
    cwd: env.repo,
    homeDir: env.home,
    platform: process.platform,
    resolvePath: (raw) => (isAbsolute(raw) ? raw : resolve(env.repo, raw)),
  });
}

/** Handlers keyed by command, so a test can name the handler it wrote. */
export function handlersByCommand(
  harness: Harness,
  ctx: HookDiscoveryContext,
): Map<string, HookHandler> {
  return new Map(harness.hooks.discover(ctx).handlers.map((h) => [h.command, h]));
}
