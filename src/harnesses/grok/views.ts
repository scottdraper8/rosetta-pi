import { asRecord } from "../../shared.js";
import type { MapBack, PiToolCall, PiToolResult, ToolView, ToolViewContext } from "../types.js";
import { OUTPUT, PAYLOAD, TOOLS } from "./profile.js";

type Input = Readonly<Record<string, unknown>>;

/** Per Grok input key: writes the Pi argument, or returns why it cannot. */
type KeyMap = Readonly<
  Record<string, (value: unknown, next: Record<string, unknown>) => string | undefined>
>;

const ok = (input: Record<string, unknown>): MapBack => ({ ok: true, input });
const fail = (reason: string): MapBack => ({ ok: false, reason });

const num = (value: unknown) => (typeof value === "number" ? value : undefined);
const str = (value: unknown) => (typeof value === "string" ? value : undefined);

function defined(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

/** What the payload needs about a view beyond its input. */
interface ViewFacts {
  /** Absolute path the tool works on, for result shapes. */
  absolutePath: string | undefined;
  cwd: string;
}

const facts = new WeakMap<ToolView, ViewFacts>();

export function viewFacts(view: ToolView): ViewFacts | undefined {
  return facts.get(view);
}

/**
 * `updatedInput` replaces Grok's input wholesale: every Pi argument is rebuilt from the keys present,
 * starting from `base` (arguments Grok does not show).
 */
function wholesale(
  updated: unknown,
  base: Record<string, unknown>,
  keys: KeyMap,
  pass: readonly string[] = [],
): MapBack {
  const record = asRecord(updated);
  if (!record) return fail("updatedInput is not an object");
  const next: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue;
    const apply = keys[key];
    if (!apply) {
      if (pass.includes(key)) continue;
      return fail(`updatedInput.${key} has no Pi equivalent`);
    }
    const problem = apply(value, next);
    if (problem) return fail(problem);
  }
  return ok(next);
}

function setString(piKey: string, label: string) {
  return (value: unknown, next: Record<string, unknown>) => {
    if (typeof value !== "string") return `${label} must be a string`;
    next[piKey] = value;
    return undefined;
  };
}

function setNumber(piKey: string, label: string, scale = 1) {
  return (value: unknown, next: Record<string, unknown>) => {
    if (value === null) return undefined;
    if (typeof value !== "number" || !Number.isFinite(value)) return `${label} must be a number`;
    next[piKey] = value / scale;
    return undefined;
  };
}

function only(label: string, allowed: readonly unknown[]) {
  return (value: unknown) =>
    value === null || allowed.includes(value) ? undefined : `${label} has no Pi equivalent`;
}

function view(
  name: string,
  input: Record<string, unknown>,
  part: number | undefined,
  mapBack: ToolView["mapBack"],
  known: ViewFacts,
): ToolView {
  const shown: ToolView = {
    name,
    input,
    matchNames: [name, ...(TOOLS.aliases[name] ?? [])],
    part,
    mapBack,
  };
  facts.set(shown, known);
  return shown;
}

/** Pi arguments a hook's input never names, kept through a wholesale rewrite. */
function keep(current: Input, names: readonly string[]): Record<string, unknown> {
  return defined(Object.fromEntries(names.map((name) => [name, current[name]])));
}

/** The Grok tool call or calls a Pi tool call is shown to Grok hooks as, paths as the model wrote them. */
export function grokToolViews(call: PiToolCall, ctx: ToolViewContext): ToolView[] {
  const input = call.input;
  const absolute = (raw: unknown) => (typeof raw === "string" ? ctx.resolvePath(raw) : undefined);
  const known = (path: unknown): ViewFacts => ({ absolutePath: absolute(path), cwd: ctx.cwd });
  if (call.mcp) {
    const name = `${call.mcp.server}${TOOLS.mcpSeparator}${call.mcp.tool}`;
    return [
      view(
        name,
        { ...input },
        undefined,
        (updated) => {
          const record = asRecord(updated);
          return record ? ok({ ...record }) : fail("updatedInput is not an object");
        },
        known(undefined),
      ),
    ];
  }
  const grokName = TOOLS.names[call.name];
  switch (call.name) {
    case "bash": {
      const timeout = num(input.timeout);
      const shown = defined({
        command: str(input.command),
        timeout: timeout === undefined ? undefined : timeout * 1000,
      });
      return [
        view(
          TOOLS.names.bash as string,
          shown,
          undefined,
          (updated) =>
            wholesale(
              updated,
              {},
              {
                command: setString("command", "command"),
                timeout: setNumber("timeout", "timeout", 1000),
                description: () => undefined,
                is_background: only("is_background", [false]),
                block_until_ms: only("block_until_ms", []),
              },
            ),
          known(undefined),
        ),
      ];
    }
    case "read": {
      const shown = defined({
        target_file: str(input.path),
        offset: num(input.offset),
        limit: num(input.limit),
      });
      return [
        view(
          TOOLS.names.read as string,
          shown,
          undefined,
          (updated) =>
            wholesale(
              updated,
              {},
              {
                target_file: setString("path", "target_file"),
                offset: setNumber("offset", "offset"),
                limit: setNumber("limit", "limit"),
                pages: only("pages", []),
                format: only("format", []),
              },
            ),
          known(input.path),
        ),
      ];
    }
    case "write": {
      const shown = defined({ file_path: str(input.path), content: str(input.content) });
      return [
        view(
          TOOLS.names.write as string,
          shown,
          undefined,
          (updated) =>
            wholesale(
              updated,
              {},
              {
                file_path: setString("path", "file_path"),
                content: setString("content", "content"),
              },
            ),
          known(input.path),
        ),
      ];
    }
    case "edit": {
      const edits = Array.isArray(input.edits) ? input.edits : [];
      return edits.map((raw, index) => {
        const edit = asRecord(raw) ?? {};
        const shown = defined({
          file_path: str(input.path),
          old_string: str(edit.oldText),
          new_string: str(edit.newText),
          replace_all: false,
        });
        return view(
          TOOLS.names.edit as string,
          shown,
          index,
          (updated, current) => {
            const result = wholesale(
              updated,
              {},
              {
                file_path: setString("path", "file_path"),
                old_string: setString("oldText", "old_string"),
                new_string: setString("newText", "new_string"),
                replace_all: only("replace_all", [false]),
              },
            );
            if (!result.ok) return result;
            const { path, oldText, newText } = result.input;
            if (
              typeof path !== "string" ||
              typeof oldText !== "string" ||
              typeof newText !== "string"
            )
              return fail("updatedInput needs file_path, old_string and new_string");
            const list = Array.isArray(current.edits) ? [...current.edits] : [];
            const entry = asRecord(list[index]);
            if (!entry) return fail(`edit ${index} is no longer present`);
            if (path !== current.path && list.length > 1)
              return fail("file_path cannot change for one edit of several");
            list[index] = { ...entry, oldText, newText };
            return ok({ ...current, path, edits: list });
          },
          known(input.path),
        );
      });
    }
    case "grep": {
      const literal = input.literal === true;
      const pattern = str(input.pattern);
      const shown = defined({
        pattern:
          pattern !== undefined && literal
            ? pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
            : pattern,
        path: str(input.path),
        glob: str(input.glob),
        "-i": input.ignoreCase === true ? true : undefined,
        "-C": num(input.context),
        head_limit: num(input.limit),
      });
      const flag = (value: unknown, next: Record<string, unknown>) => {
        if (value !== null && typeof value !== "boolean") return "-i must be a boolean";
        if (value === true) next.ignoreCase = true;
        return undefined;
      };
      return [
        view(
          TOOLS.names.grep as string,
          shown,
          undefined,
          (updated) =>
            wholesale(
              updated,
              {},
              {
                pattern: setString("pattern", "pattern"),
                path: setString("path", "path"),
                glob: setString("glob", "glob"),
                "-i": flag,
                "-C": setNumber("context", "-C"),
                head_limit: setNumber("limit", "head_limit"),
                output_mode: only("output_mode", ["content"]),
                "-n": only("-n", [true]),
                "-A": only("-A", []),
                "-B": only("-B", []),
                type: only("type", []),
                multiline: only("multiline", [false]),
              },
            ),
          known(input.path ?? "."),
        ),
      ];
    }
    case "find":
    case "ls": {
      const shown = defined({ target_directory: str(input.path) });
      const hidden = call.name === "find" ? ["pattern", "limit"] : ["limit"];
      return [
        view(
          TOOLS.names[call.name] as string,
          shown,
          undefined,
          (updated, current) =>
            wholesale(updated, keep(current, hidden), {
              target_directory: setString("path", "target_directory"),
            }),
          known(input.path ?? "."),
        ),
      ];
    }
    default:
      return [
        view(
          grokName ?? call.name,
          { ...input },
          undefined,
          (updated) => {
            const record = asRecord(updated);
            return record ? ok({ ...record }) : fail("updatedInput is not an object");
          },
          known(undefined),
        ),
      ];
  }
}

const encoder = new TextEncoder();

function bytes(text: string): number[] {
  return [...encoder.encode(text)];
}

function details(result: PiToolResult): Record<string, unknown> | undefined {
  return asRecord(result.details);
}

function truncatedOutput(result: PiToolResult): boolean {
  return asRecord(details(result)?.truncation)?.truncated === true;
}

const EXIT_STATUS = /(?:\n\n)?Command exited with code (\d+)\s*$/;
const TIMEOUT_STATUS = /(?:\n\n)?Command timed out after [^\n]*$/;

function bashResult(shown: ToolView, result: PiToolResult, cwd: string): Record<string, unknown> {
  const exit = EXIT_STATUS.exec(result.text);
  const timedOut = !exit && result.isError && TIMEOUT_STATUS.test(result.text);
  const output = result.text.replace(EXIT_STATUS, "").replace(TIMEOUT_STATUS, "");
  return {
    type: "Bash",
    output: bytes(output),
    output_for_prompt: result.text,
    exit_code: exit ? Number(exit[1]) : result.isError && !timedOut ? 1 : 0,
    command: shown.input.command ?? "",
    truncated: truncatedOutput(result),
    signal: null,
    timed_out: timedOut,
    description: null,
    current_dir: cwd,
    output_file: "",
    total_bytes: encoder.encode(output).length,
  };
}

function errorVariant(
  text: string,
  variants: ReadonlyArray<readonly [RegExp, string]>,
  otherwise: string,
): string {
  return variants.find(([pattern]) => pattern.test(text))?.[1] ?? otherwise;
}

const NOT_FOUND = /ENOENT|not found|no such file/i;
const IS_DIRECTORY = /EISDIR|is a directory/i;
const NOT_DIRECTORY = /ENOTDIR|not a directory/i;
const PERMISSION = /EACCES|EPERM|permission denied/i;

function readResult(shown: ToolView, result: PiToolResult, path: string | undefined) {
  if (result.isError) {
    const variant = errorVariant(
      result.text,
      [
        [NOT_FOUND, "FileNotFound"],
        [IS_DIRECTORY, "IsADirectory"],
        [PERMISSION, "PermissionDenied"],
      ],
      "FileReadError",
    );
    return { type: "ReadFile", [variant]: result.text };
  }
  const truncation = asRecord(details(result)?.truncation);
  const lineCount = result.text ? result.text.split("\n").length : 0;
  return {
    type: "ReadFile",
    FileContent: defined({
      content: result.text,
      absolute_path: path ?? "",
      offset: num(shown.input.offset) ?? 1,
      limit: num(shown.input.limit),
      raw_output: result.text,
      total_lines: num(truncation?.totalLines) ?? lineCount,
    }),
  };
}

function editResult(shown: ToolView, result: PiToolResult, path: string | undefined) {
  if (result.isError) {
    const variant = errorVariant(
      result.text,
      [
        [/Could not find/i, "NoMatchesFound"],
        [/occurrences/i, "MultipleMatchesFound"],
        [NOT_FOUND, "FileNotFound"],
      ],
      "InvalidInput",
    );
    return { type: "SearchReplace", [variant]: { message: result.text, file_path: path ?? "" } };
  }
  const write = shown.name === TOOLS.names.write;
  return {
    type: "SearchReplace",
    EditsApplied: {
      old_string: write ? "" : (shown.input.old_string ?? ""),
      new_string: write ? (shown.input.content ?? "") : (shown.input.new_string ?? ""),
      tool_output_for_prompt: result.text,
      absolute_path: path ?? "",
      edits: { details: [] },
    },
  };
}

function grepResult(result: PiToolResult) {
  const none = result.text.trim() === "No matches found";
  const files = new Map<string, Array<{ line_number: number; content: string }>>();
  let count = 0;
  if (!none) {
    for (const line of result.text.split("\n")) {
      const match = /^(.+?):(\d+): (.*)$/.exec(line);
      if (!match) continue;
      const [, file, lineNumber, content] = match as unknown as [string, string, string, string];
      count++;
      files.set(file, [...(files.get(file) ?? []), { line_number: Number(lineNumber), content }]);
    }
  }
  return {
    type: "GrepSearch",
    stdout: bytes(none ? "" : result.text),
    stderr: [],
    exit_code: none ? 1 : result.isError ? 2 : 0,
    match_count: count,
    file_matches: [...files].map(([path, matches]) => ({ path, matches })),
  };
}

function listResult(result: PiToolResult, path: string | undefined) {
  if (result.isError) {
    const variant = errorVariant(
      result.text,
      [
        [NOT_FOUND, "NotFound"],
        [NOT_DIRECTORY, "NotADirectory"],
        [PERMISSION, "PermissionDenied"],
      ],
      "Error",
    );
    return { type: "ListDir", [variant]: result.text };
  }
  return { type: "ListDir", Content: { content: result.text, absolute_root_path: path ?? "" } };
}

/** Grok's internally tagged tool output for a Pi result, before the size rule. */
function taggedResult(shown: ToolView, call: PiToolCall, result: PiToolResult): unknown {
  const known = facts.get(shown);
  const path = known?.absolutePath;
  if (call.mcp) return result.text;
  switch (call.name) {
    case "bash":
      return bashResult(shown, result, known?.cwd ?? "");
    case "read":
      return readResult(shown, result, path);
    case "write":
    case "edit":
      return editResult(shown, result, path);
    case "grep":
      return grepResult(result);
    case "find":
    case "ls":
      return listResult(result, path);
    default:
      return result.text;
  }
}

/** `toolResult` and whether it was replaced by the model-facing text for its size. */
export function toolResult(
  shown: ToolView,
  call: PiToolCall,
  result: PiToolResult,
): { value: unknown; truncated: boolean } {
  const value = taggedResult(shown, call, result);
  const size = encoder.encode(JSON.stringify(value) ?? "").length;
  return size > PAYLOAD.toolResultCapBytes
    ? { value: result.text, truncated: true }
    : { value, truncated: false };
}

function decoded(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((item) => typeof item === "number"))
    return new TextDecoder().decode(Uint8Array.from(value as number[]));
  return undefined;
}

/**
 * The model-facing text of a replacement output: a string verbatim; on a built-in tool, a tagged Grok
 * tool output rendered as its text; on an MCP tool any other value serialized. Undefined when Grok
 * would refuse the value.
 */
export function replacementText(call: PiToolCall, value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (call.mcp) return JSON.stringify(value);
  const record = asRecord(value);
  const tag = record ? str(record.type) : undefined;
  const path = tag ? OUTPUT.renderedText[tag] : undefined;
  if (!record || !path) return undefined;
  let current: unknown = record;
  for (const key of path) current = asRecord(current)?.[key];
  return decoded(current);
}
