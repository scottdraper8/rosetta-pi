import { statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { piUnifiedPatch } from "../../pi.js";
import { asRecord } from "../../shared.js";
import { changedKeys, shellQuote } from "../common/values.js";
import type { MapBack, PiToolCall, PiToolResult, ToolView, ToolViewContext } from "../types.js";
import { TOOLS } from "./profile.js";

type Input = Readonly<Record<string, unknown>>;

type KeyMap = Readonly<
  Record<string, (value: unknown, next: Record<string, unknown>) => string | undefined>
>;

const ok = (input: Record<string, unknown>): MapBack => ({ ok: true, input });
const fail = (reason: string): MapBack => ({ ok: false, reason });

function mapChanged(view: Input, updated: unknown, current: Input, keys: KeyMap): MapBack {
  const record = asRecord(updated);
  if (!record) return fail("updatedInput is not an object");
  const next: Record<string, unknown> = { ...current };
  for (const key of changedKeys(view, record)) {
    const apply = keys[key];
    if (!apply) return fail(`updatedInput.${key} has no Pi equivalent`);
    const problem = apply(record[key], next);
    if (problem) return fail(problem);
  }
  return ok(next);
}

function setString(piKey: string, label: string, optional = false) {
  return (value: unknown, next: Record<string, unknown>) => {
    if (value === undefined && optional) {
      delete next[piKey];
      return undefined;
    }
    if (typeof value !== "string") return `${label} must be a string`;
    next[piKey] = value;
    return undefined;
  };
}

function setNumber(piKey: string, label: string, scale = 1) {
  return (value: unknown, next: Record<string, unknown>) => {
    if (value === undefined || value === null) {
      delete next[piKey];
      return undefined;
    }
    if (typeof value !== "number" || !Number.isFinite(value)) return `${label} must be a number`;
    next[piKey] = value / scale;
    return undefined;
  };
}

function onlyFalse(label: string) {
  return (value: unknown) =>
    value === undefined || value === false ? undefined : `${label} has no Pi equivalent`;
}

const ignore = () => undefined;

const SHELL_KEYS: KeyMap = {
  command: setString("command", "command"),
  timeout: setNumber("timeout", "timeout", 1000),
  description: ignore,
  run_in_background: onlyFalse("run_in_background"),
  dangerouslyDisableSandbox: onlyFalse("dangerouslyDisableSandbox"),
};

function view(
  name: string,
  input: Record<string, unknown>,
  matchNames: readonly string[],
  part: number | undefined,
  keys: KeyMap | "whole",
): ToolView {
  return {
    name,
    input,
    matchNames,
    part,
    mapBack: (updated, current) => {
      if (keys === "whole") {
        const record = asRecord(updated);
        return record ? ok({ ...record }) : fail("updatedInput is not an object");
      }
      return mapChanged(input, updated, current, keys);
    },
  };
}

function defined(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

const num = (value: unknown) => (typeof value === "number" ? value : undefined);
const str = (value: unknown) => (typeof value === "string" ? value : undefined);

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function shellNames(ctx: ToolViewContext): readonly string[] {
  return ctx.platform === "win32" ? TOOLS.win32ShellNames : [TOOLS.bash];
}

export function claudeToolViews(call: PiToolCall, ctx: ToolViewContext): ToolView[] {
  const input = call.input;
  const path = (raw: unknown) => (typeof raw === "string" ? ctx.resolvePath(raw) : undefined);
  if (call.mcp) {
    const name = `${TOOLS.mcpPrefix}${call.mcp.server}${TOOLS.mcpSeparator}${call.mcp.tool}`;
    return [view(name, { ...input }, [name], undefined, "whole")];
  }
  switch (call.name) {
    case "bash": {
      const timeout = num(input.timeout);
      const shown = defined({
        command: str(input.command),
        timeout: timeout === undefined ? undefined : timeout * 1000,
      });
      return [view(TOOLS.bash, shown, shellNames(ctx), undefined, SHELL_KEYS)];
    }
    case "powershell": {
      const timeout = num(input.timeout);
      const shown = defined({
        command: str(input.command),
        timeout: timeout === undefined ? undefined : timeout * 1000,
      });
      return [view(TOOLS.powershell, shown, [TOOLS.powershell], undefined, SHELL_KEYS)];
    }
    case "read": {
      const shown = defined({
        file_path: path(input.path),
        offset: num(input.offset),
        limit: num(input.limit),
      });
      return [
        view(TOOLS.read, shown, [TOOLS.read], undefined, {
          file_path: setString("path", "file_path"),
          offset: setNumber("offset", "offset"),
          limit: setNumber("limit", "limit"),
          pages: onlyFalse("pages"),
          allow_large: onlyFalse("allow_large"),
        }),
      ];
    }
    case "write": {
      const file = path(input.path);
      const shown = defined({ file_path: file, content: str(input.content) });
      return [
        view(TOOLS.write, shown, [TOOLS.write], undefined, {
          file_path: setString("path", "file_path"),
          content: setString("content", "content"),
        }),
      ];
    }
    case "edit": {
      const edits = Array.isArray(input.edits) ? input.edits : [];
      const file = path(input.path);
      return edits.map((raw, index) => {
        const edit = asRecord(raw) ?? {};
        const shown = defined({
          file_path: file,
          old_string: str(edit.oldText),
          new_string: str(edit.newText),
          replace_all: false,
        });
        const patch =
          (field: "oldText" | "newText", label: string) =>
          (value: unknown, next: Record<string, unknown>) => {
            if (typeof value !== "string") return `${label} must be a string`;
            const list = Array.isArray(next.edits) ? [...next.edits] : [];
            const entry = asRecord(list[index]);
            if (!entry) return `edit ${index} is no longer present`;
            list[index] = { ...entry, [field]: value };
            next.edits = list;
            return undefined;
          };
        return view(TOOLS.edit, shown, [TOOLS.edit], index, {
          file_path:
            edits.length === 1
              ? setString("path", "file_path")
              : () => "file_path cannot change for one edit of several",
          old_string: patch("oldText", "old_string"),
          new_string: patch("newText", "new_string"),
          replace_all: onlyFalse("replace_all"),
        });
      });
    }
    case "grep": {
      const literal = input.literal === true;
      const pattern = str(input.pattern);
      const shown = defined({
        pattern: pattern !== undefined && literal ? escapeRegex(pattern) : pattern,
        path: path(input.path),
        glob: str(input.glob),
        output_mode: "content",
        "-n": true,
        "-i": input.ignoreCase === true ? true : undefined,
        context: num(input.context),
        head_limit: num(input.limit),
      });
      const flag = (value: unknown, next: Record<string, unknown>) => {
        if (value !== undefined && typeof value !== "boolean") return "-i must be a boolean";
        if (value) next.ignoreCase = true;
        else delete next.ignoreCase;
        return undefined;
      };
      const context = setNumber("context", "context");
      return [
        view(TOOLS.grep, shown, [TOOLS.grep], undefined, {
          pattern: (value, next) => {
            if (typeof value !== "string") return "pattern must be a string";
            next.pattern = value;
            delete next.literal;
            return undefined;
          },
          path: setString("path", "path", true),
          glob: setString("glob", "glob", true),
          "-i": flag,
          "-n": (value) => (value === true ? undefined : "-n must stay true"),
          context,
          "-C": context,
          head_limit: setNumber("limit", "head_limit"),
          output_mode: (value) =>
            value === "content" || value === undefined
              ? undefined
              : `output_mode ${JSON.stringify(value)} has no Pi equivalent`,
        }),
      ];
    }
    case "find": {
      const shown = defined({ pattern: str(input.pattern), path: path(input.path) });
      return [
        view(TOOLS.find, shown, [TOOLS.find], undefined, {
          pattern: setString("pattern", "pattern"),
          path: setString("path", "path", true),
        }),
      ];
    }
    case "ls": {
      const target = str(input.path);
      const shown = { command: target ? `ls ${shellQuote(target)}` : "ls" };
      return [
        view(TOOLS.ls, shown, shellNames(ctx), undefined, {
          command: () => "a Pi ls call cannot be rewritten as a shell command",
        }),
      ];
    }
    default:
      return [view(call.name, { ...input }, [call.name], undefined, "whole")];
  }
}

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line.length > 0);
}

function truncated(details: unknown): boolean {
  const record = asRecord(details);
  const truncation = asRecord(record?.truncation);
  return truncation?.truncated === true || record?.resultLimitReached !== undefined;
}

interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

function hunks(patch: string): Hunk[] {
  const out: Hunk[] = [];
  let current: Hunk | undefined;
  for (const line of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      const oldLines = header[2] === undefined ? 1 : Number(header[2]);
      const newLines = header[4] === undefined ? 1 : Number(header[4]);
      current = {
        oldStart: Number(header[1]) + (oldLines === 0 ? 1 : 0),
        oldLines,
        newStart: Number(header[3]) + (newLines === 0 ? 1 : 0),
        newLines,
        lines: [],
      };
      out.push(current);
    } else if (current && /^[ +\-\\]/.test(line)) current.lines.push(line);
  }
  return out;
}

function writePatch(file: unknown, before: string | null, after: unknown): Hunk[] {
  if (typeof after !== "string" || before === after) return [];
  try {
    return hunks(
      piUnifiedPatch(typeof file === "string" ? file : "", before ?? "", after, TOOLS.patchContext),
    );
  } catch {
    return [];
  }
}

function editPatch(shown: ToolView, call: PiToolCall, result: PiToolResult): Hunk[] {
  const before = call.originalContent;
  const { file_path: file, old_string: from, new_string: to } = shown.input;
  if (typeof before !== "string" || typeof from !== "string" || typeof to !== "string")
    return hunks(str(asRecord(result.details)?.patch) ?? "");
  const at = before.indexOf(from);
  if (at < 0) return hunks(str(asRecord(result.details)?.patch) ?? "");
  return writePatch(file, before, before.slice(0, at) + to + before.slice(at + from.length));
}

function grepContent(text: string, searchPath: unknown, cwd: string): string {
  if (text === TOOLS.piNoMatches) return "";
  const body = text.replace(/\n\n\[[^\n]*\]$/, "");
  const base = typeof searchPath === "string" ? searchPath : cwd;
  if (!isDirectory(base)) return body;
  return body
    .split("\n")
    .map((line) => {
      const found = /^(.*?)([:-])(\d+)\2 (.*)$/.exec(line);
      if (!found) return line;
      const [, file, mark, number, rest] = found as unknown as [
        string,
        string,
        string,
        string,
        string,
      ];
      return `${relative(cwd, resolve(base, file))}${mark}${number}${mark}${rest}`;
    })
    .join("\n");
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function quietCommand(command: unknown): boolean {
  if (typeof command !== "string") return false;
  const parts = command
    .split(TOOLS.quietSeparators)
    .map((part) => part.trim())
    .filter(Boolean);
  return (
    parts.length > 0 &&
    parts.every((part) =>
      (TOOLS.quietCommands as readonly string[]).includes(part.split(/\s/)[0] ?? ""),
    )
  );
}

export function toolResponse(
  shown: ToolView,
  call: PiToolCall,
  result: PiToolResult,
  cwd: string,
): unknown {
  const input = shown.input;
  if (call.mcp) return [{ type: "text", text: result.text }];
  switch (shown.name) {
    case TOOLS.bash:
    case TOOLS.powershell: {
      const stdout = result.text === TOOLS.piEmptyOutput ? "" : result.text.replace(/\n+$/, "");
      return {
        stdout,
        stderr: "",
        interrupted: false,
        isImage: false,
        noOutputExpected: quietCommand(input.command),
      };
    }
    case TOOLS.read: {
      const content = result.text;
      const numLines = content ? content.split("\n").length : 0;
      const totalLines = num(asRecord(asRecord(result.details)?.truncation)?.totalLines);
      return {
        type: "text",
        file: {
          filePath: input.file_path,
          content,
          numLines,
          startLine: num(input.offset) ?? 1,
          totalLines: totalLines ?? numLines,
        },
      };
    }
    case TOOLS.write: {
      const original = call.pathExisted ? (call.originalContent ?? null) : null;
      return {
        type: call.pathExisted ? "update" : "create",
        filePath: input.file_path,
        content: input.content,
        structuredPatch:
          call.pathExisted && original !== null
            ? writePatch(input.file_path, original, input.content)
            : [],
        originalFile: original,
        userModified: false,
      };
    }
    case TOOLS.edit:
      return {
        filePath: input.file_path,
        oldString: input.old_string,
        newString: input.new_string,
        originalFile: call.originalContent ?? null,
        structuredPatch: editPatch(shown, call, result),
        userModified: false,
        replaceAll: false,
      };
    case TOOLS.grep: {
      const content = grepContent(result.text, input.path, cwd);
      const found = lines(content).length;
      return {
        mode: "content",
        numFiles: 0,
        filenames: [],
        content,
        numLines: found,
        totalLines: found,
      };
    }
    case TOOLS.find: {
      const filenames = lines(result.text);
      const cut = truncated(result.details);
      return {
        filenames,
        durationMs: result.durationMs ?? 0,
        numFiles: filenames.length,
        truncated: cut,
        totalMatches: filenames.length,
        countIsComplete: !cut,
      };
    }
    default:
      return result.text;
  }
}

export function failureText(shown: ToolView | undefined, result: PiToolResult): string {
  if (shown?.name !== TOOLS.bash && shown?.name !== TOOLS.powershell) return result.text;
  const exit = /^(?:([\s\S]*)\n\n)?Command exited with code (\d+)$/.exec(result.text);
  if (!exit) return result.text;
  const output = exit[1]?.trimEnd();
  return output ? `Exit code ${exit[2]}\n${output}` : `Exit code ${exit[2]}`;
}

function blockText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return undefined;
  const texts = value.flatMap((block) => {
    const record = asRecord(block);
    return record?.type === "text" && typeof record.text === "string" ? [record.text] : [];
  });
  return texts.length ? texts.join("\n") : undefined;
}

export function replacementText(shown: ToolView, value: unknown): string {
  const text = blockText(value);
  if (text !== undefined) return text;
  const record = asRecord(value);
  if (record) {
    if (shown.name === TOOLS.bash || shown.name === TOOLS.powershell) {
      const stdout = str(record.stdout) ?? "";
      const stderr = str(record.stderr) ?? "";
      if (record.stdout !== undefined || record.stderr !== undefined)
        return stderr ? (stdout ? `${stdout}\n${stderr}` : stderr) : stdout;
    }
    const file = asRecord(record.file);
    if (typeof file?.content === "string") return file.content;
    const content = blockText(record.content);
    if (content !== undefined) return content;
    if (typeof record.text === "string") return record.text;
  }
  return JSON.stringify(value);
}
