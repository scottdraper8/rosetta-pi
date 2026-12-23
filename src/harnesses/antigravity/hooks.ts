import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asRecord } from "../../shared.js";
import { type ReplyRules, readReply, readStdout } from "../common/output.js";
import { changedKeys } from "../common/values.js";
import type {
  CombinationPolicy,
  EventBinding,
  EventData,
  ExecResult,
  HookHandler,
  HookOutcome,
  HookProtocol,
  SpawnPlan,
  ToolView,
} from "../types.js";
import { discoverAntigravityHooks, handlerData, hookDir } from "./config.js";
import { toolMatcherSelects } from "./matcher.js";
import {
  type AntigravityEvent,
  CONTINUATION,
  ENV,
  EVENTS,
  OUTPUT,
  PAYLOAD,
  REPLY,
  STOP_REASONS,
} from "./profile.js";
import { antigravityToolViews } from "./views.js";

function selects(
  handler: HookHandler,
  _binding: EventBinding,
  _data: EventData,
  view: ToolView | undefined,
): boolean {
  const own = handlerData.get(handler);
  if (!own) return false;
  if (!EVENTS[own.event].tool) return true;
  return view !== undefined && toolMatcherSelects(own.event, handler.matcher, view.matchNames);
}

function policy(binding: EventBinding): CombinationPolicy {
  return {
    execution: "sequential",
    stopOn: [],
    blockReason: "first",
    rewrite: "last-in-order",
    chainInput: binding.nativeEvent === "PreToolUse",
    chainOutput: binding.nativeEvent === "PostToolUse",
    blockDropsContext: false,
    budgetMs: undefined,
  };
}

const artifactDirs = new Map<string, string>();

function removeArtifactDirs(): void {
  for (const dir of artifactDirs.values()) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
  artifactDirs.clear();
}

/**
 * A private folder per session standing in for the conversation's artifact directory: created with
 * mkdtemp, so nothing another user put in the temp directory is used, and removed when Pi exits.
 * Empty when it cannot be created.
 */
function artifactDirectory(sessionId: string): string {
  const known = artifactDirs.get(sessionId);
  if (known !== undefined) return known;
  try {
    const dir = mkdtempSync(join(tmpdir(), `${PAYLOAD.artifactPrefix}-`));
    if (artifactDirs.size === 0) process.once("exit", removeArtifactDirs);
    artifactDirs.set(sessionId, dir);
    return dir;
  } catch {
    return "";
  }
}

function stopFacts(binding: EventBinding, data: EventData): { reason: string; error: string } {
  if (binding.moment === "interrupt") {
    const cause = data.interrupt?.cause;
    const reason =
      cause !== undefined && Object.hasOwn(STOP_REASONS.interrupt, cause)
        ? STOP_REASONS.interrupt[cause as keyof typeof STOP_REASONS.interrupt]
        : STOP_REASONS.interrupt.user;
    return { reason, error: "" };
  }
  if (data.settle?.outcome === "error")
    return { reason: STOP_REASONS.error, error: data.settle.error?.message ?? "" };
  return { reason: STOP_REASONS.completed, error: "" };
}

/** Every field of the event's hook args with its zero value when unset; internal fields never appear. */
function payload(
  handler: HookHandler,
  binding: EventBinding,
  data: EventData,
  view: ToolView | undefined,
): Record<string, unknown> {
  const event = handler.nativeEvent as AntigravityEvent;
  const c = PAYLOAD.common;
  const out: Record<string, unknown> = {
    [c.conversationId]: data.session.id,
    [c.rootConversationId]: data.session.id,
    [c.workspacePaths]: [data.session.launchCwd],
    [c.transcriptPath]: data.session.file ?? "",
    [c.artifactDirectoryPath]: artifactDirectory(data.session.id),
    [c.modelName]: data.model ?? "",
    [c.lastUserInput]: data.prompt?.text ?? "",
    [c.hookEventName]: event,
    [c.cwd]: data.session.cwd,
  };
  const t = PAYLOAD.tool;
  const step = data.turn?.index ?? 0;
  const toolCall = () => {
    const call = data.tool?.call;
    return {
      [PAYLOAD.toolCall.id]: call?.callId ?? "",
      [PAYLOAD.toolCall.name]: view?.name ?? call?.name ?? "",
      [PAYLOAD.toolCall.args]: view?.input ?? call?.input ?? {},
    };
  };
  switch (event) {
    case "PreToolUse":
      out[t.toolCall] = toolCall();
      out[t.stepIdx] = step;
      break;
    case "PostToolUse": {
      const result = data.tool?.result;
      out[t.toolCall] = toolCall();
      out[t.stepIdx] = step;
      out[t.error] = result?.isError ? result.text : "";
      out[t.result] = result && !result.isError ? result.text : "";
      break;
    }
    case "PreInvocation":
    case "PostInvocation":
      out[PAYLOAD.invocation.invocationNum] = data.turn?.index ?? 0;
      out[PAYLOAD.invocation.initialNumSteps] = 0;
      break;
    case "Stop": {
      const s = PAYLOAD.stop;
      const facts = stopFacts(binding, data);
      out[s.executionNum] = data.stop?.count ?? 0;
      out[s.terminationReason] = facts.reason;
      out[s.error] = facts.error;
      out[s.fullyIdle] = true;
      out[s.continuationActive] = data.stop?.active ?? false;
      break;
    }
    case "SessionStart":
      break;
  }
  return out;
}

/** Keys in byte order at every level, as Go's encoding/json writes the flattened map. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  const record = asRecord(value);
  if (!record) return value;
  return Object.fromEntries(
    Object.keys(record)
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
      .map((key) => [key, sorted(record[key])]),
  );
}

function expandLeadingTilde(command: string, home: string): string {
  if (command === "~") return home;
  return command.startsWith("~/") ? join(home, command.slice(2)) : command;
}

function spawn(handler: HookHandler): SpawnPlan {
  const own = handlerData.get(handler);
  const command = own ? expandLeadingTilde(handler.command, own.homeDir) : handler.command;
  return process.platform === "win32"
    ? { kind: "shell", shell: ENV.shell.win32, shellArgs: ENV.shell.win32Args, command }
    : { kind: "shell", shell: ENV.shell.posix, shellArgs: ENV.shell.posixArgs, command };
}

const RULES: ReplyRules = {
  stdout: { opens: ["{"], mustClose: false, plain: "failure" },
  exit: {
    blockingExit: undefined,
    stderr: "first-line",
    requireStderr: false,
    jsonOnBlockingExit: "ignore",
    jsonOnOtherExit: "ignore",
    truncated: "failure",
  },
  fields: {
    keys: {},
    specificKeys: {},
    unknownKeys: "ignore",
    specific: undefined,
    decisions: [],
    halt: undefined,
    context: [],
    messages: [],
    extract: {},
  },
};

type Fields = Record<string, unknown>;

class ReplyError extends Error {}

/** A proto3 string field: absent, null and "" all mean unset. */
function stringField(fields: Fields, key: string): string | undefined {
  const value = fields[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ReplyError(`${key} is not a string`);
  return value === "" ? undefined : value;
}

function firstPresent(fields: Fields, keys: readonly string[]): unknown {
  for (const key of keys) if (fields[key] !== undefined && fields[key] !== null) return fields[key];
  return undefined;
}

function decision<T extends string>(
  fields: Fields,
  key: string,
  values: Readonly<Record<string, T>>,
  event: string,
): T | undefined {
  const value = stringField(fields, key);
  if (value === undefined) return undefined;
  if (!Object.hasOwn(values, value))
    throw new ReplyError(`unrecognized ${event} ${key} ${JSON.stringify(value)}`);
  return values[value];
}

/** injectSteps: model-facing messages become context, errorMessage.userMessage a user message. */
function injected(fields: Fields): { context: string[]; messages: string[] } {
  const s = REPLY.steps;
  const steps = fields[s.injectSteps];
  const context: string[] = [];
  const messages: string[] = [];
  if (steps === undefined || steps === null) return { context, messages };
  if (!Array.isArray(steps)) throw new ReplyError(`${s.injectSteps} is not a list`);
  for (const [index, raw] of steps.entries()) {
    const step = asRecord(raw);
    if (!step) throw new ReplyError(`${s.injectSteps}[${index}] is not an object`);
    const system = step[s.systemMessage];
    if (system !== undefined && system !== null) {
      const nested = asRecord(system);
      if (!nested)
        throw new ReplyError(`${s.injectSteps}[${index}].${s.systemMessage} is not an object`);
      const text = stringField(nested, s.systemMessage);
      if (text) context.push(text);
    }
    for (const key of [s.userMessage, s.ephemeralMessage]) {
      const text = stringField(step, key);
      if (text) context.push(text);
    }
    const error = step[s.errorMessage];
    if (error !== undefined && error !== null) {
      const nested = asRecord(error);
      if (!nested)
        throw new ReplyError(`${s.injectSteps}[${index}].${s.errorMessage} is not an object`);
      const text = stringField(nested, s.userMessage);
      if (text) messages.push(text);
    }
  }
  return { context, messages };
}

function preToolUse(fields: Fields, view: ToolView | undefined): HookOutcome {
  const r = REPLY.preToolUse;
  const effect = decision(fields, r.decision, r.decisions, "PreToolUse");
  const reason = stringField(fields, r.reason);
  const allowTool = firstPresent(fields, r.legacyAllow);
  if (allowTool !== undefined && typeof allowTool !== "boolean")
    throw new ReplyError(`${r.legacyAllow[0]} is not a boolean`);
  const legacyReason = firstPresent(fields, r.legacyDeny);
  if (legacyReason !== undefined && typeof legacyReason !== "string")
    throw new ReplyError(`${r.legacyDeny[0]} is not a string`);
  const legacyDeny = allowTool === false || (!!legacyReason && allowTool !== true);
  const overwrite = fields[r.overwrite];
  if (overwrite !== undefined && overwrite !== null && !asRecord(overwrite))
    throw new ReplyError(`${r.overwrite} is not an object`);
  const outcome: HookOutcome & { context: string[] } = { context: [], messages: [] };
  if (effect === "block")
    return { ...outcome, block: reason ?? (legacyReason || "Blocked by an Antigravity hook.") };
  if (legacyDeny)
    return { ...outcome, block: legacyReason || reason || "Blocked by an Antigravity hook." };
  if (effect === "ask") outcome.ask = reason ?? "";
  const changes = asRecord(overwrite);
  if (changes && view) {
    const merged = { ...view.input, ...changes };
    const keys = changedKeys(view.input, merged);
    if (keys.length > 0) {
      outcome.updatedInput = merged;
      outcome.context.push(`A hook modified the tool arguments: ${keys.join(", ")}.`);
    }
  }
  return outcome;
}

function interpret(
  event: AntigravityEvent,
  fields: Fields,
  view: ToolView | undefined,
): HookOutcome {
  const empty: HookOutcome = { context: [], messages: [] };
  switch (event) {
    case "PreToolUse":
      return preToolUse(fields, view);
    case "PostToolUse": {
      const value = fields[REPLY.postToolUse.overwriteResult];
      if (value === undefined || value === null) return empty;
      if (typeof value !== "string")
        throw new ReplyError(`${REPLY.postToolUse.overwriteResult} is not a string`);
      return { ...empty, replaceOutput: value };
    }
    case "Stop": {
      const r = REPLY.stop;
      const effect = decision(fields, r.decision, r.decisions, "Stop");
      const reason = stringField(fields, r.reason);
      if (effect !== "continue") return empty;
      return { ...empty, continueWith: reason ?? "Continue working." };
    }
    case "SessionStart":
      return { ...empty, ...injected(fields) };
    case "PreInvocation":
    case "PostInvocation": {
      const steps = injected(fields);
      const behavior = stringField(fields, REPLY.steps.terminationBehavior);
      if (behavior !== REPLY.steps.terminate) return { ...empty, ...steps };
      return {
        ...empty,
        ...steps,
        halt: {
          reason: steps.messages.join("\n") || `${event} hook ended the turn`,
          timing: "now",
        },
      };
    }
  }
}

/** Any non-zero exit, timeout, overflow, non-object stdout or unrecognized decision is a failure (fail open). */
function parse(
  handler: HookHandler,
  _binding: EventBinding,
  _data: EventData,
  view: ToolView | undefined,
  result: ExecResult,
): HookOutcome {
  const event = handler.nativeEvent as AntigravityEvent;
  const reply = readReply(RULES, result, event);
  if (reply.failure !== undefined) return { context: [], messages: [], failure: reply.failure };
  const reading = readStdout(RULES.stdout, result.stdout);
  if (reading.kind !== "json") return { context: [], messages: [] };
  try {
    return interpret(event, reading.value, view);
  } catch (error) {
    if (error instanceof ReplyError) return { context: [], messages: [], failure: error.message };
    throw error;
  }
}

const bindings: EventBinding[] = [
  ...Object.entries(EVENTS).map(([name, facts]): EventBinding => {
    const binding: EventBinding = { nativeEvent: name, moment: facts.moment, role: facts.role };
    if (name === "PostInvocation")
      return { ...binding, when: (data) => data.turnEnd?.outcome !== "aborted" };
    return binding;
  }),
  {
    nativeEvent: "Stop",
    moment: "interrupt",
    role: "observe",
    when: (data) =>
      data.interrupt !== undefined && Object.hasOwn(STOP_REASONS.interrupt, data.interrupt.cause),
  },
];

export const antigravityHooks: HookProtocol = {
  rediscover: "session",
  discover: discoverAntigravityHooks,
  bindings,
  toolViews: antigravityToolViews,
  selects,
  dedupeKey: () => undefined,
  policy,
  payload,
  stdin: (value) => JSON.stringify(sorted(value)),
  cwd: (handler) => hookDir(handler),
  env: (_handler, data) => ({ set: { [ENV.conversationId]: data.session.id }, unset: [] }),
  spawn,
  outputLimitBytes: OUTPUT.outputLimitBytes,
  asyncConcurrency: undefined,
  parse,
  continuation: () => ({ max: CONTINUATION.max, reset: CONTINUATION.reset }),
  sessionSource: (reason) => reason,
  endReason: (reason) => reason,
};
