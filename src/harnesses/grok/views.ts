import { createHash } from "node:crypto";
import { relative } from "node:path";
import { asRecord } from "../../shared.js";
import type { MapBack, PiToolCall, PiToolResult, ToolView, ToolViewContext } from "../types.js";
import { OUTPUT, PAYLOAD, TOOL_INPUTS, TOOLS } from "./profile.js";

type Input = Readonly<Record<string, unknown>>;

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

interface ViewFacts {
  absolutePath: string | undefined;
  cwd: string;
}

const facts = new WeakMap<ToolView, ViewFacts>();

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
  file = false,
): ToolView {
  const shown: ToolView = {
    name,
    input,
    matchNames: [name, ...(TOOLS.aliases[name] ?? [])],
    part,
    ...(file && known.absolutePath !== undefined ? { resolvedPath: known.absolutePath } : {}),
    mapBack,
  };
  facts.set(shown, known);
  return shown;
}

function keep(current: Input, names: readonly string[]): Record<string, unknown> {
  return defined(Object.fromEntries(names.map((name) => [name, current[name]])));
}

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
      const k = TOOL_INPUTS.run_terminal_command;
      const timeout = num(input.timeout);
      const shown = defined({
        [k.command]: str(input.command),
        [k.description]: str(input.description) ?? "",
        [k.timeout]: timeout === undefined ? undefined : timeout * 1000,
      });
      return [
        view(
          TOOLS.names.bash as string,
          shown,
          undefined,
          (updated) => {
            const record = asRecord(updated);
            const missing =
              record &&
              TOOL_INPUTS.required.run_terminal_command.find(
                (key) => record[key] === undefined || record[key] === null,
              );
            if (missing) return fail(OUTPUT.schemaRefusal(`missing field \`${missing}\``));
            return wholesale(
              updated,
              {},
              {
                [k.command]: setString("command", k.command),
                [k.timeout]: setNumber("timeout", k.timeout, 1000),
                [k.description]: setString("description", k.description),
                [k.isBackground]: only(k.isBackground, [false]),
                [k.blockUntilMs]: only(k.blockUntilMs, []),
              },
            );
          },
          known(undefined),
        ),
      ];
    }
    case "read": {
      const k = TOOL_INPUTS.read_file;
      const shown = defined({
        [k.path]: str(input.path),
        [k.offset]: num(input.offset),
        [k.limit]: num(input.limit),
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
                [k.path]: setString("path", k.path),
                [k.offset]: setNumber("offset", k.offset),
                [k.limit]: setNumber("limit", k.limit),
                [k.pages]: only(k.pages, []),
                [k.format]: only(k.format, []),
              },
            ),
          known(input.path),
          true,
        ),
      ];
    }
    case "write": {
      const k = TOOL_INPUTS.write;
      const shown = defined({ [k.path]: str(input.path), [k.content]: str(input.content) });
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
                [k.path]: setString("path", k.path),
                [k.content]: setString("content", k.content),
              },
            ),
          known(input.path),
          true,
        ),
      ];
    }
    case "edit": {
      const k = TOOL_INPUTS.search_replace;
      const edits = Array.isArray(input.edits) ? input.edits : [];
      return edits.map((raw, index) => {
        const edit = asRecord(raw) ?? {};
        const shown = defined({
          [k.path]: str(input.path),
          [k.oldString]: str(edit.oldText),
          [k.newString]: str(edit.newText),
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
                [k.path]: setString("path", k.path),
                [k.oldString]: setString("oldText", k.oldString),
                [k.newString]: setString("newText", k.newString),
                [k.replaceAll]: only(k.replaceAll, [false]),
              },
            );
            if (!result.ok) return result;
            const { path, oldText, newText } = result.input;
            if (
              typeof path !== "string" ||
              typeof oldText !== "string" ||
              typeof newText !== "string"
            )
              return fail(`updatedInput needs ${k.path}, ${k.oldString} and ${k.newString}`);
            const list = Array.isArray(current.edits) ? [...current.edits] : [];
            const entry = asRecord(list[index]);
            if (!entry) return fail(`edit ${index} is no longer present`);
            if (path !== current.path && list.length > 1)
              return fail(`${k.path} cannot change for one edit of several`);
            list[index] = { ...entry, oldText, newText };
            return ok({ ...current, path, edits: list });
          },
          known(input.path),
          true,
        );
      });
    }
    case "grep": {
      const k = TOOL_INPUTS.grep;
      const literal = input.literal === true;
      const pattern = str(input.pattern);
      const shown = defined({
        [k.pattern]:
          pattern !== undefined && literal
            ? pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
            : pattern,
        [k.path]: str(input.path),
        [k.glob]: str(input.glob),
        [k.ignoreCase]: input.ignoreCase === true ? true : undefined,
        [k.context]: num(input.context),
        [k.headLimit]: num(input.limit),
      });
      const flag = (value: unknown, next: Record<string, unknown>) => {
        if (value !== null && typeof value !== "boolean")
          return `${k.ignoreCase} must be a boolean`;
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
                [k.pattern]: setString("pattern", k.pattern),
                [k.path]: setString("path", k.path),
                [k.glob]: setString("glob", k.glob),
                [k.ignoreCase]: flag,
                [k.context]: setNumber("context", k.context),
                [k.headLimit]: setNumber("limit", k.headLimit),
                [k.outputMode]: only(k.outputMode, ["content"]),
                [k.lineNumbers]: only(k.lineNumbers, [true]),
                [k.after]: only(k.after, []),
                [k.before]: only(k.before, []),
                [k.type]: only(k.type, []),
                [k.multiline]: only(k.multiline, [false]),
              },
            ),
          known(input.path ?? "."),
          true,
        ),
      ];
    }
    case "find":
    case "ls": {
      const k = TOOL_INPUTS.list_dir;
      const find = call.name === "find";
      const shown = defined({
        [k.pattern]: find ? str(input.pattern) : TOOL_INPUTS.listAll,
        [k.path]: str(input.path),
      });
      return [
        view(
          TOOLS.names[call.name] as string,
          shown,
          undefined,
          (updated, current) =>
            wholesale(updated, keep(current, find ? ["pattern", "limit"] : ["limit"]), {
              [k.path]: setString("path", k.path),
              [k.pattern]: find
                ? setString("pattern", k.pattern)
                : only(k.pattern, [TOOL_INPUTS.listAll]),
            }),
          known(input.path ?? "."),
          true,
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
  const exitCode = exit ? Number(exit[1]) : result.isError && !timedOut ? 1 : 0;
  const k = TOOL_INPUTS.run_terminal_command;
  return {
    type: "Bash",
    output: bytes(output),
    output_for_prompt: JSON.stringify({ output, exitCode }),
    exit_code: exitCode,
    command: shown.input[k.command] ?? "",
    truncated: truncatedOutput(result),
    signal: null,
    timed_out: timedOut,
    description: shown.input[k.description] ?? "",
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
const PERMISSION = /EACCES|EPERM|permission denied/i;
const READ_NOTICE = /\n\n\[(?:Showing lines \d+-\d+ of \d+[^\]]*|\d+ more lines in file[^\]]*)\]$/;

function lines(text: string): string[] {
  const parts = text.split("\n");
  if (parts.at(-1) === "") parts.pop();
  return parts;
}

function numbered(text: string, first: number): string {
  const shown = lines(text).map((line, index) => {
    const number = first + index;
    return index === 0 || number % OUTPUT.readMarkEvery === 0
      ? `${number}${OUTPUT.readMark}${line}`
      : line;
  });
  return shown.map((line) => `${line}\n`).join("");
}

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
  const raw = result.text.replace(READ_NOTICE, "");
  const offset = num(shown.input[TOOL_INPUTS.read_file.offset]);
  const truncation = asRecord(details(result)?.truncation);
  const content = numbered(raw, offset ?? 1);
  return {
    type: "ReadFile",
    FileContent: {
      content,
      content_concise: content,
      absolute_path: path ?? "",
      offset: offset ?? null,
      raw_output: raw,
      total_lines: num(truncation?.totalLines) ?? lines(raw).length,
    },
  };
}

interface EditSpot {
  oldLine: number;
  newLine: number;
  before: string;
  after: string;
  prefix: string;
}

function spot(original: string, oldText: string, shift: number): EditSpot | undefined {
  const at = original.indexOf(oldText);
  if (at < 0 || oldText === "") return undefined;
  const all = lines(original);
  const startLine = original.slice(0, at).split("\n").length - 1;
  const endLine = startLine + oldText.split("\n").length - 1;
  const lineStart = original.lastIndexOf("\n", at - 1) + 1;
  const span = OUTPUT.editContextLines;
  const around = (from: number, to: number) =>
    all
      .slice(Math.max(0, from), Math.max(0, to))
      .map((line) => `${line}\n`)
      .join("");
  return {
    oldLine: startLine + 1,
    newLine: startLine + 1 + shift,
    before: around(startLine - span, startLine),
    after: around(endLine + 1, endLine + 1 + span),
    prefix: original.slice(lineStart, at),
  };
}

function editResult(
  shown: ToolView,
  call: PiToolCall,
  result: PiToolResult,
  path: string | undefined,
) {
  const shownPath = path ?? "";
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
    return { type: "SearchReplace", [variant]: { message: result.text, file_path: shownPath } };
  }
  const original = call.originalContent ?? "";
  const entry = (oldString: string, newString: string, at: EditSpot | undefined) => ({
    old_string: oldString,
    old_line: at?.oldLine ?? 1,
    new_string: newString,
    new_line: at?.newLine ?? 1,
    context_before: at?.before ?? "",
    context_after: at?.after ?? "",
    line_prefix: at?.prefix ?? "",
  });
  if (shown.name === TOOLS.names.write) {
    const content = str(shown.input[TOOL_INPUTS.write.content]) ?? "";
    const created = call.pathExisted === false;
    const message = created ? OUTPUT.writeCreated(shownPath) : OUTPUT.writeReplaced(shownPath);
    return {
      type: "SearchReplace",
      EditsApplied: {
        old_string: original,
        new_string: content,
        tool_output_for_prompt: message,
        tool_output_for_prompt_concise: message,
        absolute_path: shownPath,
        edits: { details: [entry(original, content, undefined)] },
      },
    };
  }
  const k = TOOL_INPUTS.search_replace;
  const oldString = str(shown.input[k.oldString]) ?? "";
  const newString = str(shown.input[k.newString]) ?? "";
  const earlier = (Array.isArray(call.input.edits) ? call.input.edits : [])
    .slice(0, shown.part ?? 0)
    .map((raw) => asRecord(raw) ?? {});
  const at = original.indexOf(oldString);
  const shift = earlier.reduce((sum, edit) => {
    const from = str(edit.oldText) ?? "";
    const to = str(edit.newText) ?? "";
    const where = original.indexOf(from);
    return where >= 0 && where < at ? sum + to.split("\n").length - from.split("\n").length : sum;
  }, 0);
  return {
    type: "SearchReplace",
    EditsApplied: {
      old_string: oldString,
      new_string: newString,
      tool_output_for_prompt: OUTPUT.editApplied(shownPath),
      tool_output_for_prompt_concise: OUTPUT.editAppliedConcise(shownPath),
      absolute_path: shownPath,
      edits: { details: [entry(oldString, newString, spot(original, oldString, shift))] },
    },
  };
}

const NOTICE = /\n\n\[[^\n]*\]$/;

function grepResult(shown: ToolView, result: PiToolResult, path: string, root: string) {
  if (result.isError) return result.text;
  const none = result.text.trim() === "No matches found";
  const files = new Map<string, Array<{ lineNumber: number; content: string }>>();
  const output = none ? [] : lines(result.text.replace(NOTICE, ""));
  let matched = 0;
  const below = relative(root, path).split("\\").join("/");
  for (const line of output) {
    const match = /^(.+?):(\d+): (.*)$/.exec(line);
    if (!match) continue;
    const [, file, lineNumber, content] = match as unknown as [string, string, string, string];
    const name = below === "" ? `./${file}` : `${below}/${file}`;
    matched++;
    files.set(name, [...(files.get(name) ?? []), { lineNumber: Number(lineNumber), content }]);
  }
  return {
    success: {
      pattern: shown.input[TOOL_INPUTS.grep.pattern] ?? "",
      path,
      outputMode: OUTPUT.grepOutputMode,
      workspaceResults: {
        [root]: {
          content: {
            matches: [...files].map(([file, matches]) => ({ file, matches })),
            totalLines: output.length,
            totalMatchedLines: matched,
          },
        },
      },
    },
  };
}

const EMPTY_LIST = /^(?:\(empty directory\)|No files found matching pattern)$/;

function listResult(shown: ToolView, result: PiToolResult, path: string) {
  if (result.isError) return result.text;
  const text = result.text.replace(NOTICE, "").trim();
  const files = EMPTY_LIST.test(text) ? [] : lines(text);
  return {
    success: {
      pattern: shown.input[TOOL_INPUTS.list_dir.pattern] ?? TOOL_INPUTS.listAll,
      path,
      files,
      totalFiles: files.length,
    },
  };
}

function taggedResult(
  shown: ToolView,
  call: PiToolCall,
  result: PiToolResult,
  root: string,
): unknown {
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
      return editResult(shown, call, result, path);
    case "grep":
      return grepResult(shown, result, path ?? known?.cwd ?? root, root);
    case "find":
    case "ls":
      return listResult(shown, result, path ?? known?.cwd ?? root);
    default:
      return result.text;
  }
}

export function toolResult(
  shown: ToolView,
  call: PiToolCall,
  result: PiToolResult,
  root: string,
): { value: unknown; truncated: boolean } {
  const value = taggedResult(shown, call, result, root);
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

export function replacementText(call: PiToolCall, value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (call.mcp) return JSON.stringify(value);
  const record = asRecord(value);
  const tag = record ? str(record.type) : undefined;
  const path = tag ? OUTPUT.renderedText[tag] : undefined;
  if (!record || !path) return undefined;
  let current: unknown = record;
  for (const key of path) current = asRecord(current)?.[key];
  const text = decoded(current);
  if (text === undefined || tag !== OUTPUT.bashTag) return text;
  try {
    return str(asRecord(JSON.parse(text))?.output) ?? text;
  } catch {
    return text;
  }
}

const size = (value: unknown) => encoder.encode(JSON.stringify(value) ?? "").length;

function prefixBytes(text: string, max: number): string {
  let used = 0;
  let end = 0;
  for (const char of text) {
    const width = encoder.encode(char).length;
    if (used + width > max) break;
    used += width;
    end += char.length;
  }
  return text.slice(0, end);
}

function cutString(text: string, length: number): string {
  if (encoder.encode(text).length <= length) return text;
  const digest = createHash("sha256").update(text).digest("hex");
  return `${prefixBytes(text, length)}${PAYLOAD.cutTag(digest)}${PAYLOAD.truncatedMark}`;
}

function cutAll(value: unknown, length: number, top: boolean): unknown {
  if (typeof value === "string") return cutString(value, length);
  if (Array.isArray(value)) return value.map((item) => cutAll(item, length, false));
  const record = asRecord(value);
  if (!record) return value;
  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => [
      key,
      top && key === PAYLOAD.uncutKey ? item : cutAll(item, length, false),
    ]),
  );
}

function longest(value: unknown, top: boolean): number {
  if (typeof value === "string") return encoder.encode(value).length;
  if (Array.isArray(value)) return Math.max(0, ...value.map((item) => longest(item, false)));
  const record = asRecord(value);
  if (!record) return 0;
  return Math.max(
    0,
    ...Object.entries(record).map(([key, item]) =>
      top && key === PAYLOAD.uncutKey ? 0 : longest(item, false),
    ),
  );
}

export function cutInput(
  call: PiToolCall,
  input: Input,
): { value: Record<string, unknown>; truncated: boolean } {
  const whole = { value: { ...input }, truncated: false };
  if (call.mcp || size(input) <= PAYLOAD.toolInputCapBytes) return whole;
  const max = longest(input, true);
  if (max <= PAYLOAD.minCutBytes) return whole;
  let low = PAYLOAD.minCutBytes;
  let high = max - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (size(cutAll(input, mid, true)) <= PAYLOAD.toolInputCapBytes) low = mid;
    else high = mid - 1;
  }
  return { value: cutAll(input, low, true) as Record<string, unknown>, truncated: true };
}

type Restored = { ok: true; value: unknown } | { ok: false };

function restore(updated: unknown, sent: unknown, original: unknown): Restored {
  if (typeof updated === "string") {
    if (updated === sent) return { ok: true, value: original };
    return updated.includes(PAYLOAD.truncatedMark) ? { ok: false } : { ok: true, value: updated };
  }
  if (Array.isArray(updated)) {
    const sentList = Array.isArray(sent) ? sent : [];
    const originalList = Array.isArray(original) ? original : [];
    const items: unknown[] = [];
    for (const [index, item] of updated.entries()) {
      const restored = restore(item, sentList[index], originalList[index]);
      if (!restored.ok) return restored;
      items.push(restored.value);
    }
    return { ok: true, value: items };
  }
  const record = asRecord(updated);
  if (!record) return { ok: true, value: updated };
  const sentRecord = asRecord(sent);
  const originalRecord = asRecord(original);
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (key.includes(PAYLOAD.truncatedMark) && !(sentRecord && Object.hasOwn(sentRecord, key)))
      return { ok: false };
    const restored = restore(item, sentRecord?.[key], originalRecord?.[key]);
    if (!restored.ok) return restored;
    out[key] = restored.value;
  }
  return { ok: true, value: out };
}

export function uncutRewrite(
  call: PiToolCall,
  input: Input,
  updated: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const sent = cutInput(call, input);
  if (!sent.truncated) return updated;
  const restored = restore(updated, sent.value, input);
  return restored.ok ? (restored.value as Record<string, unknown>) : undefined;
}
