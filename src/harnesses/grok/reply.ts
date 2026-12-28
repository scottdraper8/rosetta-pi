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
import { type GrokEvent, OUTPUT, REPLY } from "./profile.js";
import { replacementText, uncutRewrite } from "./views.js";

type Json = Record<string, unknown>;

const cap = (text: string) => capText(text, OUTPUT.contextCap, "");

function outcome(fields: Partial<HookOutcome> = {}): HookOutcome {
  return { context: [], messages: [], ...fields };
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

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
  const top = check(value, REPLY.types, "");
  if (top) return top;
  const specific = asRecord(value[REPLY.specific]);
  return specific ? check(specific, REPLY.specificTypes, `${REPLY.specific}.`) : undefined;
}

type Reading =
  | { kind: "none" }
  | { kind: "json"; value: Json; specific: Json }
  | { kind: "invalid"; error: string }
  | { kind: "over"; reason: string };

const BLANK = new Set([" ", "\t", "\n", "\r"]);
const ESCAPES = new Set(['"', "\\", "/", "b", "f", "n", "r", "t"]);
const NUMBER_PREFIX = /^-?(?:(?:0|[1-9]\d*)(?:\.\d*)?(?:[eE][+-]?\d*)?)?$/;
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const LITERALS = ["true", "false", "null"];

function stringEnd(text: string, start: number): number | "open" | "bad" {
  let i = start + 1;
  while (i < text.length) {
    const char = text[i] as string;
    if (char === '"') return i + 1;
    if (char < " ") return "bad";
    if (char === "\\") {
      const next = text[i + 1];
      if (next === undefined) return "open";
      if (next === "u") {
        const hex = text.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]*$/.test(hex)) return "bad";
        if (hex.length < 4) return "open";
        i += 6;
        continue;
      }
      if (!ESCAPES.has(next)) return "bad";
      i += 2;
      continue;
    }
    i++;
  }
  return "open";
}

type Expect = "value" | "value-or-close" | "key" | "key-or-close" | "colon" | "after";

function couldContinue(text: string): boolean {
  const stack: string[] = [];
  let expect = "value" as Expect;
  let i = 0;
  while (i < text.length) {
    const char = text[i] as string;
    if (BLANK.has(char)) {
      i++;
      continue;
    }
    if (expect === "after") {
      const top = stack.at(-1);
      if (top === undefined) return false;
      if (char === ",") expect = top === "{" ? "key" : "value";
      else if ((char === "}" && top === "{") || (char === "]" && top === "[")) stack.pop();
      else return false;
      i++;
      continue;
    }
    if (expect === "colon") {
      if (char !== ":") return false;
      expect = "value";
      i++;
      continue;
    }
    if (
      (expect === "key-or-close" && char === "}") ||
      (expect === "value-or-close" && char === "]")
    ) {
      stack.pop();
      expect = "after";
      i++;
      continue;
    }
    if (char === '"') {
      const end = stringEnd(text, i);
      if (end === "open") return true;
      if (end === "bad") return false;
      const key: boolean = expect === "key" || expect === "key-or-close";
      expect = key ? "colon" : "after";
      i = end;
      continue;
    }
    if (expect === "key" || expect === "key-or-close") return false;
    if (char === "{" || char === "[") {
      stack.push(char);
      expect = char === "{" ? "key-or-close" : "value-or-close";
      i++;
      continue;
    }
    let end = i;
    while (end < text.length && /[0-9A-Za-z+.-]/.test(text[end] as string)) end++;
    const token = text.slice(i, end);
    if (end === text.length)
      return NUMBER_PREFIX.test(token) || LITERALS.some((word) => word.startsWith(token));
    if (!token || !(NUMBER.test(token) || LITERALS.includes(token))) return false;
    expect = "after";
    i = end;
  }
  return true;
}

function pastLimit(result: ExecResult): boolean {
  if (!result.stdoutTruncated || result.stdoutOverflowBlank) return false;
  const text = result.stdout.replace(/^\uFEFF/, "").trimStart();
  return text.startsWith("{") && couldContinue(text);
}

function count(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + count(item), 1);
  const record = asRecord(value);
  if (!record) return 1;
  let total = 1;
  for (const item of Object.values(record)) total += 1 + count(item);
  return total;
}

function reading(result: ExecResult): Reading {
  if (pastLimit(result)) return { kind: "over", reason: OUTPUT.overLimit };
  const read = readStdout({ opens: ["{"], mustClose: false, plain: "text" }, result.stdout);
  if (read.kind === "invalid") return { kind: "invalid", error: read.error };
  if (read.kind !== "json") return { kind: "none" };
  if (count(read.value) > OUTPUT.valueLimit) return { kind: "over", reason: OUTPUT.overValues };
  const problem = typeProblem(read.value);
  if (problem) return { kind: "invalid", error: problem };
  return {
    kind: "json",
    value: read.value,
    specific: asRecord(read.value[REPLY.specific]) ?? {},
  };
}

function depth(value: unknown): number {
  if (typeof value !== "object" || value === null) return 0;
  let deepest = 0;
  for (const child of Object.values(value)) deepest = Math.max(deepest, depth(child));
  return deepest + 1;
}

function halted(value: Json): string | undefined {
  return value[REPLY.continue] === false ? (str(value[REPLY.stopReason]) ?? "") : undefined;
}

function unread(read: Reading): Exclude<Reading, { kind: "over" }> {
  return read.kind === "over" ? { kind: "invalid", error: read.reason } : read;
}

function preToolUse(
  handler: HookHandler,
  data: EventData,
  view: ToolView | undefined,
  result: ExecResult,
): HookOutcome {
  const failed = ended(result);
  if (failed) return outcome({ failure: failed });
  const code = result.exitCode as number;
  const first = reading(result);
  if (first.kind === "over" && code !== OUTPUT.blockingExit)
    return outcome({ block: first.reason });
  const read = unread(first);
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
  const raw = specific[REPLY.permissionDecision] ?? value[REPLY.decision];
  const decision =
    raw === undefined || raw === null ? undefined : OUTPUT.preToolDecisions[raw as string];
  const reason = str(specific[REPLY.permissionDecisionReason]) ?? str(value[REPLY.reason]);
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
  const context = str(specific[REPLY.additionalContext]);
  const updated = specific[REPLY.updatedInput];
  if (updated !== undefined && updated !== null) {
    if (depth(updated) > OUTPUT.nestingLimit)
      return outcome({
        ...base,
        block: `${OUTPUT.unreadPrefix}${OUTPUT.tooDeep(REPLY.updatedInput)}`,
      });
    const record = asRecord(updated);
    if (!record) return outcome({ ...base, failure: `${REPLY.updatedInput} is not an object` });
    const call = data.tool?.call;
    const whole = call && view ? uncutRewrite(call, view.input, record) : record;
    if (!whole) return outcome({ ...base, block: OUTPUT.truncatedMarkRefused });
    if (Object.keys(whole).length > 0) out.updatedInput = whole;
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
  const first = reading(result);
  if (first.kind === "over" && code !== OUTPUT.blockingExit)
    return outcome({ block: first.reason });
  const read = unread(first);
  const stderr = result.stderr.trim();
  const fallback = `Prompt blocked by hook '${handler.name}'`;
  if (read.kind !== "json") {
    if (code === OUTPUT.blockingExit) return outcome({ block: stderr || fallback });
    if (code !== 0) return outcome({ failure: exitFailure(code, result.stderr) });
    return read.kind === "invalid" ? outcome({ failure: read.error }) : outcome();
  }
  const { value } = read;
  const halt = halted(value);
  const blocks =
    code === OUTPUT.blockingExit || value[REPLY.decision] === REPLY.block || halt !== undefined;
  const message = str(value[REPLY.systemMessage]);
  const messages = code === 0 && message ? [message] : [];
  if (blocks)
    return outcome({
      block: str(value[REPLY.stopReason]) ?? str(value[REPLY.reason]) ?? (stderr || fallback),
      messages,
    });
  if (code !== 0) return outcome({ failure: exitFailure(code, result.stderr) });
  return outcome({ messages });
}

function stop(handler: HookHandler, result: ExecResult): HookOutcome {
  const failed = ended(result);
  if (failed) return outcome({ failure: failed });
  const code = result.exitCode as number;
  const read = unread(reading(result));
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
  const decision = value[REPLY.decision];
  if (
    decision !== undefined &&
    decision !== null &&
    decision !== REPLY.block &&
    decision !== REPLY.approve
  )
    return outcome({ failure: `unsupported decision ${JSON.stringify(decision)}` });
  const wants: string[] = [];
  if (decision === REPLY.block)
    wants.push(cap(str(value[REPLY.reason]) ?? `Blocked by stop hook '${handler.name}'`));
  const context = str(specific[REPLY.additionalContext]);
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
  const read = unread(reading(result));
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
    const decision = value[REPLY.decision];
    if (decision === REPLY.block) reason = str(value[REPLY.reason]);
    else if (decision !== undefined && decision !== null)
      failures.push(`unsupported decision ${JSON.stringify(decision)}`);
    if (!reason && blocking && stderr) reason = stderr;
  }
  if (reason) context.push(cap(reason));
  const out: Partial<HookOutcome> = {};
  if (halt !== undefined) out.halt = { reason: halt, timing: "after-tool" };
  if (code !== 0) {
    failures.unshift(exitFailure(code, result.stderr));
    return outcome({ ...out, context, failure: failures.join("; ") });
  }
  const extra = str(specific[REPLY.additionalContext]);
  if (extra) context.push(cap(extra));
  const call = data.tool?.call;
  const current = data.tool?.result?.text;
  for (const key of canBlock ? REPLY.outputKeys : []) {
    const replacement = specific[key];
    if (replacement === undefined || replacement === null || !call) continue;
    if (key === REPLY.mcpOutputKey && !call.mcp) continue;
    if (depth(replacement) > OUTPUT.nestingLimit) {
      failures.push(OUTPUT.tooDeep(key));
      out.replaceOutput = `${OUTPUT.withheldPrefix}${OUTPUT.tooDeep(key)}`;
      continue;
    }
    const text = replacementText(call, replacement);
    if (text === undefined) {
      failures.push(`${key} is not a Grok tool output for ${view?.name ?? call.name}`);
      continue;
    }
    if (text !== current)
      out.replaceOutput = capText(text, (current?.length ?? 0) + OUTPUT.replacementGrowth, "");
  }
  return outcome({ ...out, context, ...(failures.length ? { failure: failures.join("; ") } : {}) });
}

function observe(event: GrokEvent, binding: EventBinding, result: ExecResult): HookOutcome {
  const failed = ended(result);
  if (failed) return outcome({ failure: failed });
  if (event === "StopFailure") return outcome();
  const code = result.exitCode as number;
  if (code !== 0) return outcome({ failure: exitFailure(code, result.stderr) });
  const read = unread(reading(result));
  if (read.kind === "invalid") return outcome({ failure: read.error });
  if (read.kind !== "json") return outcome();
  const silent =
    (OUTPUT.silentEvents as readonly string[]).includes(event) || binding.moment === "session_end";
  const message = str(read.value[REPLY.systemMessage]);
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
      return preToolUse(handler, data, view, result);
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
