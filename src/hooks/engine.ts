import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import type {
  ExtensionAPI,
  ExtensionContext,
  SessionStartEvent,
  ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import type {
  BindingRole,
  CombinationPolicy,
  ContinuationCap,
  Diagnostic,
  EventBinding,
  EventData,
  Harness,
  HarnessId,
  HookHandler,
  HookOutcome,
  Moment,
  PiToolCall,
  PromptInfo,
  ReasoningInfo,
  SessionInfo,
  ToolView,
  TurnInfo,
} from "../harnesses/types.js";
import { hookKey, readSelection } from "../imports.js";
import {
  discoveryContext,
  mcpToolOf,
  piAnthropicEffort,
  piMcpServers,
  piProjectTrusted,
  resolvePiPath,
} from "../pi.js";
import { asRecord, errorMessage, previewLine, realOrResolved } from "../shared.js";
import { readTrust, type TrustDecision } from "../trust.js";
import { checkToolInput, normalizeRewrite, replaceInput } from "./apply.js";
import { applyEnv, execHook } from "./exec.js";

export const SAFETY_CONTINUATION_CAP = 8;

const SECTION = "rosetta-hooks";
const HALTED_SIBLING = "Operation aborted";
const GATE_ROLES = new Set<BindingRole>(["prompt-gate", "tool-gate", "compact-gate"]);

export interface HarnessHooks {
  harness: Harness;
  handlers: HookHandler[];
  withheld: HookHandler[];
  /** Handlers the user turned off in /rosetta imports. */
  off: HookHandler[];
  diagnostics: Diagnostic[];
}

export interface HookDiscoveryResult {
  trust: TrustDecision;
  harnesses: HarnessHooks[];
}

function diagnostic(harness: Harness, message: string, path?: string): Diagnostic {
  return { harness: harness.id, kind: "invalid", path, subject: undefined, message };
}

export function needsTrust(handler: HookHandler): boolean {
  return handler.scope === "project" || handler.folderTrust === "required";
}

export function discoverHooks(
  harnesses: readonly Harness[],
  cwd: string,
  interactive: boolean,
  only?: (harness: Harness) => boolean,
): HookDiscoveryResult {
  const trust = readTrust(cwd);
  const selection = readSelection();
  const results: HarnessHooks[] = [];
  for (const harness of harnesses) {
    if (only && !only(harness)) continue;
    const handlers: HookHandler[] = [];
    const withheld: HookHandler[] = [];
    const off: HookHandler[] = [];
    const diagnostics: Diagnostic[] = [];
    try {
      const found = harness.hooks.discover({
        ...discoveryContext(cwd),
        interactive,
      });
      diagnostics.push(...found.diagnostics);
      for (const handler of found.handlers) {
        if (!selection.on(hookKey(handler), false)) off.push(handler);
        else if (needsTrust(handler) && trust.state !== "trusted") withheld.push(handler);
        else handlers.push(handler);
      }
    } catch (error) {
      diagnostics.push(diagnostic(harness, `hook discovery failed: ${errorMessage(error)}`));
    }
    results.push({ harness, handlers, withheld, off, diagnostics });
  }
  return { trust, harnesses: results };
}

function crossIdentity(handler: HookHandler): string {
  return `${handler.identity}\0${handler.execution}\0${handler.failClosed ? "closed" : "open"}`;
}

export function crossHarnessDuplicates(
  found: readonly HarnessHooks[],
): Array<{ kept: HookHandler; dropped: HookHandler }> {
  const pairs: Array<{ kept: HookHandler; dropped: HookHandler }> = [];
  const seen = new Map<string, HookHandler>();
  for (const { harness, handlers } of found) {
    const own = new Map<string, HookHandler>();
    for (const handler of handlers) {
      for (const binding of harness.hooks.bindings) {
        if (binding.nativeEvent !== handler.nativeEvent) continue;
        const key = `${binding.moment}\0${crossIdentity(handler)}`;
        const earlier = seen.get(key);
        if (earlier && earlier.harness !== harness.id)
          pairs.push({ kept: earlier, dropped: handler });
        else if (!own.has(key)) own.set(key, handler);
      }
    }
    for (const [key, handler] of own) if (!seen.has(key)) seen.set(key, handler);
  }
  return pairs;
}

function textOf(content: readonly unknown[]): string {
  return content
    .flatMap((part) => {
      const record = asRecord(part);
      return record?.type === "text" && typeof record.text === "string" ? [record.text] : [];
    })
    .join("\n");
}

function assistantText(message: unknown): string {
  const record = asRecord(message);
  if (record?.role !== "assistant") return "";
  const content = record.content;
  return typeof content === "string" ? content : Array.isArray(content) ? textOf(content) : "";
}

function lastAssistant(messages: readonly unknown[]): Record<string, unknown> | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = asRecord(messages[i]);
    if (message?.role === "assistant") return message;
  }
  return undefined;
}

function httpStatus(text: string | undefined): number | undefined {
  const match = text ? /^([1-5]\d\d)(?=\s|$)/.exec(text) : null;
  return match ? Number(match[1]) : undefined;
}

function errorType(text: string | undefined): string | undefined {
  const body = text?.replace(/^[1-5]\d\d\s+/, "");
  if (!body?.startsWith("{")) return undefined;
  try {
    const type = asRecord(
      asRecord(JSON.parse(body.slice(0, body.lastIndexOf("}") + 1)))?.error,
    )?.type;
    return typeof type === "string" ? type : undefined;
  } catch {
    return undefined;
  }
}

interface Entry {
  handler: HookHandler;
  viewIndex: number;
}

interface Run {
  entry: Entry;
  outcome: HookOutcome;
  order: number;
  completed: number;
}

interface GroupResult {
  harness: Harness;
  binding: EventBinding;
  runs: Run[];
  block: string | undefined;
  ask: string | undefined;
  halt: { reason: string; timing: "now" | "after-tool"; handler: HookHandler } | undefined;
  blocker: HookHandler | undefined;
  continueWith: string[];
  context: string[];
  messages: string[];
  rewrites: Array<{ viewIndex: number; run: Run }>;
  replaceOutput: string | undefined;
  prepend: string[];
  views: Array<ToolView | undefined>;
  chainedInput: Record<string, unknown> | undefined;
}

function noteText(result: GroupResult, who: string, text: string): string {
  return result.harness.hooks.wordsToolNotes ? text : `[${who}] ${text}`;
}

interface MomentState {
  call: PiToolCall | undefined;
  crossSeen: Map<string, HarnessId>;
}

export interface HookEngine {
  refresh(ctx: ExtensionContext): void;
  withheld(ctx: ExtensionContext): HookHandler[];
  runtimeDiagnostics(): readonly Diagnostic[];
}

export function registerHooks(pi: ExtensionAPI, harnesses: readonly Harness[]): HookEngine {
  let found: HarnessHooks[] = [];
  let session: SessionInfo | undefined;
  let prompt: PromptInfo | undefined;
  let promptIndex = 0;
  let turn: TurnInfo | undefined;
  const sessionContext = new Map<HarnessId, string[]>();
  let promptContext: string[] = [];
  let turnContext: string[] = [];
  let lastTurnContinue: Awaited<ReturnType<typeof dispatch>> = [];
  const toolNotes = new Map<string, string[]>();
  const toolPrefixes = new Map<string, string[]>();
  const haltAfterTool = new Set<string>();
  const toolStarted = new Map<string, number>();
  const writeTargetExisted = new Map<string, boolean>();
  const originalContents = new Map<string, string | null>();
  const stopCounts = new Map<HarnessId, number>();
  const reported = new Set<string>();
  const runtime: Diagnostic[] = [];
  const asyncActive = new Map<HarnessId, number>();
  const asyncQueue = new Map<HarnessId, Array<() => void>>();
  let interruptCause: "hook-halt" | undefined;
  let interruptBy: { handler: HookHandler; reason: string } | undefined;
  let haltAtTurnEnd = false;
  let shuttingDown = false;
  let lifetime = new AbortController();
  let pendingInterrupt: Promise<void> | undefined;
  const stamps = new Map<HarnessId, string | undefined>();
  let runAssistant: Record<string, unknown> | undefined;
  let latestAssistant: Record<string, unknown> | undefined;
  let responseStatus: number | undefined;
  let switching = false;

  const notify = (ctx: ExtensionContext, message: string, level: "info" | "warning" | "error") => {
    try {
      if (ctx.hasUI) ctx.ui.notify(message, level);
    } catch {}
  };

  const label = (handler: HookHandler) => {
    const harness = harnesses.find((candidate) => candidate.id === handler.harness);
    return `${harness?.label ?? handler.harness} ${handler.nativeEvent} hook`;
  };

  const record = (ctx: ExtensionContext, handler: HookHandler, message: string, warn = true) => {
    const key = `${handler.harness}\0${handler.name}\0${message}`;
    if (reported.has(key)) return;
    const first = ![...reported].some((item) =>
      item.startsWith(`${handler.harness}\0${handler.name}\0`),
    );
    reported.add(key);
    runtime.push({
      harness: handler.harness,
      kind: "invalid",
      path: handler.source,
      subject: handler.name,
      message,
    });
    if (warn && first) notify(ctx, `${label(handler)} failed: ${message}`, "warning");
  };

  const stampOf = (harness: Harness, cwd: string): string | undefined => {
    try {
      return harness.hooks.configStamp?.(discoveryContext(cwd));
    } catch {
      return undefined;
    }
  };

  const load = (ctx: ExtensionContext, only?: (harness: Harness) => boolean) => {
    for (const harness of harnesses)
      if (!only || only(harness)) stamps.set(harness.id, stampOf(harness, ctx.cwd));
    const result = discoverHooks(harnesses, ctx.cwd, ctx.hasUI, only);
    if (!only) found = result.harnesses;
    else
      found = found.map(
        (item) => result.harnesses.find((fresh) => fresh.harness.id === item.harness.id) ?? item,
      );
    if (result.trust.problem) notify(ctx, result.trust.problem, "warning");
  };

  const knownMcpServers = (ctx: ExtensionContext) =>
    piMcpServers(pi, ctx.cwd, piProjectTrusted(ctx)).map((server) => server.name);

  const piCall = (
    ctx: ExtensionContext,
    name: string,
    callId: string,
    parentCallId: string | undefined,
    input: Record<string, unknown>,
  ): PiToolCall => ({
    name,
    callId,
    parentCallId,
    input,
    mcp: mcpToolOf(pi, name, knownMcpServers(ctx)),
    pathExisted: writeTargetExisted.get(callId),
    ...(originalContents.has(callId)
      ? { originalContent: originalContents.get(callId) ?? null }
      : {}),
  });

  const reasoning = (ctx: ExtensionContext): ReasoningInfo => {
    const message = latestAssistant;
    const own = typeof message?.thinkingLevel === "string" ? message.thinkingLevel : undefined;
    const level = own ?? ctx.thinkingLevel;
    const sameModel =
      message === undefined ||
      (message.provider === ctx.model?.provider && message.model === ctx.model?.id);
    return {
      level,
      providerLevel:
        typeof message?.providerThinkingLevel === "string"
          ? message.providerThinkingLevel
          : undefined,
      anthropicEffort: sameModel ? piAnthropicEffort(ctx.model, level) : undefined,
    };
  };

  const eventData = (
    ctx: ExtensionContext,
    harness: Harness,
    moment: Moment,
    extra: Partial<EventData>,
  ): EventData => {
    const count = stopCounts.get(harness.id) ?? 0;
    return {
      moment,
      session: session ?? sessionInfo(ctx, "startup"),
      model: ctx.model?.id,
      contextWindow: ctx.model?.contextWindow,
      reasoning: reasoning(ctx),
      prompt,
      turn,
      stop: { active: count > 0, count },
      ...extra,
    };
  };

  const sessionInfo = (
    ctx: ExtensionContext,
    reason: SessionStartEvent["reason"],
  ): SessionInfo => ({
    id: ctx.sessionManager.getSessionId(),
    file: ctx.sessionManager.getSessionFile(),
    cwd: ctx.cwd,
    launchCwd: realOrResolved(ctx.cwd),
    startReason: reason,
    mode: ctx.mode,
    hasUI: ctx.hasUI,
  });

  const viewsFor = (
    ctx: ExtensionContext,
    harness: Harness,
    call: PiToolCall | undefined,
  ): Array<ToolView | undefined> => {
    if (!call) return [undefined];
    return [
      ...harness.hooks.toolViews(call, {
        cwd: ctx.cwd,
        homeDir: homedir(),
        platform: process.platform,
        resolvePath: (raw) => resolvePiPath(raw, ctx.cwd),
      }),
    ];
  };

  const exec = async (
    ctx: ExtensionContext,
    harness: Harness,
    binding: EventBinding,
    handler: HookHandler,
    data: EventData,
    view: ToolView | undefined,
    signal: AbortSignal | undefined,
  ): Promise<HookOutcome> => {
    if (handler.unsupported !== undefined) {
      record(ctx, handler, handler.unsupported);
      return { failure: handler.unsupported, context: [], messages: [] };
    }
    try {
      const protocol = harness.hooks;
      const stdin = protocol.stdin(protocol.payload(handler, binding, data, view));
      const env = applyEnv(protocol.env(handler, data));
      const result = await execHook(protocol.spawn(handler, data, env), {
        cwd: protocol.cwd(handler, data),
        env,
        stdin,
        timeoutMs: handler.timeoutMs,
        outputLimitBytes: protocol.outputLimitBytes,
        signal,
      });
      const outcome = protocol.parse(handler, binding, data, view, result);
      if (outcome.failure) record(ctx, handler, outcome.failure);
      for (const message of outcome.messages) notify(ctx, `${label(handler)}: ${message}`, "info");
      return outcome;
    } catch (error) {
      const failure = `rosetta could not run it: ${errorMessage(error)}`;
      record(ctx, handler, failure);
      return { failure, context: [], messages: [] };
    }
  };

  const blockOf = (handler: HookHandler, outcome: HookOutcome): string | undefined => {
    if (outcome.block !== undefined) return outcome.block;
    if (outcome.failure !== undefined && handler.failClosed)
      return `${label(handler)} failed: ${outcome.failure}`;
    return undefined;
  };

  const deliverContext = (texts: readonly string[]) => {
    if (texts.length === 0) return;
    try {
      pi.sendMessage(
        { customType: "rosetta-hook-context", content: texts.join("\n\n"), display: false },
        { triggerTurn: false },
      );
    } catch {}
  };

  const runAsync = (
    ctx: ExtensionContext,
    harness: Harness,
    binding: EventBinding,
    handler: HookHandler,
    data: EventData,
    view: ToolView | undefined,
  ) => {
    const limit = harness.hooks.asyncConcurrency;
    const start = () => {
      asyncActive.set(harness.id, (asyncActive.get(harness.id) ?? 0) + 1);
      void exec(ctx, harness, binding, handler, data, view, lifetime.signal).then((outcome) => {
        deliverContext(outcome.context);
        asyncActive.set(harness.id, (asyncActive.get(harness.id) ?? 1) - 1);
        asyncQueue.get(harness.id)?.shift()?.();
      });
    };
    if (limit === undefined || (asyncActive.get(harness.id) ?? 0) < limit) start();
    else asyncQueue.set(harness.id, [...(asyncQueue.get(harness.id) ?? []), start]);
  };

  const pick = (runs: Run[], policy: CombinationPolicy): Run | undefined => {
    if (runs.length === 0) return undefined;
    const sorted = [...runs];
    if (policy.rewrite === "last-completed") sorted.sort((a, b) => a.completed - b.completed);
    else if (policy.rewrite === "last-in-order") sorted.sort((a, b) => a.order - b.order);
    else
      sorted.sort(
        (a, b) => a.entry.handler.precedence - b.entry.handler.precedence || a.order - b.order,
      );
    return sorted.at(-1);
  };

  const mapRewrite = (
    ctx: ExtensionContext,
    view: ToolView | undefined,
    run: Run,
    current: Record<string, unknown>,
  ): { input: Record<string, unknown> } | { failure: string } => {
    if (!view) return { failure: "the hook rewrote input on an event without tool input" };
    try {
      const mapped = view.mapBack(run.outcome.updatedInput, current);
      if (!mapped.ok) {
        record(ctx, run.entry.handler, `its rewrite cannot be expressed in Pi: ${mapped.reason}`);
        return { failure: mapped.reason };
      }
      return { input: mapped.input };
    } catch (error) {
      const reason = errorMessage(error);
      record(ctx, run.entry.handler, `its rewrite could not be mapped: ${reason}`);
      return { failure: reason };
    }
  };

  const runGroup = async (
    ctx: ExtensionContext,
    harness: Harness,
    binding: EventBinding,
    data: EventData,
    entries: Entry[],
    views: Array<ToolView | undefined>,
    policy: CombinationPolicy,
  ): Promise<GroupResult> => {
    const runs: Run[] = [];
    let completed = 0;
    const controller = policy.budgetMs !== undefined ? new AbortController() : undefined;
    const budget = controller
      ? setTimeout(() => controller.abort(), Math.max(1, policy.budgetMs ?? 0))
      : undefined;
    // A run already aborted when the group starts is tearing down; its hooks still run to completion.
    const live = ctx.signal?.aborted ? undefined : ctx.signal;
    const stops = [controller?.signal, live].filter((item) => item !== undefined);
    const signal = stops.length ? AbortSignal.any(stops) : undefined;
    let currentViews = views;
    let chainedInput: Record<string, unknown> | undefined;
    let currentData = data;
    const sync = entries.filter((entry) => entry.handler.execution === "sync");
    for (const entry of entries)
      if (entry.handler.execution === "async")
        runAsync(ctx, harness, binding, entry.handler, data, views[entry.viewIndex]);
    const status = [...new Set(sync.flatMap((entry) => entry.handler.statusMessage ?? []))].join(
      " · ",
    );
    const working = (message?: string) => {
      try {
        if (status && ctx.hasUI) ctx.ui.setWorkingMessage(message);
      } catch {}
    };
    working(status);
    try {
      if (policy.execution === "parallel") {
        await Promise.all(
          sync.map(async (entry, order) => {
            const outcome = await exec(
              ctx,
              harness,
              binding,
              entry.handler,
              data,
              views[entry.viewIndex],
              signal,
            );
            runs.push({ entry, outcome, order, completed: completed++ });
          }),
        );
      } else {
        for (const [order, entry] of sync.entries()) {
          const view = currentViews[entry.viewIndex];
          const outcome = await exec(
            ctx,
            harness,
            binding,
            entry.handler,
            currentData,
            view,
            signal,
          );
          const run = { entry, outcome, order, completed: completed++ };
          runs.push(run);
          const call = currentData.tool?.call;
          if (policy.chainInput && call && outcome.updatedInput !== undefined) {
            const mapped = mapRewrite(ctx, view, run, { ...call.input });
            if ("input" in mapped) {
              const input = normalizeRewrite(call.name, mapped.input);
              chainedInput = input;
              const next = { ...call, input };
              currentData = { ...currentData, tool: { ...currentData.tool, call: next } };
              currentViews = viewsFor(ctx, harness, next);
            } else {
              run.outcome = { ...outcome, block: `${label(entry.handler)}: ${mapped.failure}` };
            }
          }
          const result = currentData.tool?.result;
          if (policy.chainOutput && result && outcome.replaceOutput !== undefined) {
            currentData = {
              ...currentData,
              tool: {
                call: currentData.tool?.call ?? (call as PiToolCall),
                result: { ...result, text: outcome.replaceOutput },
              },
            };
          }
          const blocked = blockOf(entry.handler, run.outcome) !== undefined;
          if (blocked && policy.stopOn.includes("block")) break;
          if (outcome.halt && policy.stopOn.includes("halt")) break;
        }
      }
    } finally {
      if (budget) clearTimeout(budget);
      working();
    }
    const inOrder = [...runs].sort((a, b) => a.order - b.order);
    const blocks = inOrder.flatMap((run) => blockOf(run.entry.handler, run.outcome) ?? []);
    const asks = inOrder.flatMap((run) => run.outcome.ask ?? []);
    const halts = inOrder.flatMap((run) =>
      run.outcome.halt ? [{ ...run.outcome.halt, handler: run.entry.handler }] : [],
    );
    const join = (items: string[]) =>
      items.length === 0
        ? undefined
        : policy.blockReason === "all"
          ? items.join("\n")
          : (items[0] as string);
    const block = join(blocks);
    const chained = policy.execution === "sequential" && policy.chainInput;
    const rewrites: Array<{ viewIndex: number; run: Run }> = [];
    if (!chained) {
      const byView = new Map<number, Run[]>();
      for (const run of runs) {
        if (run.outcome.updatedInput === undefined) continue;
        byView.set(run.entry.viewIndex, [...(byView.get(run.entry.viewIndex) ?? []), run]);
      }
      for (const [viewIndex, candidates] of [...byView].sort((a, b) => a[0] - b[0])) {
        const chosen = pick(candidates, policy);
        if (chosen) rewrites.push({ viewIndex, run: chosen });
      }
    }
    const outputs = runs.filter((run) => run.outcome.replaceOutput !== undefined);
    const replaceOutput =
      policy.execution === "sequential" && policy.chainOutput
        ? (inOrder.filter((run) => run.outcome.replaceOutput !== undefined).at(-1)?.outcome
            .replaceOutput ?? undefined)
        : pick(outputs, policy)?.outcome.replaceOutput;
    const dropContext = block !== undefined && policy.blockDropsContext;
    return {
      harness,
      binding,
      runs: inOrder,
      block,
      ask: asks.length ? asks.join("\n") : undefined,
      halt: halts.find((halt) => halt.timing === "now") ?? halts[0],
      blocker: inOrder.find((run) => blockOf(run.entry.handler, run.outcome) !== undefined)?.entry
        .handler,
      continueWith: inOrder.flatMap((run) => run.outcome.continueWith ?? []),
      context: dropContext ? [] : inOrder.flatMap((run) => run.outcome.context),
      messages: inOrder.flatMap((run) => run.outcome.messages),
      rewrites,
      replaceOutput,
      prepend: dropContext ? [] : inOrder.flatMap((run) => run.outcome.prepend ?? []),
      views: currentViews,
      chainedInput,
    };
  };

  const recheckRewrite = async (
    ctx: ExtensionContext,
    harness: Harness,
    binding: EventBinding,
    data: EventData,
    entries: Entry[],
    policy: CombinationPolicy,
    first: GroupResult,
  ): Promise<GroupResult> => {
    const recheck = policy.recheck;
    const call = data.tool?.call;
    if (!recheck || !call) return first;
    let result = first;
    for (let pass = 0; pass < entries.length; pass++) {
      if (result.block !== undefined || result.halt?.timing === "now") return result;
      if (result.rewrites.length === 0) return result;
      let next = result.chainedInput;
      for (const { viewIndex, run } of result.rewrites) {
        const mapped = mapRewrite(ctx, result.views[viewIndex], run, next ?? { ...call.input });
        if (!("input" in mapped)) return result;
        next = mapped.input;
      }
      if (!next) return result;
      const input = normalizeRewrite(call.name, next);
      if (isDeepStrictEqual(input, result.chainedInput ?? call.input)) return result;
      const rewriter = result.rewrites
        .map(({ run }) => run.entry.handler)
        .reduce((best, handler) => (handler.precedence > best.precedence ? handler : best));
      const nextCall = { ...call, input };
      const nextData = { ...data, tool: { ...data.tool, call: nextCall } };
      const views = viewsFor(ctx, harness, nextCall);
      const again: Entry[] = [];
      for (const handler of new Set(entries.map((entry) => entry.handler))) {
        if (handler.execution !== "sync" || !recheck(rewriter, handler)) continue;
        for (const [viewIndex, view] of views.entries())
          if (harness.hooks.selects(handler, binding, nextData, view))
            again.push({ handler, viewIndex });
      }
      if (again.length === 0) return result;
      const checked = await runGroup(ctx, harness, binding, nextData, again, views, policy);
      const asks = [result.ask, checked.ask].filter((ask) => ask !== undefined);
      const drop = checked.block !== undefined && policy.blockDropsContext;
      result = {
        ...checked,
        runs: [...result.runs, ...checked.runs],
        ask: asks.length ? asks.join("\n") : undefined,
        halt: checked.halt ?? result.halt,
        continueWith: [...result.continueWith, ...checked.continueWith],
        context: drop ? [] : [...result.context, ...checked.context],
        messages: [...result.messages, ...checked.messages],
        chainedInput: input,
      };
    }
    return result;
  };

  const dispatch = async (
    ctx: ExtensionContext,
    moment: Moment,
    extra: Partial<EventData>,
    onGate?: (result: GroupResult, state: MomentState) => Promise<boolean>,
  ): Promise<GroupResult[]> => {
    const edited = harnesses.filter(
      (harness) =>
        harness.hooks.configStamp !== undefined &&
        stampOf(harness, ctx.cwd) !== stamps.get(harness.id),
    );
    if (edited.length) load(ctx, (harness) => edited.includes(harness));
    const state: MomentState = { call: extra.tool?.call, crossSeen: new Map() };
    const results: GroupResult[] = [];
    const pending: Array<Promise<void>> = [];
    let stopped = false;
    for (const { harness, handlers } of found) {
      if (stopped) break;
      if (handlers.length === 0) continue;
      const bindings = harness.hooks.bindings.filter((binding) => binding.moment === moment);
      if (bindings.length === 0) continue;
      const own = new Set<string>();
      for (const binding of bindings) {
        if (stopped) break;
        const call = state.call;
        const tool = extra.tool && call ? { ...extra.tool, call } : extra.tool;
        const data = eventData(ctx, harness, moment, { ...extra, ...(tool ? { tool } : {}) });
        let views: Array<ToolView | undefined>;
        let policy: CombinationPolicy;
        const entries: Entry[] = [];
        try {
          if (binding.when && !binding.when(data)) continue;
          if (binding.role === "stop-gate" && data.stop && atCap(harness, data.stop.count))
            continue;
          policy = harness.hooks.policy(binding, {
            handlers: handlers.filter((handler) => handler.nativeEvent === binding.nativeEvent),
            env: process.env,
          });
          views = [...viewsFor(ctx, harness, call)];
          const seenKeys = new Set<string>();
          for (const handler of handlers) {
            if (handler.nativeEvent !== binding.nativeEvent) continue;
            const earlier = state.crossSeen.get(crossIdentity(handler));
            if (earlier !== undefined && earlier !== harness.id) {
              record(
                ctx,
                handler,
                `skipped: the same command already runs as a ${earlier} hook at this point`,
                false,
              );
              continue;
            }
            for (const [viewIndex, view] of views.entries()) {
              if (!harness.hooks.selects(handler, binding, data, view)) continue;
              const key = harness.hooks.dedupeKey(handler, view);
              if (key !== undefined) {
                const scoped = `${viewIndex}\0${key}`;
                if (seenKeys.has(scoped)) continue;
                seenKeys.add(scoped);
              }
              entries.push({ handler, viewIndex });
              own.add(crossIdentity(handler));
            }
          }
        } catch (error) {
          runtime.push(
            diagnostic(harness, `hook selection failed at ${moment}: ${errorMessage(error)}`),
          );
          continue;
        }
        if (entries.length === 0) continue;
        if (GATE_ROLES.has(binding.role) && onGate) {
          const first = await runGroup(ctx, harness, binding, data, entries, views, policy);
          const result = await recheckRewrite(ctx, harness, binding, data, entries, policy, first);
          results.push(result);
          if (!(await onGate(result, state))) stopped = true;
        } else {
          pending.push(
            runGroup(ctx, harness, binding, data, entries, views, policy).then((result) => {
              results.push(result);
            }),
          );
        }
      }
      for (const identity of own)
        if (!state.crossSeen.has(identity)) state.crossSeen.set(identity, harness.id);
    }
    await Promise.all(pending);
    return results;
  };

  const confirm = async (ctx: ExtensionContext, title: string, reason: string) => {
    if (!ctx.hasUI) return false;
    try {
      return await ctx.ui.confirm(title, reason);
    } catch {
      return false;
    }
  };

  const halt = (ctx: ExtensionContext, result: GroupResult, atTurnEnd = false) => {
    if (!result.halt) return;
    notify(
      ctx,
      `${result.harness.label} ${result.binding.nativeEvent} hook stopped the agent: ${result.halt.reason}`,
      "warning",
    );
    if (ctx.isIdle()) return;
    interruptCause = "hook-halt";
    interruptBy ??= { handler: result.halt.handler, reason: result.halt.reason };
    if (atTurnEnd) {
      haltAtTurnEnd = true;
      return;
    }
    try {
      ctx.abort();
    } catch {}
  };

  const interrupt = async (
    ctx: ExtensionContext,
    cause: "user" | "prompt-blocked" | "hook-halt" | "shutdown",
    by?: { handler: HookHandler; reason: string },
  ) => {
    await dispatch(ctx, "interrupt", { interrupt: { cause, by } });
  };

  const continuation = (harness: Harness): ContinuationCap => {
    try {
      return harness.hooks.continuation(process.env);
    } catch (error) {
      runtime.push(diagnostic(harness, `continuation cap unavailable: ${errorMessage(error)}`));
      return { max: undefined, reset: "prompt", consultAtCap: true };
    }
  };

  const atCap = (harness: Harness, count: number) => {
    const cap = continuation(harness);
    return !cap.consultAtCap && count >= (cap.max ?? SAFETY_CONTINUATION_CAP);
  };

  const resetStops = (reset: "prompt" | "tool-call") => {
    for (const harness of harnesses) {
      if (reset === "prompt" || continuation(harness).reset === "tool-call")
        stopCounts.set(harness.id, 0);
    }
  };

  pi.on("session_start", async (event, ctx) => {
    session = sessionInfo(ctx, event.reason);
    prompt = undefined;
    promptIndex = 0;
    turn = undefined;
    sessionContext.clear();
    promptContext = [];
    turnContext = [];
    toolNotes.clear();
    toolPrefixes.clear();
    haltAfterTool.clear();
    toolStarted.clear();
    stopCounts.clear();
    reported.clear();
    runtime.length = 0;
    interruptCause = undefined;
    interruptBy = undefined;
    haltAtTurnEnd = false;
    shuttingDown = false;
    switching = false;
    runAssistant = undefined;
    latestAssistant = undefined;
    load(ctx);
    const results = await dispatch(ctx, "session_start", {});
    for (const result of results) {
      if (result.binding.role === "session-context")
        sessionContext.set(result.harness.id, result.context);
      halt(ctx, result);
    }
  });

  pi.on("input", async (event, ctx) => {
    if (event.source === "extension") return undefined;
    promptIndex += 1;
    prompt = {
      id: randomUUID(),
      index: promptIndex,
      text: event.text,
      streaming: event.streamingBehavior,
    };
    resetStops("prompt");
    if (found.some(({ harness }) => harness.hooks.rediscover === "prompt"))
      load(ctx, (harness) => harness.hooks.rediscover === "prompt");
    let text = event.text;
    let blocked:
      | { reason: string; result: GroupResult; handler: HookHandler | undefined }
      | undefined;
    const context: string[] = [];
    await dispatch(ctx, "prompt", {}, async (result) => {
      if (result.block !== undefined || result.halt) {
        blocked = {
          reason: result.block ?? result.halt?.reason ?? "",
          result,
          handler: result.block !== undefined ? result.blocker : result.halt?.handler,
        };
        return false;
      }
      if (result.ask !== undefined) {
        if (!(await confirm(ctx, "Send this prompt?", result.ask))) {
          blocked = { reason: result.ask, result, handler: undefined };
          return false;
        }
      }
      for (const run of result.runs) {
        if (typeof run.outcome.updatedInput === "string") text = run.outcome.updatedInput;
      }
      context.push(...result.context);
      prompt = prompt ? { ...prompt, text } : prompt;
      return true;
    });
    if (blocked) {
      notify(
        ctx,
        `${blocked.result.harness.label} ${blocked.result.binding.nativeEvent} hook blocked the prompt: ${blocked.reason}`,
        "warning",
      );
      await interrupt(
        ctx,
        "prompt-blocked",
        blocked.handler ? { handler: blocked.handler, reason: blocked.reason } : undefined,
      );
      return { action: "handled" as const };
    }
    if (event.streamingBehavior) deliverContext(context);
    else promptContext.push(...context);
    if (text !== event.text) return { action: "transform" as const, text };
    return undefined;
  });

  pi.on("before_agent_start", (event) => {
    const sections = event.systemPromptOptions.sections;
    const texts = harnesses.flatMap((harness) => sessionContext.get(harness.id) ?? []);
    if (texts.length)
      sections[SECTION] = ["Context from session start hooks:", ...texts].join("\n\n");
    else delete sections[SECTION];
    if (event.messageType !== "user" || promptContext.length === 0) return undefined;
    const content = promptContext.join("\n\n");
    promptContext = [];
    return { message: { customType: "rosetta-hook-context", content, display: false } };
  });

  pi.on("turn_start", async (event, ctx) => {
    turn = { index: event.turnIndex, id: randomUUID() };
    const results = await dispatch(ctx, "turn_start", {});
    for (const result of results) {
      if (result.binding.role === "turn-gate") turnContext.push(...result.context);
      if (result.binding.role !== "observe") halt(ctx, result);
    }
  });

  pi.on("context", (event) => {
    if (turnContext.length === 0) return undefined;
    const content = turnContext.join("\n\n");
    turnContext = [];
    deliverContext([content]);
    return {
      messages: [
        ...event.messages,
        {
          role: "custom" as const,
          customType: "rosetta-hook-context",
          content,
          display: false,
          timestamp: Date.now(),
        },
      ],
    };
  });

  pi.on("turn_end", async (event, ctx) => {
    if (haltAtTurnEnd) {
      haltAtTurnEnd = false;
      try {
        ctx.abort();
      } catch {}
    }
    const reply = event.message.role === "assistant" ? event.message : undefined;
    const results = await dispatch(ctx, "turn_end", {
      turnEnd: {
        outcome: event.outcome,
        lastAssistantText: assistantText(event.message),
        usage: reply?.usage,
        responseId: reply?.responseId,
        errorMessage: reply?.errorMessage,
      },
    });
    lastTurnContinue = results.filter(
      (result) => result.binding.role === "turn-gate" && result.continueWith.length > 0,
    );
    for (const result of results) {
      if (result.binding.role === "turn-gate") turnContext.push(...result.context);
      if (result.binding.role !== "observe") halt(ctx, result);
    }
  });

  pi.on("tool_call", async (event, ctx) => {
    const input = event.input as Record<string, unknown>;
    if (event.toolName === "write" && typeof input.path === "string")
      writeTargetExisted.set(event.toolCallId, existsSync(resolvePiPath(input.path, ctx.cwd)));
    if ((event.toolName === "write" || event.toolName === "edit") && typeof input.path === "string")
      originalContents.set(event.toolCallId, fileText(resolvePiPath(input.path, ctx.cwd)));
    const call = piCall(ctx, event.toolName, event.toolCallId, event.parentToolCallId, input);
    if (haltAtTurnEnd) return { block: true, reason: HALTED_SIBLING };
    let blocked: string | undefined;
    let abortNow = false;
    const notes: string[] = [];
    const prefixes: string[] = [];
    await dispatch(ctx, "tool_call", { tool: { call } }, async (result, state) => {
      if (result.binding.role !== "tool-gate") return true;
      const who = `${result.harness.label} ${result.binding.nativeEvent} hook`;
      const haltedText = result.harness.hooks.haltedCallText;
      if (result.halt?.timing === "now") {
        blocked = haltedText ?? (result.halt.reason || `${who} stopped the agent`);
        abortNow = true;
        halt(ctx, result, haltedText !== undefined);
        return false;
      }
      // A halt meant for after the tool takes effect now when the tool will not run.
      const refuse = (reason: string) => {
        blocked = result.halt && haltedText !== undefined ? haltedText : reason;
        if (result.halt) {
          abortNow = true;
          halt(ctx, result, haltedText !== undefined);
        }
        return false;
      };
      if (result.block !== undefined) return refuse(result.block);
      if (result.ask !== undefined) {
        const allowed = await confirm(ctx, `Allow ${event.toolName}?`, `${who}: ${result.ask}`);
        if (!allowed) return refuse(ctx.hasUI ? `The user declined: ${result.ask}` : result.ask);
      }
      let next = result.chainedInput;
      for (const { viewIndex, run } of result.rewrites) {
        const mapped = mapRewrite(ctx, result.views[viewIndex], run, next ?? { ...input });
        if ("input" in mapped) next = mapped.input;
        else
          return refuse(
            result.harness.hooks.rewriteRefusal?.(mapped.failure) ??
              `${label(run.entry.handler)}: ${mapped.failure}`,
          );
      }
      if (next) {
        const normalized = normalizeRewrite(event.toolName, next);
        const problem = checkToolInput(pi, event.toolName, normalized);
        if (problem) {
          notify(ctx, `${who} rewrote the call, and ${problem}`, "warning");
          return refuse(
            result.harness.hooks.rewriteRefusal?.(problem) ??
              `${who} rewrote the call, and ${problem}`,
          );
        }
        replaceInput(input, normalized);
        state.call = { ...call, input };
      }
      if (result.halt?.timing === "after-tool") {
        haltAfterTool.add(event.toolCallId);
        notify(ctx, `${who} will stop the agent after this tool: ${result.halt.reason}`, "warning");
      }
      if (result.harness.hooks.toolContext === "message") deliverContext(result.context);
      else notes.push(...result.context.map((text) => noteText(result, who, text)));
      prefixes.push(...result.prepend);
      return true;
    });
    if (blocked !== undefined) {
      if (abortNow) interruptCause = "hook-halt";
      return { block: true, reason: blocked };
    }
    if (notes.length) toolNotes.set(event.toolCallId, notes);
    if (prefixes.length) toolPrefixes.set(event.toolCallId, prefixes);
    toolStarted.set(event.toolCallId, performance.now());
    return undefined;
  });

  pi.on("tool_result", async (event: ToolResultEvent, ctx) => {
    resetStops("tool-call");
    const started = toolStarted.get(event.toolCallId);
    toolStarted.delete(event.toolCallId);
    const input = event.input as Record<string, unknown>;
    const call = piCall(ctx, event.toolName, event.toolCallId, event.parentToolCallId, input);
    writeTargetExisted.delete(event.toolCallId);
    originalContents.delete(event.toolCallId);
    const results = await dispatch(ctx, "tool_result", {
      tool: {
        call,
        result: {
          text: textOf(event.content),
          isError: event.isError,
          details: event.details,
          durationMs: started === undefined ? undefined : Math.round(performance.now() - started),
          ...(ctx.signal?.aborted
            ? {
                abortedBy:
                  interruptCause === "hook-halt" ? ("hook-halt" as const) : ("user" as const),
              }
            : {}),
        },
      },
    });
    const notes = toolNotes.get(event.toolCallId) ?? [];
    toolNotes.delete(event.toolCallId);
    const prefixes = toolPrefixes.get(event.toolCallId) ?? [];
    toolPrefixes.delete(event.toolCallId);
    let replacement: string | undefined;
    let stop = haltAfterTool.delete(event.toolCallId);
    for (const harness of harnesses) {
      for (const result of results.filter((item) => item.harness.id === harness.id)) {
        if (result.binding.role !== "tool-result") continue;
        const who = `${result.harness.label} ${result.binding.nativeEvent} hook`;
        if (result.replaceOutput !== undefined) replacement = result.replaceOutput;
        if (result.block !== undefined) notes.push(noteText(result, who, result.block));
        if (result.harness.hooks.toolContext === "message") deliverContext(result.context);
        else notes.push(...result.context.map((text) => noteText(result, who, text)));
        if (result.halt) {
          notify(ctx, `${who} stopped the agent: ${result.halt.reason}`, "warning");
          interruptBy ??= { handler: result.halt.handler, reason: result.halt.reason };
          stop = true;
        }
      }
    }
    if (stop) {
      interruptCause = "hook-halt";
      try {
        ctx.abort();
      } catch {}
    }
    if (replacement === undefined && notes.length === 0 && prefixes.length === 0) return undefined;
    const content: ToolResultEvent["content"] =
      replacement === undefined
        ? [...event.content]
        : [{ type: "text" as const, text: replacement }];
    if (prefixes.length) {
      const head = `${prefixes.join("\n")}\n\n`;
      const first = content[0];
      if (first?.type === "text") content[0] = { ...first, text: head + first.text };
      else content.unshift({ type: "text" as const, text: head });
    }
    if (notes.length) content.push({ type: "text" as const, text: notes.join("\n\n") });
    return {
      content,
      ...(replacement === undefined && event.structuredContent !== undefined
        ? { structuredContent: event.structuredContent }
        : {}),
    };
  });

  pi.on("agent_start", () => {
    runAssistant = undefined;
    lastTurnContinue = [];
    responseStatus = undefined;
    switching = false;
  });

  pi.on("after_provider_response", (event) => {
    responseStatus = event.status;
  });

  pi.on("message_end", async (event, ctx) => {
    if (event.message.role !== "assistant") return;
    runAssistant = event.message as unknown as Record<string, unknown>;
    latestAssistant = runAssistant;
    const reply = event.message;
    await dispatch(ctx, "response_end", {
      turnEnd: {
        outcome:
          reply.stopReason === "aborted"
            ? "aborted"
            : reply.stopReason === "error"
              ? "error"
              : "completed",
        lastAssistantText: assistantText(reply),
        usage: reply.usage,
        responseId: reply.responseId,
        errorMessage: reply.errorMessage,
      },
    });
  });

  pi.on("session_before_switch", () => {
    switching = true;
  });

  pi.on("session_before_fork", () => {
    switching = true;
  });

  pi.on("agent_before_settle", async (event, ctx) => {
    if (event.outcome === "aborted") return undefined;
    const last = runAssistant ?? lastAssistant(event.context.llmMessages);
    const stopReason = typeof last?.stopReason === "string" ? last.stopReason : undefined;
    const outcome =
      stopReason === undefined
        ? event.outcome
        : stopReason === "aborted"
          ? "aborted"
          : stopReason === "error"
            ? "error"
            : "completed";
    if (outcome === "aborted") return undefined;
    const errorText = typeof last?.errorMessage === "string" ? last.errorMessage : undefined;
    const type = errorType(errorText);
    const results = await dispatch(ctx, "settle", {
      settle: {
        outcome,
        stopReason,
        lastAssistantText: outcome === "error" ? (errorText ?? "") : assistantText(last),
        error:
          outcome === "error"
            ? {
                message: errorText ?? "",
                status:
                  responseStatus !== undefined && responseStatus >= 400
                    ? responseStatus
                    : httpStatus(errorText),
                ...(type !== undefined ? { type } : {}),
                source: last && last.thinkingLevel === undefined ? "agent" : "request",
              }
            : undefined,
      },
    });
    const reasons: Array<{ text: string; own: boolean }> = [];
    const bumps: Harness["id"][] = [];
    let halted = false;
    const continuing = lastTurnContinue;
    lastTurnContinue = [];
    for (const harness of harnesses) {
      for (const result of [...results, ...continuing].filter(
        (item) => item.harness.id === harness.id,
      )) {
        if (result.halt) {
          halted = true;
          notify(
            ctx,
            `${harness.label} ${result.binding.nativeEvent} hook stopped the agent: ${result.halt.reason}`,
            "warning",
          );
        }
        if (result.binding.role !== "stop-gate" && !continuing.includes(result)) continue;
        const wants = [
          ...result.continueWith.map((text) => ({ text, kind: "context" as const })),
          ...(result.block !== undefined ? [{ text: result.block, kind: "block" as const }] : []),
        ];
        if (wants.length === 0) continue;
        const cap = continuation(harness).max ?? SAFETY_CONTINUATION_CAP;
        const count = stopCounts.get(harness.id) ?? 0;
        if (count >= cap) {
          notify(
            ctx,
            `${harness.label} ${result.binding.nativeEvent} hooks asked to continue ${count} times; letting the agent stop.`,
            "warning",
          );
          continue;
        }
        bumps.push(harness.id);
        const format = harness.hooks.stopFeedback;
        reasons.push(
          ...wants.map(({ text, kind }) =>
            format
              ? { text: format(text, kind), own: true }
              : {
                  text: `[${harness.label} ${result.binding.nativeEvent} hook] ${text}`,
                  own: false,
                },
          ),
        );
      }
    }
    if (halted || outcome !== "completed" || reasons.length === 0) return undefined;
    for (const id of bumps) stopCounts.set(id, (stopCounts.get(id) ?? 0) + 1);
    return {
      entries: [
        ...event.entries,
        {
          type: "custom_message" as const,
          customType: "rosetta-hook-stop",
          content: [
            ...(reasons.some((reason) => !reason.own)
              ? [
                  "A hook the user configured kept this turn going. Act on its feedback before you finish:",
                ]
              : []),
            ...reasons.map((reason) => reason.text),
          ].join("\n\n"),
          display: true,
        },
      ],
      continue: true,
    };
  });

  pi.on("agent_settled", (event, ctx) => {
    haltAtTurnEnd = false;
    if (!event.aborted) {
      interruptCause = undefined;
      interruptBy = undefined;
      return;
    }
    const cause = interruptCause;
    const by = interruptBy;
    const leaving = switching;
    interruptCause = undefined;
    interruptBy = undefined;
    pendingInterrupt = new Promise<void>((resolve) => {
      setImmediate(() => {
        void interrupt(
          ctx,
          leaving || shuttingDown ? "shutdown" : (cause ?? "user"),
          leaving || shuttingDown || cause === undefined ? undefined : by,
        )
          .catch(() => {})
          .finally(resolve);
      });
    });
  });

  pi.on("session_before_compact", async (event, ctx) => {
    let cancel: string | undefined;
    await dispatch(
      ctx,
      "compact_before",
      {
        compaction: {
          reason: event.reason,
          customInstructions: event.customInstructions,
          summary: undefined,
          willRetry: event.willRetry,
        },
      },
      async (result) => {
        if (result.binding.role !== "compact-gate") return true;
        const reason = result.block ?? result.halt?.reason;
        if (reason === undefined) return true;
        if (event.reason === "overflow") {
          notify(
            ctx,
            `${result.harness.label} ${result.binding.nativeEvent} hook asked to cancel compaction; overflow recovery compaction runs anyway.`,
            "warning",
          );
          return true;
        }
        cancel = `${result.harness.label} ${result.binding.nativeEvent} hook cancelled compaction: ${reason}`;
        return false;
      },
    );
    if (cancel === undefined) return undefined;
    notify(ctx, cancel, "warning");
    return { cancel: true };
  });

  pi.on("session_compact", async (event, ctx) => {
    const results = await dispatch(ctx, "compact_after", {
      compaction: {
        reason: event.reason,
        customInstructions: undefined,
        summary: event.compactionEntry.summary,
        willRetry: event.willRetry,
      },
    });
    for (const result of results) {
      if (result.binding.role === "session-context")
        sessionContext.set(result.harness.id, result.context);
      if (result.binding.role !== "compact-gate" || !result.halt) continue;
      if (event.reason === "manual")
        notify(
          ctx,
          `${result.harness.label} ${result.binding.nativeEvent} hook stopped the agent: ${result.halt.reason}`,
          "warning",
        );
      else halt(ctx, result);
    }
  });

  pi.on("session_shutdown", async (event, ctx) => {
    shuttingDown = true;
    lifetime.abort();
    lifetime = new AbortController();
    if (pendingInterrupt) await pendingInterrupt;
    await dispatch(ctx, "session_end", { sessionEnd: { reason: event.reason } });
  });

  return {
    refresh(ctx) {
      load(ctx);
    },
    withheld(ctx) {
      return discoverHooks(harnesses, ctx.cwd, ctx.hasUI).harnesses.flatMap(
        (item) => item.withheld,
      );
    },
    runtimeDiagnostics() {
      return runtime;
    },
  };
}

function fileText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

export function describeHandler(handler: HookHandler): string {
  const matcher = handler.matcher?.trim() ? ` [${handler.matcher}]` : "";
  return `${handler.nativeEvent}${matcher}: ${previewLine(handler.command, 60)}`;
}
