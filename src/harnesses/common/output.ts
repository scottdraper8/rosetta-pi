import { asRecord } from "../../shared.js";
import type { ExecResult } from "../types.js";

export type FieldPath = readonly string[];

/** When trimmed stdout counts as a JSON reply. */
export interface StdoutRule {
  /** Trimmed stdout starting with one of these is a JSON reply. */
  opens: readonly string[];
  /** A reply that opens like JSON but does not end with `}` is plain text instead. */
  mustClose: boolean;
  /** What non-empty stdout that is not a JSON reply is. */
  plain: "text" | "failure";
}

export type StdoutReading =
  | { kind: "empty" }
  | { kind: "text"; text: string }
  | { kind: "json"; value: Record<string, unknown> }
  | { kind: "invalid"; error: string };

/** What the exit code of a run means. */
export interface ExitRule {
  /** The exit code that blocks with a reason; undefined when every non-zero exit is a failure. */
  blockingExit: number | undefined;
  /** The blocking reason taken from stderr (trimmed): all of it, or its first line. */
  stderr: "all" | "first-line";
  /** A blocking exit with empty stderr is a failure instead. */
  requireStderr: boolean;
  /** A JSON reply printed with the blocking exit: read (its blocking reason wins over stderr), or ignored. */
  jsonOnBlockingExit: "read" | "ignore";
  /** A JSON reply printed with another non-zero exit: read in full, read only its block and halt, or ignored (a failure). */
  jsonOnOtherExit: "read" | "blocking-only" | "ignore";
  /** Stdout cut at the output limit: a failure, or read as captured. */
  truncated: "failure" | "read";
}

export type Effect = "block" | "ask" | "allow" | "continue" | "none";

/** A field whose string value decides the run. */
export interface DecisionField {
  path: FieldPath;
  /** Each accepted value and what it means; `failure` makes the reply invalid. */
  values: Readonly<Record<string, Effect | "failure">>;
  /** A value that is not listed (or not a string): the reply fails, or the field is skipped. */
  otherwise: "failure" | "ignore";
  /** Where the reason is read, first non-empty string wins. */
  reason: readonly FieldPath[];
  /** A blocking or continuing decision without a non-empty reason makes the reply invalid. */
  requireReason: boolean;
}

/** A nested object that holds event-specific fields and names the event it answers. */
export interface SpecificBlock {
  key: string;
  eventField: string;
  /** A missing or different event name: the block is ignored, or the reply fails. */
  mismatch: "ignore" | "failure";
}

export type FieldType = "string" | "boolean" | "number" | "object" | "array" | "any";

/** The fields of a JSON reply for one event and what each means. */
export interface FieldSet {
  /** Known top-level keys; a known key of the wrong type fails the reply. */
  keys: Readonly<Record<string, FieldType>>;
  /** Known keys of the specific block. */
  specificKeys: Readonly<Record<string, FieldType>>;
  /** Keys that are not known: ignored, or the reply fails. */
  unknownKeys: "ignore" | "failure";
  specific: SpecificBlock | undefined;
  /** In precedence order: the first field that is present decides. */
  decisions: readonly DecisionField[];
  halt: { path: FieldPath; equals: unknown; reason: readonly FieldPath[] } | undefined;
  /** String fields delivered to the model. */
  context: readonly FieldPath[];
  /** String fields shown to the user. */
  messages: readonly FieldPath[];
  /** Fields the harness interprets itself, returned as found. */
  extract: Readonly<Record<string, FieldPath>>;
}

export interface ReplyRules {
  stdout: StdoutRule;
  exit: ExitRule;
  fields: FieldSet;
}

/** A harness-neutral reading of one run, before the harness applies its per-event rules. */
export interface HookReply {
  failure: string | undefined;
  effect: Effect;
  reason: string | undefined;
  halt: string | undefined;
  context: string[];
  messages: string[];
  /** Fields named in `extract` that were present. */
  values: Record<string, unknown>;
  /** Plain-text stdout of a successful run. */
  text: string | undefined;
  /** How the run ended: exit 0, the blocking exit, another exit, or no exit (timeout, signal, spawn error). */
  exit: "ok" | "blocking" | "other" | "none";
}

function emptyReply(exit: HookReply["exit"]): HookReply {
  return {
    failure: undefined,
    effect: "none",
    reason: undefined,
    halt: undefined,
    context: [],
    messages: [],
    values: {},
    text: undefined,
    exit,
  };
}

/** Classifies trimmed stdout (a leading BOM dropped) as empty, plain text, a JSON object, or invalid. */
export function readStdout(rule: StdoutRule, stdout: string): StdoutReading {
  const text = stdout.replace(/^\uFEFF/, "").trim();
  if (!text) return { kind: "empty" };
  const opens = rule.opens.some((prefix) => text.startsWith(prefix));
  if (!opens || (rule.mustClose && !text.endsWith("}"))) {
    return rule.plain === "text"
      ? { kind: "text", text }
      : { kind: "invalid", error: "stdout is not a JSON object" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      kind: "invalid",
      error: `stdout is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const value = asRecord(parsed);
  return value
    ? { kind: "json", value }
    : { kind: "invalid", error: "stdout is not a JSON object" };
}

export function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0]?.trim() ?? "";
}

/** Reads `path` from `value`; undefined when any step is missing or not an object. */
export function fieldAt(value: Record<string, unknown>, path: FieldPath): unknown {
  let current: unknown = value;
  for (const key of path) {
    const record = asRecord(current);
    if (!record) return undefined;
    current = record[key];
  }
  return current;
}

function typeOk(value: unknown, type: FieldType): boolean {
  switch (type) {
    case "any":
      return true;
    case "array":
      return Array.isArray(value);
    case "object":
      return asRecord(value) !== undefined;
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    default:
      return typeof value === type;
  }
}

function checkKeys(
  record: Record<string, unknown>,
  known: Readonly<Record<string, FieldType>>,
  unknownKeys: FieldSet["unknownKeys"],
  where: string,
): string | undefined {
  for (const [key, value] of Object.entries(record)) {
    const type = known[key];
    if (type === undefined) {
      if (unknownKeys === "failure") return `unknown field ${where}${key}`;
      continue;
    }
    if (value !== null && !typeOk(value, type)) return `field ${where}${key} is not a ${type}`;
    if (value === null && type !== "any") return `field ${where}${key} is null`;
  }
  return undefined;
}

function stringAt(value: Record<string, unknown>, paths: readonly FieldPath[]): string | undefined {
  for (const path of paths) {
    const found = fieldAt(value, path);
    if (typeof found === "string" && found.length > 0) return found;
  }
  return undefined;
}

/** Applies a field set to a parsed JSON reply. */
export function readFields(
  fields: FieldSet,
  value: Record<string, unknown>,
  nativeEvent: string,
): HookReply {
  const reply = emptyReply("ok");
  const fail = (failure: string): HookReply => ({ ...emptyReply("ok"), failure });
  const problem = checkKeys(value, fields.keys, fields.unknownKeys, "");
  if (problem) return fail(problem);
  let view = value;
  const specific = fields.specific;
  if (specific && value[specific.key] !== undefined) {
    const block = asRecord(value[specific.key]);
    if (!block) return fail(`field ${specific.key} is not an object`);
    const event = block[specific.eventField];
    if (event !== nativeEvent) {
      if (specific.mismatch === "failure")
        return fail(
          event === undefined
            ? `${specific.key} is missing ${specific.eventField}`
            : `${specific.key}.${specific.eventField} is not ${nativeEvent}`,
        );
      view = { ...value };
      delete view[specific.key];
    } else {
      const known = { ...fields.specificKeys, [specific.eventField]: "string" as const };
      const nested = checkKeys(block, known, fields.unknownKeys, `${specific.key}.`);
      if (nested) return fail(nested);
    }
  }
  for (const decision of fields.decisions) {
    const found = fieldAt(view, decision.path);
    if (found === undefined || found === null) continue;
    const effect = typeof found === "string" ? decision.values[found] : undefined;
    if (effect === undefined) {
      if (decision.otherwise === "ignore") continue;
      return fail(`unsupported ${decision.path.join(".")} value ${JSON.stringify(found)}`);
    }
    if (effect === "failure")
      return fail(`unsupported ${decision.path.join(".")} value ${JSON.stringify(found)}`);
    const reason = stringAt(view, decision.reason);
    if (decision.requireReason && (effect === "block" || effect === "continue") && !reason)
      return fail(`${decision.path.join(".")} ${JSON.stringify(found)} has no reason`);
    reply.effect = effect;
    reply.reason = reason;
    break;
  }
  if (fields.halt) {
    const found = fieldAt(view, fields.halt.path);
    if (found !== undefined && found === fields.halt.equals)
      reply.halt = stringAt(view, fields.halt.reason) ?? "";
  }
  for (const path of fields.context) {
    const found = fieldAt(view, path);
    if (typeof found === "string" && found.length > 0) reply.context.push(found);
  }
  for (const path of fields.messages) {
    const found = fieldAt(view, path);
    if (typeof found === "string" && found.length > 0) reply.messages.push(found);
  }
  for (const [name, path] of Object.entries(fields.extract)) {
    const found = fieldAt(view, path);
    if (found !== undefined) reply.values[name] = found;
  }
  return reply;
}

function runFailure(result: ExecResult): string | undefined {
  if (result.spawnError !== undefined) return `could not start: ${result.spawnError}`;
  if (result.timedOut) return "timed out";
  if (result.exitCode === null)
    return result.signal ? `killed by ${result.signal}` : "ended without an exit code";
  return undefined;
}

/** Reads one run under an exit rule, a stdout rule, and a field set. */
export function readReply(rules: ReplyRules, result: ExecResult, nativeEvent: string): HookReply {
  const ended = runFailure(result);
  if (ended) return { ...emptyReply("none"), failure: ended };
  const { exit, stdout, fields } = rules;
  const code = result.exitCode as number;
  const kind: HookReply["exit"] =
    code === 0 ? "ok" : code === exit.blockingExit ? "blocking" : "other";
  if (result.stdoutTruncated && exit.truncated === "failure")
    return { ...emptyReply(kind), failure: "stdout exceeded the output limit" };
  const reading = readStdout(stdout, result.stdout);
  const json =
    reading.kind === "json"
      ? { ...readFields(fields, reading.value, nativeEvent), exit: kind }
      : undefined;
  const stderr = exit.stderr === "all" ? result.stderr.trim() : firstLine(result.stderr);
  if (kind === "ok") {
    if (reading.kind === "invalid") return { ...emptyReply(kind), failure: reading.error };
    if (reading.kind === "text") return { ...emptyReply(kind), text: reading.text };
    return json ?? emptyReply(kind);
  }
  if (kind === "blocking") {
    if (exit.requireStderr && !stderr)
      return {
        ...emptyReply(kind),
        failure: `exited with code ${code} but wrote no blocking reason to stderr`,
      };
    const base =
      exit.jsonOnBlockingExit === "read" && json && json.failure === undefined
        ? json
        : emptyReply(kind);
    const jsonReason = base.effect === "block" ? base.reason : undefined;
    return { ...base, effect: "block", reason: jsonReason ?? stderr };
  }
  const failure = `exit ${code}${stderr ? `: ${firstLine(stderr)}` : ""}`;
  if (exit.jsonOnOtherExit === "ignore" || !json) return { ...emptyReply(kind), failure };
  if (json.failure !== undefined) return json;
  if (exit.jsonOnOtherExit === "read") return json;
  const blocking = json.effect === "block";
  if (!blocking && json.halt === undefined) return { ...emptyReply(kind), failure };
  return {
    ...emptyReply(kind),
    effect: blocking ? "block" : "none",
    reason: blocking ? json.reason : undefined,
    halt: json.halt,
  };
}

/** `text` cut to `max` characters with `marker` appended when longer. */
export function capText(text: string, max: number, marker: string): string {
  return text.length <= max ? text : `${text.slice(0, max)}${marker}`;
}
