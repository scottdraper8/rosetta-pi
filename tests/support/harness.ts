import { isAbsolute, resolve } from "node:path";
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

export const { parsers } = await importSource<{ parsers: Parsers }>("parse.ts");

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

export function toolCallData(env: TestEnv, call: PiToolCall): EventData {
  return eventData(env, { moment: "tool_call", tool: { call } });
}

export function viewsOf(harness: Harness, env: TestEnv, call: PiToolCall): readonly ToolView[] {
  return harness.hooks.toolViews(call, {
    cwd: env.repo,
    homeDir: env.home,
    platform: process.platform,
    resolvePath: (raw) => (isAbsolute(raw) ? raw : resolve(env.repo, raw)),
  });
}

export function handlersByCommand(
  harness: Harness,
  ctx: HookDiscoveryContext,
): Map<string, HookHandler> {
  return new Map(harness.hooks.discover(ctx).handlers.map((h) => [h.command, h]));
}
