import { readFileSync } from "node:fs";
import { asRecord, errorMessage } from "../../shared.js";
import { shellQuote } from "../common/values.js";
import type { MapBack, PiToolCall, PiToolResult, ToolView, ToolViewContext } from "../types.js";
import {
  addFilePatch,
  computeReplacements,
  editsFor,
  parsePatch,
  sourceLines,
  type TextEdit,
  updateFilePatch,
} from "./patch.js";
import { TOOLS } from "./profile.js";

type Input = Readonly<Record<string, unknown>>;

const ok = (input: Record<string, unknown>): MapBack => ({ ok: true, input });
const fail = (reason: string): MapBack => ({ ok: false, reason });
const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const num = (value: unknown) => (typeof value === "number" ? value : undefined);

function view(
  name: string,
  input: Record<string, unknown>,
  matchNames: readonly string[],
  mapBack: ToolView["mapBack"],
): ToolView {
  return { name, input, matchNames, part: undefined, mapBack };
}

function commandOf(updated: unknown): string | MapBack {
  const command = asRecord(updated)?.command;
  return typeof command === "string"
    ? command
    : fail("updatedInput must be an object with a string command");
}

function wholeObject(updated: unknown): MapBack {
  const record = asRecord(updated);
  return record ? ok({ ...record }) : fail("updatedInput is not an object");
}

function shellEquivalent(call: PiToolCall): string {
  const input = call.input;
  const path = str(input.path);
  const quoted = path === undefined ? undefined : shellQuote(path);
  switch (call.name) {
    case "read": {
      const offset = num(input.offset);
      const limit = num(input.limit);
      if (offset === undefined && limit === undefined) return `cat ${quoted ?? ""}`.trim();
      const first = offset ?? 1;
      const last = limit === undefined ? "$" : String(first + limit - 1);
      return `sed -n ${shellQuote(`${first},${last}p`)} ${quoted ?? ""}`.trim();
    }
    case "grep": {
      const args = ["rg", "-n"];
      if (input.ignoreCase === true) args.push("-i");
      if (input.literal === true) args.push("-F");
      const context = num(input.context);
      if (context !== undefined) args.push("-C", String(context));
      const glob = str(input.glob);
      if (glob !== undefined) args.push("--glob", shellQuote(glob));
      args.push("--", shellQuote(str(input.pattern) ?? ""));
      if (quoted) args.push(quoted);
      const limit = num(input.limit);
      return limit === undefined ? args.join(" ") : `${args.join(" ")} | head -n ${limit}`;
    }
    case "find": {
      const args = ["rg", "--files", "--glob", shellQuote(str(input.pattern) ?? "*")];
      if (quoted) args.push(quoted);
      const limit = num(input.limit);
      return limit === undefined ? args.join(" ") : `${args.join(" ")} | head -n ${limit}`;
    }
    default: {
      const args = ["ls", "-A"];
      if (quoted) args.push(quoted);
      const limit = num(input.limit);
      return limit === undefined ? args.join(" ") : `${args.join(" ")} | head -n ${limit}`;
    }
  }
}

function readSource(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return undefined;
  }
}

function piEdits(input: Input): TextEdit[] {
  const edits = Array.isArray(input.edits) ? input.edits : [];
  const listed = edits.flatMap((raw) => {
    const edit = asRecord(raw);
    const oldText = str(edit?.oldText);
    const newText = str(edit?.newText);
    return oldText !== undefined && newText !== undefined ? [{ oldText, newText }] : [];
  });
  const oldText = str(input.oldText);
  const newText = str(input.newText);
  return oldText !== undefined && newText !== undefined
    ? [...listed, { oldText, newText }]
    : listed;
}

function lineRuns(content: string | undefined, edits: readonly TextEdit[]): TextEdit[] {
  if (content === undefined) return [...edits];
  const text = content.replace(/\r\n?/g, "\n");
  const placed = edits.map((edit) => {
    const at = text.indexOf(edit.oldText.replace(/\r\n?/g, "\n"));
    if (at < 0 || !edit.oldText) return { at: Number.MAX_SAFE_INTEGER, run: edit };
    const start = text.lastIndexOf("\n", at - 1) + 1;
    const stop = text.indexOf(
      "\n",
      at + edit.oldText.length - (edit.oldText.endsWith("\n") ? 1 : 0),
    );
    const end = stop < 0 ? text.length : stop + 1;
    const oldLines = text.slice(start, end);
    const newLines =
      text.slice(start, at) + edit.newText + text.slice(at + edit.oldText.length, end);
    return { at, run: { oldText: oldLines, newText: newLines } };
  });
  return placed.sort((a, b) => a.at - b.at).map((entry) => entry.run);
}

function patchBack(updated: unknown, tool: "edit" | "write", ctx: ToolViewContext): MapBack {
  const command = commandOf(updated);
  if (typeof command !== "string") return command;
  const parsed = parsePatch(command);
  if (!parsed.ok) return fail(`the rewritten patch does not parse: ${parsed.error}`);
  const hunks = parsed.value;
  if (hunks.length !== 1)
    return fail("the rewritten patch touches several files, which one Pi call cannot express");
  const [hunk] = hunks;
  if (!hunk) return fail("the rewritten patch is empty");
  switch (hunk.kind) {
    case "delete":
      return fail("the rewritten patch deletes a file, which Pi's edit and write tools cannot do");
    case "add":
      return tool === "write"
        ? ok({ path: hunk.path, content: hunk.contents })
        : fail("the rewritten patch adds a file, which a Pi edit call cannot become");
    case "update": {
      if (hunk.movePath !== undefined)
        return fail("the rewritten patch moves a file, which Pi's edit and write tools cannot do");
      if (tool !== "edit")
        return fail("the rewritten patch updates a file, which a Pi write call cannot become");
      let contents: string;
      try {
        contents = readFileSync(ctx.resolvePath(hunk.path), "utf8").replace(/^\uFEFF/, "");
      } catch (error) {
        return fail(
          `cannot read ${hunk.path} to apply the rewritten patch: ${errorMessage(error)}`,
        );
      }
      const source = sourceLines(contents);
      const replacements = computeReplacements(source.texts, hunk.path, hunk.chunks);
      if (!replacements.ok) return fail(replacements.error);
      const edits = editsFor(source, replacements.value);
      if (!edits.ok) return fail(edits.error);
      return ok({ path: hunk.path, edits: edits.value });
    }
  }
}

export function codexToolViews(call: PiToolCall, ctx: ToolViewContext): ToolView[] {
  const input = call.input;
  if (call.mcp) {
    const name = `${TOOLS.mcpPrefix}${call.mcp.server}${TOOLS.mcpSeparator}${call.mcp.tool}`;
    return [view(name, { ...input }, [name], wholeObject)];
  }
  switch (call.name) {
    case "bash":
      return [
        view(
          TOOLS.bash,
          { command: str(input.command) ?? "" },
          [TOOLS.bash],
          (updated, current) => {
            const command = commandOf(updated);
            return typeof command === "string" ? ok({ ...current, command }) : command;
          },
        ),
      ];
    case "read":
    case "grep":
    case "find":
    case "ls":
      return [
        view(TOOLS.bash, { command: shellEquivalent(call) }, [TOOLS.bash], () =>
          fail(`a Pi ${call.name} call cannot be rewritten as a shell command`),
        ),
      ];
    case "write":
    case "edit": {
      const path = str(input.path) ?? "";
      const command =
        call.name === "write"
          ? addFilePatch(path, str(input.content) ?? "")
          : updateFilePatch(
              path,
              lineRuns(path ? readSource(ctx.resolvePath(path)) : undefined, piEdits(input)),
            );
      const tool = call.name;
      return [
        view(
          TOOLS.applyPatch,
          { command },
          [TOOLS.applyPatch, ...TOOLS.applyPatchAliases],
          (updated) => patchBack(updated, tool, ctx),
        ),
      ];
    }
    default:
      return [view(call.name, { ...input }, [call.name], wholeObject)];
  }
}

/** Codex's apply_patch result: its exec output format around the changed-file summary. */
function patchResponse(call: PiToolCall, result: PiToolResult): string {
  const path = str(call.input.path) ?? "";
  const added = call.pathExisted === false;
  const seconds = Math.round((result.durationMs ?? 0) / 100) / 10;
  return [
    `${TOOLS.patchExit}0`,
    `${TOOLS.patchWallTime}${seconds} seconds`,
    TOOLS.patchOutput,
    `${TOOLS.patchSummary}\n${added ? "A" : "M"} ${path}\n`,
  ].join("\n");
}

export function toolResponse(
  call: PiToolCall,
  result: PiToolResult,
  view: ToolView | undefined,
): unknown {
  if (view?.name === TOOLS.applyPatch) return patchResponse(call, result);
  if (!call.mcp) return result.text;
  const content = asRecord(result.details)?.content;
  return {
    content: Array.isArray(content) ? content : [{ type: "text", text: result.text }],
    isError: result.isError,
  };
}
