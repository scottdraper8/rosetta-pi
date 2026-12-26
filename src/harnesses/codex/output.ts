import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asRecord } from "../../shared.js";
import type { ExecResult, HookOutcome } from "../types.js";
import { type CodexEvent, EVENTS, HANDLER, OUTPUT, SPILL } from "./profile.js";

type Field =
  | "bool"
  | "string?"
  | "any"
  | { oneOf: readonly string[] }
  | { object: Readonly<Record<string, Field>>; required: readonly string[] };

type Wire = Readonly<Record<string, Field>>;

const EVENT_NAME: Field = { oneOf: OUTPUT.eventNames };

const UNIVERSAL: Wire = {
  continue: "bool",
  stopReason: "string?",
  suppressOutput: "bool",
  systemMessage: "string?",
};

const specific = (fields: Wire): Field => ({
  object: { hookEventName: EVENT_NAME, ...fields },
  required: ["hookEventName"],
});

const WIRES: Readonly<Record<CodexEvent, Wire | undefined>> = {
  PreToolUse: {
    ...UNIVERSAL,
    decision: { oneOf: ["approve", "block"] },
    reason: "string?",
    hookSpecificOutput: specific({
      permissionDecision: { oneOf: ["allow", "deny", "ask"] },
      permissionDecisionReason: "string?",
      updatedInput: "any",
      additionalContext: "string?",
    }),
  },
  PostToolUse: {
    ...UNIVERSAL,
    decision: { oneOf: ["block"] },
    reason: "string?",
    hookSpecificOutput: specific({ additionalContext: "string?", updatedMCPToolOutput: "any" }),
  },
  UserPromptSubmit: {
    ...UNIVERSAL,
    decision: { oneOf: ["block"] },
    reason: "string?",
    hookSpecificOutput: specific({ additionalContext: "string?" }),
  },
  Stop: { ...UNIVERSAL, decision: { oneOf: ["block"] }, reason: "string?" },
  SessionStart: { ...UNIVERSAL, hookSpecificOutput: specific({ additionalContext: "string?" }) },
  PreCompact: UNIVERSAL,
  PostCompact: UNIVERSAL,
  Interrupt: { systemMessage: "string?" },
  SessionEnd: undefined,
  PreModelRequest: undefined,
  PostModelRequest: undefined,
};

/** Whether `value` fits `field`; null stands for an absent optional value, except where serde wants a bool. */
function fits(value: unknown, field: Field): boolean {
  if (field === "any") return true;
  if (field === "bool") return typeof value === "boolean";
  if (value === null) return true;
  if (field === "string?") return typeof value === "string";
  if ("oneOf" in field) return typeof value === "string" && field.oneOf.includes(value);
  const record = asRecord(value);
  return record !== undefined && checkWire(record, field.object, field.required);
}

function checkWire(
  record: Record<string, unknown>,
  wire: Wire,
  required: readonly string[] = [],
): boolean {
  for (const [key, value] of Object.entries(record)) {
    const field = wire[key];
    if (!field || !fits(value, field)) return false;
  }
  return required.every((key) => record[key] !== undefined && record[key] !== null);
}

function readWire(event: CodexEvent, stdout: string): Record<string, unknown> | undefined {
  const wire = WIRES[event];
  if (!wire) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return undefined;
  }
  const record = asRecord(parsed);
  return record && checkWire(record, wire) ? record : undefined;
}

function looksLikeJson(stdout: string): boolean {
  const text = stdout.trimStart();
  return text.startsWith("{") || text.startsWith("[");
}

const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const nonEmpty = (value: unknown) => {
  const text = str(value)?.trim();
  return text ? text : undefined;
};

interface Outcome extends HookOutcome {
  context: string[];
  messages: string[];
}

function runFailure(result: ExecResult): string | undefined {
  if (result.spawnError !== undefined) return `could not start: ${result.spawnError}`;
  if (result.timedOut) return "timed out";
  if (result.exitCode === null) return "hook exited without a status code";
  return undefined;
}

const INVALID_JSON: Readonly<Record<CodexEvent, string>> = {
  SessionStart: "session start",
  UserPromptSubmit: "user prompt submit",
  PreToolUse: "pre-tool-use",
  PostToolUse: "post-tool-use",
  Stop: "stop hook",
  PreCompact: "PreCompact hook",
  PostCompact: "PostCompact hook",
  Interrupt: "interrupt hook",
  SessionEnd: "session end",
  PreModelRequest: "model request",
  PostModelRequest: "model request",
};

const EXIT2_MISSING: Partial<Record<CodexEvent, string>> = {
  PreToolUse: "a blocking reason",
  PostToolUse: "feedback",
  UserPromptSubmit: "a blocking reason",
  Stop: "a continuation prompt",
};

function readJson(
  event: CodexEvent,
  reply: Record<string, unknown>,
  sync: boolean,
  out: Outcome,
): Outcome {
  const message = str(reply.systemMessage);
  if (message) out.messages.push(message);
  const hso = asRecord(reply.hookSpecificOutput);
  const context = str(hso?.additionalContext);
  const proceed = reply.continue !== false;
  const stopReason = str(reply.stopReason);
  const fail = (failure: string): Outcome => ({ ...out, failure });
  switch (event) {
    case "PreToolUse": {
      const invalid = preToolUseInvalid(reply, hso);
      if (context !== undefined && (!sync || invalid === undefined)) out.context.push(context);
      if (!sync) return out;
      if (invalid !== undefined) return fail(invalid);
      const specificDecision =
        hso !== undefined &&
        (hso.permissionDecision != null ||
          hso.permissionDecisionReason != null ||
          hso.updatedInput != null);
      if (specificDecision) {
        if (hso?.permissionDecision === "deny") {
          const reason = nonEmpty(hso.permissionDecisionReason);
          if (reason) out.block = reason;
        } else if (hso?.permissionDecision === "allow" && hso.updatedInput != null)
          out.updatedInput = hso.updatedInput;
      } else if (reply.decision === "block") {
        const reason = nonEmpty(reply.reason);
        if (reason) out.block = reason;
      }
      return out;
    }
    case "PostToolUse": {
      const invalid =
        reply.suppressOutput === true
          ? "PostToolUse hook returned unsupported suppressOutput"
          : hso?.updatedMCPToolOutput != null
            ? "PostToolUse hook returned unsupported updatedMCPToolOutput"
            : undefined;
      const blocking = reply.decision === "block";
      const invalidBlock =
        blocking && !nonEmpty(reply.reason)
          ? "PostToolUse hook returned decision:block without a non-empty reason"
          : !blocking && proceed && reply.reason != null
            ? "PostToolUse hook returned reason without decision"
            : undefined;
      if (context !== undefined && (!sync || (invalid === undefined && invalidBlock === undefined)))
        out.context.push(context);
      if (!sync) return out;
      if (!proceed) {
        out.replaceOutput = nonEmpty(reply.reason) ?? stopReason ?? OUTPUT.postToolStopped;
        return out;
      }
      if (invalid !== undefined) return fail(invalid);
      if (invalidBlock !== undefined) return fail(invalidBlock);
      if (blocking) out.replaceOutput = reply.reason as string;
      return out;
    }
    case "UserPromptSubmit": {
      const blocking = reply.decision === "block";
      const reason = nonEmpty(reply.reason) && (blocking || reply.continue === true);
      const invalidBlock =
        blocking && !reason
          ? "UserPromptSubmit hook returned decision:block without a non-empty reason"
          : undefined;
      if (context !== undefined && (!sync || invalidBlock === undefined)) out.context.push(context);
      if (!sync) return out;
      if (!proceed) {
        out.halt = { reason: stopReason ?? "", timing: "now" };
        return out;
      }
      if (invalidBlock !== undefined) return fail(invalidBlock);
      if (reason && blocking) out.block = reply.reason as string;
      else if (reason) out.messages.push(str(reply.reason) as string);
      return out;
    }
    case "Stop": {
      if (!sync) return out;
      if (!proceed) {
        out.halt = { reason: stopReason ?? "", timing: "now" };
        return out;
      }
      if (reply.decision === "block") {
        const reason = nonEmpty(reply.reason);
        if (!reason) return fail("Stop hook returned decision:block without a non-empty reason");
        out.continueWith = reason;
      }
      return out;
    }
    case "SessionStart":
      if (context !== undefined) out.context.push(context);
      if (sync && !proceed) out.halt = { reason: stopReason ?? "", timing: "now" };
      return out;
    case "PreCompact":
    case "PostCompact":
      if (sync && !proceed)
        out.halt = { reason: stopReason ?? `${event} hook stopped execution`, timing: "now" };
      return out;
    default:
      return out;
  }
}

function preToolUseInvalid(
  reply: Record<string, unknown>,
  hso: Record<string, unknown> | undefined,
): string | undefined {
  if (reply.continue === false) return "PreToolUse hook returned unsupported continue:false";
  if (reply.stopReason != null) return "PreToolUse hook returned unsupported stopReason";
  if (reply.suppressOutput === true) return "PreToolUse hook returned unsupported suppressOutput";
  const decision = hso?.permissionDecision ?? undefined;
  const reason = hso?.permissionDecisionReason ?? undefined;
  const updated = hso?.updatedInput ?? undefined;
  if (decision !== undefined || reason !== undefined || updated !== undefined) {
    if (updated !== undefined && decision !== "allow")
      return "PreToolUse hook returned updatedInput without permissionDecision:allow";
    switch (decision) {
      case "allow":
        return updated === undefined
          ? "PreToolUse hook returned unsupported permissionDecision:allow"
          : undefined;
      case "ask":
        return "PreToolUse hook returned unsupported permissionDecision:ask";
      case "deny":
        return nonEmpty(reason)
          ? undefined
          : "PreToolUse hook returned permissionDecision:deny without a non-empty permissionDecisionReason";
      default:
        return "PreToolUse hook returned permissionDecisionReason without permissionDecision";
    }
  }
  if (reply.decision === "approve") return "PreToolUse hook returned unsupported decision:approve";
  if (reply.decision === "block")
    return nonEmpty(reply.reason)
      ? undefined
      : "PreToolUse hook returned decision:block without a non-empty reason";
  return reply.reason != null ? "PreToolUse hook returned reason without decision" : undefined;
}

export function parseCodexOutput(
  event: CodexEvent,
  result: ExecResult,
  sync: boolean,
): HookOutcome {
  const out: Outcome = { context: [], messages: [] };
  const ended = runFailure(result);
  if (ended) return { ...out, failure: ended };
  const code = result.exitCode as number;
  const stderr = result.stderr.trim();
  if (event === "SessionEnd" || event === "PreModelRequest" || event === "PostModelRequest")
    return code === 0 ? out : { ...out, failure: stderr || `hook exited with code ${code}` };
  const facts = EVENTS[event];
  if (code === 0) {
    const stdout = result.stdout;
    const trimmed = stdout.trim();
    if (!trimmed) return out;
    const reply = readWire(event, stdout);
    if (reply) return readJson(event, reply, sync, out);
    if (looksLikeJson(stdout))
      return { ...out, failure: `hook returned invalid ${INVALID_JSON[event]} JSON output` };
    if (facts.plain === "context") return { ...out, context: [trimmed] };
    if (facts.plain === "failure" && (sync || event === "Interrupt"))
      return {
        ...out,
        failure:
          event === "Interrupt"
            ? "Interrupt hook returned non-JSON stdout"
            : `hook returned invalid ${INVALID_JSON[event]} JSON output`,
      };
    return out;
  }
  if (code === 2 && facts.exit2 && sync) {
    if (!stderr)
      return {
        ...out,
        failure: `${event} hook exited with code 2 but did not write ${EXIT2_MISSING[event]} to stderr`,
      };
    switch (event) {
      case "PreToolUse":
      case "UserPromptSubmit":
        return { ...out, block: stderr };
      case "PostToolUse":
        return { ...out, replaceOutput: stderr };
      case "Stop":
        return { ...out, continueWith: stderr };
      default:
        return out;
    }
  }
  const compact = event === "PreCompact" || event === "PostCompact";
  return { ...out, failure: (compact && stderr) || `hook exited with code ${code}` };
}

const approxTokens = (bytes: number) => Math.ceil(bytes / SPILL.bytesPerToken);

function floorBoundary(bytes: Buffer, index: number): number {
  let at = Math.min(index, bytes.length);
  while (at > 0 && at < bytes.length && ((bytes[at] ?? 0) & 0xc0) === 0x80) at -= 1;
  return at;
}

function ceilBoundary(bytes: Buffer, index: number): number {
  let at = Math.max(index, 0);
  while (at < bytes.length && ((bytes[at] ?? 0) & 0xc0) === 0x80) at += 1;
  return at;
}

function lineCount(text: string): number {
  if (!text) return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

function truncateMiddle(text: string, tokens: number): string {
  const bytes = Buffer.from(text, "utf8");
  const budget = tokens * SPILL.bytesPerToken;
  if (bytes.length <= budget) return text;
  const left = Math.floor(budget / 2);
  const head = bytes.subarray(0, floorBoundary(bytes, left)).toString("utf8");
  const tail = bytes.subarray(ceilBoundary(bytes, bytes.length - (budget - left))).toString("utf8");
  return `${SPILL.header(approxTokens(bytes.length), lineCount(text))}${head}${SPILL.marker(approxTokens(bytes.length - budget))}${tail}`;
}

/** Codex's hook output spill: text over `limit` approximate tokens is saved under `dir` and replaced by a preview. */
export function spillText(text: string, limit: number, dir: string): string {
  if (limit === 0 || approxTokens(Buffer.byteLength(text, "utf8")) <= limit) return text;
  const path = join(dir, `${randomUUID()}.txt`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, text);
  } catch {
    return truncateMiddle(text, limit);
  }
  const footer = `${SPILL.footer}${path}`;
  const preview = Math.max(0, limit - approxTokens(Buffer.byteLength(footer, "utf8")));
  return `${truncateMiddle(text, preview)}${footer}`;
}

export function spillOutcome(
  event: CodexEvent,
  outcome: HookOutcome,
  contextLimit: number,
  dir: string,
): HookOutcome {
  const spilled: HookOutcome = {
    ...outcome,
    context: outcome.context.map((text) => spillText(text, contextLimit, dir)),
  };
  if (outcome.continueWith !== undefined)
    spilled.continueWith = spillText(outcome.continueWith, HANDLER.defaultContextLimit, dir);
  if (event === "PostToolUse" && outcome.replaceOutput !== undefined)
    spilled.replaceOutput = spillText(outcome.replaceOutput, HANDLER.defaultContextLimit, dir);
  return spilled;
}
