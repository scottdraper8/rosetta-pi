import { asRecord } from "../../shared.js";
import { capText, firstLine, readStdout } from "../common/output.js";
import type {
  EventBinding,
  EventData,
  ExecResult,
  HookHandler,
  HookOutcome,
  ToolView,
} from "../types.js";
import { type GrokEvent, OUTPUT } from "./profile.js";
import { replacementText } from "./views.js";

type Json = Record<string, unknown>;

const cap = (text: string) => capText(text, OUTPUT.contextCap, "");

function outcome(fields: Partial<HookOutcome> = {}): HookOutcome {
  return { context: [], messages: [], ...fields };
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** How the run ended, before its stdout is read. */
function ended(result: ExecResult): string | undefined {
  if (result.spawnError !== undefined) return `could not start: ${result.spawnError}`;
  if (result.timedOut) return "timed out";
  if (result.exitCode === null)
    return `killed by ${result.signal ?? "a signal"}${result.stderr.trim() ? `: ${firstLine(result.stderr)}` : ""}`;
  return undefined;
}

function exitFailure(code: number, stderr: string): string {
  const line = firstLine(stderr);
  return `exit code ${code}${line ? `: ${line}` : ""}`;
}

/** Field types Grok checks; a known field of another type fails the reply. */
const TYPES: Readonly<Record<string, "string" | "boolean" | "object">> = {
  decision: "string",
  reason: "string",
  continue: "boolean",
  stopReason: "string",
  systemMessage: "string",
  suppressOutput: "boolean",
  hookSpecificOutput: "object",
};

const SPECIFIC_TYPES: Readonly<Record<string, "string" | "object">> = {
  hookEventName: "string",
  permissionDecision: "string",
  permissionDecisionReason: "string",
  additionalContext: "string",
};

function typeProblem(value: Json): string | undefined {
  const check = (record: Json, types: Readonly<Record<string, string>>, where: string) => {
    for (const [key, type] of Object.entries(types)) {
      const found = record[key];
      if (found === undefined || found === null) continue;
      const okType = type === "object" ? asRecord(found) !== undefined : typeof found === type;
      if (!okType) return `field ${where}${key} is not a ${type}`;
    }
    return undefined;
  };
  const top = check(value, TYPES, "");
  if (top) return top;
  const specific = asRecord(value.hookSpecificOutput);
  return specific ? check(specific, SPECIFIC_TYPES, "hookSpecificOutput.") : undefined;
}

type Reading =
  | { kind: "none" }
  | { kind: "json"; value: Json; specific: Json }
  | { kind: "invalid"; error: string };

function reading(result: ExecResult): Reading {
  const read = readStdout({ opens: ["{"], mustClose: false, plain: "text" }, result.stdout);
  if (read.kind === "invalid") return { kind: "invalid", error: read.error };
  if (read.kind !== "json") return { kind: "none" };
  const problem = typeProblem(read.value);
  if (problem) return { kind: "invalid", error: problem };
  return {
    kind: "json",
    value: read.value,
    specific: asRecord(read.value.hookSpecificOutput) ?? {},
  };
}

/** Levels of arrays and objects in `value`: 0 for a scalar, 1 for a flat object. */
function depth(value: unknown): number {
  if (typeof value !== "object" || value === null) return 0;
  let deepest = 0;
  for (const child of Object.values(value)) deepest = Math.max(deepest, depth(child));
  return deepest + 1;
}

function halted(value: Json): string | undefined {
  return value.continue === false ? (str(value.stopReason) ?? "") : undefined;
}

function preToolUse(handler: HookHandler, result: ExecResult): HookOutcome {
  const failed = ended(result);
  if (failed) return outcome({ failure: failed });
  const code = result.exitCode as number;
  if (result.stdoutTruncated && code !== OUTPUT.blockingExit)
    return outcome({ block: OUTPUT.overLimit });
  const read = reading(result);
  const stderrLine = firstLine(result.stderr);
  if (read.kind === "invalid") {
    if (code === OUTPUT.blockingExit) return outcome({ block: stderrLine || read.error });
    return outcome({ failure: code === 0 ? read.error : exitFailure(code, result.stderr) });
  }
  if (read.kind === "none") {
    if (code === 0) return outcome();
    if (code === OUTPUT.blockingExit)
      return outcome({ block: stderrLine || `blocked by hook '${handler.name}'` });
    return outcome({ failure: exitFailure(code, result.stderr) });
  }
  const { value, specific } = read;
  const halt = halted(value);
  const raw = specific.permissionDecision ?? value.decision;
  const decision =
    raw === undefined || raw === null ? undefined : OUTPUT.preToolDecisions[raw as string];
  const reason = str(specific.permissionDecisionReason) ?? str(value.reason);
  const unknown = raw !== undefined && raw !== null && decision === undefined;
  const base: Partial<HookOutcome> = {};
  if (halt !== undefined) base.halt = { reason: halt, timing: "now" };
  if (code === OUTPUT.blockingExit) {
    const named = unknown ? `unsupported decision ${JSON.stringify(raw)}` : undefined;
    const why = decision === "block" ? reason : undefined;
    return outcome({
      ...base,
      block: why ?? named ?? (stderrLine || `blocked by hook '${handler.name}'`),
    });
  }
  if (code !== 0) {
    return outcome({
      ...base,
      failure: exitFailure(code, result.stderr),
      ...(decision === "block" ? { block: reason ?? `blocked by hook '${handler.name}'` } : {}),
    });
  }
  if (unknown) return outcome({ ...base, failure: `unsupported decision ${JSON.stringify(raw)}` });
  if (decision === "block")
    return outcome({ ...base, block: reason ?? `blocked by hook '${handler.name}'` });
  if (decision === "defer") return outcome(base);
  const out = outcome(base);
  const context = str(specific.additionalContext);
  const updated = specific.updatedInput;
  if (updated !== undefined && updated !== null) {
    if (depth(updated) > OUTPUT.nestingLimit)
      return outcome({ ...base, block: `${OUTPUT.unreadPrefix}${OUTPUT.tooDeep("updatedInput")}` });
    const record = asRecord(updated);
    if (!record) return outcome({ ...base, block: "updatedInput is not an object" });
    if (Object.keys(record).length > 0) out.updatedInput = record;
  }
  return {
    ...out,
    ...(decision === "ask" ? { ask: reason ?? `hook '${handler.name}' asks to confirm` } : {}),
    context: context ? [cap(context)] : [],
  };
}

function userPromptSubmit(handler: HookHandler, result: ExecResult): HookOutcome {
  const failed = ended(result);
  if (failed) return outcome({ failure: failed });
  const code = result.exitCode as number;
  if (result.stdoutTruncated && code !== OUTPUT.blockingExit)
    return outcome({ block: OUTPUT.overLimit });
  const read = reading(result);
  const stderr = result.stderr.trim();
  const fallback = `Prompt blocked by hook '${handler.name}'`;
  if (read.kind !== "json") {
    if (code === OUTPUT.blockingExit) return outcome({ block: stderr || fallback });
    if (code !== 0) return outcome({ failure: exitFailure(code, result.stderr) });
    return read.kind === "invalid" ? outcome({ failure: read.error }) : outcome();
  }
  const { value } = read;
  const halt = halted(value);
  const blocks = code === OUTPUT.blockingExit || value.decision === "block" || halt !== undefined;
  const messages = code === 0 && str(value.systemMessage) ? [value.systemMessage as string] : [];
  if (blocks)
    return outcome({
      block: str(value.stopReason) ?? str(value.reason) ?? (stderr || fallback),
      messages,
    });
  if (code !== 0) return outcome({ failure: exitFailure(code, result.stderr) });
  return outcome({ messages });
}

function stop(handler: HookHandler, result: ExecResult): HookOutcome {
  const failed = ended(result);
  if (failed) return outcome({ failure: failed });
  const code = result.exitCode as number;
  const read = result.stdoutTruncated
    ? ({ kind: "invalid", error: OUTPUT.overLimit } as const)
    : reading(result);
  if (read.kind !== "json") {
    if (code === OUTPUT.blockingExit) {
      const stderr = result.stderr.trim();
      return outcome({ continueWith: stderr || `Blocked by stop hook '${handler.name}'` });
    }
    if (code !== 0) return outcome({ failure: exitFailure(code, result.stderr) });
    return read.kind === "invalid" ? outcome({ failure: read.error }) : outcome();
  }
  const { value, specific } = read;
  const halt = halted(value);
  if (halt !== undefined) return outcome({ halt: { reason: halt, timing: "now" } });
  const decision = value.decision;
  if (decision !== undefined && decision !== null && decision !== "block" && decision !== "approve")
    return outcome({ failure: `unsupported decision ${JSON.stringify(decision)}` });
  const wants: string[] = [];
  if (decision === "block")
    wants.push(cap(str(value.reason) ?? `Blocked by stop hook '${handler.name}'`));
  const context = str(specific.additionalContext);
  if (context) wants.push(cap(context));
  return outcome({ ...(wants.length ? { continueWith: wants.join("\n\n") } : {}) });
}

function postToolUse(
  data: EventData,
  view: ToolView | undefined,
  result: ExecResult,
  canBlock: boolean,
): HookOutcome {
  const failed = ended(result);
  if (failed) return outcome({ failure: failed });
  const code = result.exitCode as number;
  const read = result.stdoutTruncated
    ? ({ kind: "invalid", error: OUTPUT.overLimit } as const)
    : reading(result);
  const blocking = canBlock && code === OUTPUT.blockingExit;
  const stderr = result.stderr.trim();
  if (read.kind !== "json") {
    if (blocking && stderr)
      return outcome({ context: [cap(stderr)], failure: exitFailure(code, result.stderr) });
    if (code !== 0) return outcome({ failure: exitFailure(code, result.stderr) });
    return read.kind === "invalid" ? outcome({ failure: read.error }) : outcome();
  }
  const { value, specific } = read;
  const failures: string[] = [];
  const context: string[] = [];
  const halt = halted(value);
  let reason: string | undefined;
  if (canBlock) {
    if (value.decision === "block") reason = str(value.reason);
    else if (value.decision !== undefined && value.decision !== null)
      failures.push(`unsupported decision ${JSON.stringify(value.decision)}`);
    if (!reason && blocking && stderr) reason = stderr;
  }
  if (reason) context.push(cap(reason));
  const out: Partial<HookOutcome> = {};
  if (halt !== undefined) out.halt = { reason: halt, timing: "after-tool" };
  if (code !== 0) {
    failures.unshift(exitFailure(code, result.stderr));
    return outcome({ ...out, context, failure: failures.join("; ") });
  }
  const extra = str(specific.additionalContext);
  if (extra) context.push(cap(extra));
  const call = data.tool?.call;
  const current = data.tool?.result?.text;
  for (const key of ["updatedToolOutput", "updatedMCPToolOutput"] as const) {
    const replacement = specific[key];
    if (replacement === undefined || replacement === null || !call) continue;
    if (canBlock && key === "updatedMCPToolOutput" && !call.mcp) continue;
    if (depth(replacement) > OUTPUT.nestingLimit) {
      failures.push(OUTPUT.tooDeep(key));
      out.replaceOutput = `${OUTPUT.withheldPrefix}${OUTPUT.tooDeep(key)}`;
      continue;
    }
    const text = canBlock
      ? replacementText(call, replacement)
      : typeof replacement === "string"
        ? replacement
        : JSON.stringify(replacement);
    if (text === undefined) {
      failures.push(`${key} is not a Grok tool output for ${view?.name ?? call.name}`);
      continue;
    }
    if (text !== current)
      out.replaceOutput = capText(text, (current?.length ?? 0) + OUTPUT.replacementGrowth, "");
  }
  return outcome({ ...out, context, ...(failures.length ? { failure: failures.join("; ") } : {}) });
}

/** Observe-only events read only a top-level `systemMessage` on exit 0. */
function observe(event: GrokEvent, binding: EventBinding, result: ExecResult): HookOutcome {
  const failed = ended(result);
  if (failed) return outcome({ failure: failed });
  if (event === "StopFailure") return outcome();
  const code = result.exitCode as number;
  if (code !== 0) return outcome({ failure: exitFailure(code, result.stderr) });
  if (result.stdoutTruncated) return outcome({ failure: OUTPUT.overLimit });
  const read = reading(result);
  if (read.kind === "invalid") return outcome({ failure: read.error });
  if (read.kind !== "json") return outcome();
  const silent =
    (OUTPUT.silentEvents as readonly string[]).includes(event) || binding.moment === "session_end";
  const message = str(read.value.systemMessage);
  return outcome({ messages: message && !silent ? [message] : [] });
}

export function parse(
  handler: HookHandler,
  binding: EventBinding,
  data: EventData,
  view: ToolView | undefined,
  result: ExecResult,
): HookOutcome {
  const event = handler.nativeEvent as GrokEvent;
  if (binding.role === "observe") return observe(event, binding, result);
  switch (event) {
    case "PreToolUse":
      return preToolUse(handler, result);
    case "UserPromptSubmit":
      return userPromptSubmit(handler, result);
    case "Stop":
      return stop(handler, result);
    case "PostToolUse":
      return postToolUse(data, view, result, true);
    case "PostToolUseFailure":
      return postToolUse(data, view, result, false);
    default:
      return observe(event, binding, result);
  }
}
