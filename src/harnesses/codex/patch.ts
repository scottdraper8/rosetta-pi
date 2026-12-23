import type { ParseResult } from "../types.js";

/** One file operation of an apply_patch patch. */
export type Hunk =
  | { kind: "add"; path: string; contents: string }
  | { kind: "delete"; path: string }
  | { kind: "update"; path: string; movePath: string | undefined; chunks: Chunk[] };

export interface Chunk {
  context: string | undefined;
  oldLines: string[];
  newLines: string[];
  /** Index pairs (old, new) of lines written as context, not changed lines. */
  contextPairs: Array<[number, number]>;
  endOfFile: boolean;
}

const BEGIN = "*** Begin Patch";
const END = "*** End Patch";
const ADD = "*** Add File: ";
const DELETE = "*** Delete File: ";
const UPDATE = "*** Update File: ";
const MOVE = "*** Move to: ";
const EOF_MARKER = "*** End of File";
const CONTEXT = "@@ ";
const EMPTY_CONTEXT = "@@";
const ENVIRONMENT = "*** Environment ID:";
const HEREDOCS = ["<<EOF", "<<'EOF'", '<<"EOF"'];

class PatchError extends Error {}

function boundariesOk(lines: readonly string[]): string | undefined {
  const first = lines[0]?.trim();
  const last = lines.at(-1)?.trim();
  if (first === BEGIN && last === END) return undefined;
  if (first !== BEGIN) return "The first line of the patch must be '*** Begin Patch'";
  return "The last line of the patch must be '*** End Patch'";
}

/** The patch lines inside the markers, accepting a `<<'EOF'` heredoc wrapper as Codex does. */
function patchLines(text: string): string[] {
  const lines = text
    .trim()
    .split("\n")
    .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  const problem = boundariesOk(lines);
  if (!problem) return lines;
  const first = lines[0] ?? "";
  const last = lines.at(-1) ?? "";
  if (HEREDOCS.includes(first) && last.endsWith("EOF") && lines.length >= 4) {
    const inner = lines.slice(1, -1);
    const innerProblem = boundariesOk(inner);
    if (!innerProblem) return inner;
    throw new PatchError(innerProblem);
  }
  throw new PatchError(problem);
}

type Mode = "start" | "patch" | "add" | "delete" | "update" | "ended";

/** Codex's apply_patch parser (lenient mode). */
export function parsePatch(text: string): ParseResult<Hunk[]> {
  try {
    return { ok: true, value: parseLines(patchLines(text)) };
  } catch (error) {
    if (error instanceof PatchError) return { ok: false, error: error.message };
    throw error;
  }
}

function parseLines(lines: readonly string[]): Hunk[] {
  const hunks: Hunk[] = [];
  let mode: Mode = "start";
  let environment = false;
  const last = () => hunks.at(-1);
  const lastUpdate = () => {
    const hunk = last();
    return hunk?.kind === "update" ? hunk : undefined;
  };
  const emptyChunk = (chunk: Chunk | undefined) =>
    chunk !== undefined && chunk.oldLines.length === 0 && chunk.newLines.length === 0;
  const ensureUpdateNotEmpty = (line: string) => {
    const update = lastUpdate();
    if (!update) return;
    if (update.chunks.length === 0 && mode === "update")
      throw new PatchError(`Update file hunk for path '${update.path}' is empty`);
    if (emptyChunk(update.chunks.at(-1)))
      throw new PatchError(
        line === END
          ? "Update hunk does not contain any lines"
          : `Unexpected line found in update hunk: '${line}'`,
      );
  };
  const header = (trimmed: string): boolean => {
    if (mode === "patch" && trimmed.startsWith(ENVIRONMENT)) {
      if (environment)
        throw new PatchError("apply_patch environment_id cannot be specified more than once");
      if (!trimmed.slice(ENVIRONMENT.length).trim())
        throw new PatchError("apply_patch environment_id cannot be empty");
      environment = true;
      return true;
    }
    if (trimmed === END) {
      ensureUpdateNotEmpty(trimmed);
      mode = "ended";
      return true;
    }
    for (const [marker, next] of [
      [ADD, "add"],
      [DELETE, "delete"],
      [UPDATE, "update"],
    ] as const) {
      if (!trimmed.startsWith(marker)) continue;
      ensureUpdateNotEmpty(trimmed);
      const path = trimmed.slice(marker.length);
      if (next === "add") hunks.push({ kind: "add", path, contents: "" });
      else if (next === "delete") hunks.push({ kind: "delete", path });
      else hunks.push({ kind: "update", path, movePath: undefined, chunks: [] });
      mode = next;
      return true;
    }
    return false;
  };
  const invalidHeader = (trimmed: string) =>
    new PatchError(
      `'${trimmed}' is not a valid hunk header. Valid hunk headers: '*** Add File: {path}', '*** Delete File: {path}', '*** Update File: {path}'`,
    );
  const updateLine = (line: string) => {
    const content = line.trimEnd();
    if (header(content)) return;
    const update = lastUpdate() as Extract<Hunk, { kind: "update" }>;
    const chunks = update.chunks;
    const current = chunks.at(-1);
    const isContext = content === EMPTY_CONTEXT || content.startsWith(CONTEXT);
    if (current?.endOfFile) {
      if (!content) return;
      if (!isContext)
        throw new PatchError(
          `Expected update hunk to start with a @@ context marker, got: '${line}'`,
        );
    }
    if (chunks.length === 0 && update.movePath === undefined && content.startsWith(MOVE)) {
      update.movePath = content.slice(MOVE.length);
      return;
    }
    if (isContext && emptyChunk(current))
      throw new PatchError(`Unexpected line found in update hunk: '${line}'`);
    const fresh = (): Chunk => ({
      context: undefined,
      oldLines: [],
      newLines: [],
      contextPairs: [],
      endOfFile: false,
    });
    if (content === EMPTY_CONTEXT) {
      chunks.push(fresh());
      return;
    }
    if (content.startsWith(CONTEXT)) {
      chunks.push({ ...fresh(), context: content.slice(CONTEXT.length) });
      return;
    }
    if (content === EOF_MARKER) {
      if (emptyChunk(current)) throw new PatchError("Update hunk does not contain any lines");
      if (current) current.endOfFile = true;
      return;
    }
    const target = () => {
      if (chunks.length === 0) chunks.push(fresh());
      return chunks.at(-1) as Chunk;
    };
    if (line === "" || line.startsWith(" ")) {
      const chunk = target();
      const text = line.slice(1);
      chunk.contextPairs.push([chunk.oldLines.length, chunk.newLines.length]);
      chunk.oldLines.push(text);
      chunk.newLines.push(text);
      return;
    }
    if (line.startsWith("+")) {
      target().newLines.push(line.slice(1));
      return;
    }
    if (line.startsWith("-")) {
      target().oldLines.push(line.slice(1));
      return;
    }
    if (current && !emptyChunk(current))
      throw new PatchError(
        `Expected update hunk to start with a @@ context marker, got: '${line}'`,
      );
    throw new PatchError(`Unexpected line found in update hunk: '${line}'`);
  };
  const process = (line: string) => {
    const trimmed = line.trim();
    switch (mode) {
      case "start":
        if (trimmed !== BEGIN)
          throw new PatchError("The first line of the patch must be '*** Begin Patch'");
        mode = "patch";
        return;
      case "patch":
      case "delete":
        if (!header(trimmed)) throw invalidHeader(trimmed);
        return;
      case "add": {
        if (header(trimmed)) return;
        const hunk = last();
        if (line.startsWith("+") && hunk?.kind === "add") {
          hunk.contents += `${line.slice(1)}\n`;
          return;
        }
        throw invalidHeader(trimmed);
      }
      case "update":
        updateLine(line);
        return;
      case "ended":
        if (trimmed) throw new PatchError("The last line of the patch must be '*** End Patch'");
        return;
    }
  };
  lines.forEach((line, index) => {
    if (index === lines.length - 1 && line.trim() === END) {
      ensureUpdateNotEmpty(END);
      mode = "ended";
    } else process(line);
  });
  if ((mode as Mode) !== "ended")
    throw new PatchError("The last line of the patch must be '*** End Patch'");
  return hunks;
}

function normalise(line: string): string {
  return line
    .trim()
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u2018-\u201B]/g, "'")
    .replace(/[\u201C-\u201F]/g, '"')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");
}

/** Codex's seek_sequence: exact, then ignoring trailing, then surrounding whitespace, then punctuation look-alikes. */
function seekSequence(
  lines: readonly string[],
  pattern: readonly string[],
  start: number,
  eof: boolean,
): number | undefined {
  if (pattern.length === 0) return start;
  if (pattern.length > lines.length) return undefined;
  const from = eof ? Math.max(lines.length - pattern.length, start) : start;
  const passes: Array<(line: string) => string> = [
    (line) => line,
    (line) => line.trimEnd(),
    (line) => line.trim(),
    normalise,
  ];
  for (const pass of passes)
    for (let i = from; i <= lines.length - pattern.length; i++)
      if (pattern.every((line, j) => pass(lines[i + j] as string) === pass(line))) return i;
  return undefined;
}

/** `[start, oldLength, newLines]` in original line indices, sorted by start. */
export type Replacement = [number, number, string[]];

/** Codex's compute_replacements: where each chunk applies in `lines`, or why it does not. */
export function computeReplacements(
  lines: readonly string[],
  path: string,
  chunks: readonly Chunk[],
): ParseResult<Replacement[]> {
  const replacements: Replacement[] = [];
  let index = 0;
  for (const chunk of chunks) {
    if (chunk.context !== undefined) {
      const found = seekSequence(lines, [chunk.context], index, false);
      if (found === undefined)
        return { ok: false, error: `Failed to find context '${chunk.context}' in ${path}` };
      index = found + 1;
    }
    if (chunk.oldLines.length === 0) {
      replacements.push([lines.length, 0, [...chunk.newLines]]);
      continue;
    }
    let pattern = chunk.oldLines;
    let replacement = chunk.newLines;
    let found = seekSequence(lines, pattern, index, chunk.endOfFile);
    if (found === undefined && pattern.at(-1) === "") {
      pattern = pattern.slice(0, -1);
      if (replacement.at(-1) === "") replacement = replacement.slice(0, -1);
      found = seekSequence(lines, pattern, index, chunk.endOfFile);
    }
    if (found === undefined)
      return {
        ok: false,
        error: `Failed to find expected lines in ${path}:\n${chunk.oldLines.join("\n")}`,
      };
    let oldStart = 0;
    let newStart = 0;
    for (const [oldContext, newContext] of chunk.contextPairs) {
      if (oldContext >= pattern.length || newContext >= replacement.length) break;
      if (oldStart !== oldContext || newStart !== newContext)
        replacements.push([
          found + oldStart,
          oldContext - oldStart,
          replacement.slice(newStart, newContext),
        ]);
      oldStart = oldContext + 1;
      newStart = newContext + 1;
    }
    if (oldStart !== pattern.length || newStart !== replacement.length)
      replacements.push([found + oldStart, pattern.length - oldStart, replacement.slice(newStart)]);
    index = found + pattern.length;
  }
  replacements.sort((a, b) => a[0] - b[0]);
  return { ok: true, value: replacements };
}

/** A file split as Codex's SourceFile does (LF, CRLF and CR end lines), with Pi's LF view of it. */
export interface SourceLines {
  texts: string[];
  /** Whether each line had a line ending. */
  ended: boolean[];
}

export function sourceLines(contents: string): SourceLines {
  const texts: string[] = [];
  const ended: boolean[] = [];
  const pattern = /\r\n|\r|\n/g;
  let start = 0;
  for (let match = pattern.exec(contents); match; match = pattern.exec(contents)) {
    texts.push(contents.slice(start, match.index));
    ended.push(true);
    start = match.index + match[0].length;
  }
  if (start < contents.length) {
    texts.push(contents.slice(start));
    ended.push(false);
  }
  return { texts, ended };
}

/** Pi's fuzzy comparison form, under which an edit's oldText must occur exactly once. */
function fuzzyForm(text: string): string {
  return text
    .normalize("NFKC")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/[\u2018-\u201B]/g, "'")
    .replace(/[\u201C-\u201F]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");
}

function occurrences(content: string, text: string): number {
  return fuzzyForm(content).split(fuzzyForm(text)).length - 1;
}

export interface TextEdit {
  oldText: string;
  newText: string;
}

/**
 * Pi edits over the LF form of `source` that produce what Codex's replacements produce: each
 * changed run of lines becomes one edit, widened by whole lines until Pi would find it only there.
 */
export function editsFor(
  source: SourceLines,
  replacements: readonly Replacement[],
): ParseResult<TextEdit[]> {
  const count = source.texts.length;
  const kept = new Array<boolean>(count).fill(true);
  const inserted: string[][] = Array.from({ length: count + 1 }, () => []);
  for (const [start, length, lines] of replacements) {
    for (let i = start; i < start + length; i++) kept[i] = false;
    inserted[start]?.push(...lines);
  }
  const required = new Array<boolean>(count).fill(false);
  for (let i = 0; i < count; i++)
    if (!kept[i] || (inserted[i]?.length ?? 0) > 0) required[i] = true;
  if ((inserted[count]?.length ?? 0) > 0) {
    if (count === 0) return { ok: false, error: "Pi's edit tool cannot add text to an empty file" };
    required[count - 1] = true;
  }
  if (count > 0 && !source.ended[count - 1] && required.some(Boolean)) required[count - 1] = true;
  const full = (i: number) => `${source.texts[i]}${source.ended[i] ? "\n" : ""}`;
  const content = source.texts.map((_, i) => full(i)).join("");
  const offset = (line: number) =>
    source.texts.slice(0, line).reduce((sum, _, i) => sum + full(i).length, 0);
  const oldText = ([start, end]: [number, number]) =>
    Array.from({ length: end - start }, (_, k) => full(start + k)).join("");
  const newText = ([start, end]: [number, number]) => {
    let text = "";
    for (let i = start; i < end; i++) {
      text += (inserted[i] ?? []).map((line) => `${line}\n`).join("");
      if (kept[i]) text += `${source.texts[i]}\n`;
    }
    if (end === count) text += (inserted[count] ?? []).map((line) => `${line}\n`).join("");
    return text;
  };
  let spans: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) {
    if (!required[i]) continue;
    const previous = spans.at(-1);
    if (previous && previous[1] === i) previous[1] = i + 1;
    else spans.push([i, i + 1]);
  }
  for (;;) {
    let widened = false;
    spans = spans.map(([start, end], index) => {
      const text = oldText([start, end]);
      if (occurrences(content, text) <= 1 && content.indexOf(text) === offset(start))
        return [start, end];
      widened = true;
      return start > 0 && (index % 2 === 0 || end >= count) ? [start - 1, end] : [start, end + 1];
    });
    const merged: Array<[number, number]> = [];
    for (const span of spans) {
      const previous = merged.at(-1);
      if (previous && span[0] <= previous[1]) previous[1] = Math.max(previous[1], span[1]);
      else merged.push([...span]);
    }
    spans = merged;
    if (!widened) break;
  }
  const edits = spans
    .map((span) => ({ oldText: oldText(span), newText: newText(span) }))
    .filter((edit) => edit.oldText !== edit.newText);
  if (edits.length === 0) return { ok: false, error: "the patch makes no change to the file" };
  return { ok: true, value: edits };
}

function plusLines(text: string): string {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => `+${line}\n`).join("");
}

function minusLines(text: string): string {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => `-${line}\n`).join("");
}

/** The apply_patch text a model would write to create (or overwrite) `path` with `content`. */
export function addFilePatch(path: string, content: string): string {
  return `${BEGIN}\n${ADD}${path}\n${plusLines(content)}${END}\n`;
}

/** The apply_patch text for replacing each `(old, new)` pair of whole-line runs in `path`. */
export function updateFilePatch(path: string, runs: readonly TextEdit[]): string {
  const chunks = runs
    .map((run) => `${EMPTY_CONTEXT}\n${minusLines(run.oldText)}${plusLines(run.newText)}`)
    .join("");
  return `${BEGIN}\n${UPDATE}${path}\n${chunks}${END}\n`;
}
