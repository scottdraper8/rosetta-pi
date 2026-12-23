import { asRecord } from "../../shared.js";
import { changedKeys } from "../common/values.js";
import type { MapBack, PiToolCall, ToolView, ToolViewContext } from "../types.js";
import { TOOLS } from "./profile.js";

type Input = Readonly<Record<string, unknown>>;

/** Per changed native key: applies it to the Pi input, or says why it cannot be applied. */
type KeyMap = Readonly<
  Record<
    string,
    (value: unknown, next: Record<string, unknown>, updated: Input) => string | undefined
  >
>;

const ok = (input: Record<string, unknown>): MapBack => ({ ok: true, input });
const fail = (reason: string): MapBack => ({ ok: false, reason });

function setString(piKey: string, label: string) {
  return (value: unknown, next: Record<string, unknown>) => {
    if (typeof value !== "string") return `${label} must be a string`;
    next[piKey] = value;
    return undefined;
  };
}

const ignore = () => undefined;

function view(
  name: string,
  input: Record<string, unknown>,
  part: number | undefined,
  keys: KeyMap | "whole",
): ToolView {
  return {
    name,
    input,
    matchNames: [name],
    part,
    mapBack: (updated, current) => {
      const record = asRecord(updated);
      if (!record) return fail("the overwritten arguments are not an object");
      if (keys === "whole") return ok({ ...record });
      const next: Record<string, unknown> = { ...current };
      for (const key of changedKeys(input, record)) {
        const apply = keys[key];
        if (!apply) return fail(`${key} has no Pi equivalent`);
        const problem = apply(record[key], next, record);
        if (problem) return fail(problem);
      }
      return ok(next);
    },
  };
}

function defined(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

const num = (value: unknown) => (typeof value === "number" ? value : undefined);
const str = (value: unknown) => (typeof value === "string" ? value : undefined);

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined;
}

/** StartLine/EndLine (1-indexed, inclusive) as Pi's offset/limit. */
function lineRange(
  _value: unknown,
  next: Record<string, unknown>,
  updated: Input,
): string | undefined {
  const { start, end } = TOOLS.read;
  const rawStart = updated[start];
  const rawEnd = updated[end];
  const from = rawStart === undefined || rawStart === null ? undefined : positiveInteger(rawStart);
  const to = rawEnd === undefined || rawEnd === null ? undefined : positiveInteger(rawEnd);
  if (from === undefined && rawStart !== undefined && rawStart !== null)
    return `${start} must be a positive integer`;
  if (to === undefined && rawEnd !== undefined && rawEnd !== null)
    return `${end} must be a positive integer`;
  if (from !== undefined) next.offset = from;
  else delete next.offset;
  if (to !== undefined) {
    const first = from ?? 1;
    if (to < first) return `${end} is before ${start}`;
    if (from === undefined) next.offset = 1;
    next.limit = to - first + 1;
  } else delete next.limit;
  return undefined;
}

/**
 * The Antigravity tool call a Pi tool call is shown as: `toolCall.name` is the model-facing name and
 * `args` the model's argument object. One `edit_file` view per Pi edit.
 */
export function antigravityToolViews(call: PiToolCall, ctx: ToolViewContext): ToolView[] {
  const input = call.input;
  const path = (raw: unknown) => (typeof raw === "string" ? ctx.resolvePath(raw) : undefined);
  if (call.mcp) {
    const name = `${TOOLS.mcpPrefix}${call.mcp.server}${TOOLS.mcpSeparator}${call.mcp.tool}`;
    return [view(name, { ...input }, undefined, "whole")];
  }
  switch (call.name) {
    case "bash": {
      const { name, command, waitMs } = TOOLS.shell;
      const keys: Record<string, KeyMap[string]> = { [command]: setString("command", command) };
      for (const key of TOOLS.shellIgnored) keys[key] = ignore;
      return [view(name, defined({ [command]: str(input.command), [waitMs]: 0 }), undefined, keys)];
    }
    case "read": {
      const { name, path: pathKey, start, end } = TOOLS.read;
      const offset = num(input.offset);
      const limit = num(input.limit);
      const first = offset ?? (limit !== undefined ? 1 : undefined);
      const shown = defined({
        [pathKey]: path(input.path),
        [start]: first,
        [end]: first !== undefined && limit !== undefined ? first + limit - 1 : undefined,
      });
      return [
        view(name, shown, undefined, {
          [pathKey]: setString("path", pathKey),
          [start]: lineRange,
          [end]: lineRange,
        }),
      ];
    }
    case "write": {
      const { name, path: pathKey, content, overwrite } = TOOLS.write;
      const shown = defined({
        [pathKey]: path(input.path),
        [content]: str(input.content),
        [overwrite]: true,
      });
      return [
        view(name, shown, undefined, {
          [pathKey]: setString("path", pathKey),
          [content]: setString("content", content),
          [overwrite]: (value) =>
            value === true ? undefined : `${overwrite} other than true has no Pi equivalent`,
        }),
      ];
    }
    case "edit": {
      const { name, path: pathKey, target, replacement } = TOOLS.edit;
      const edits = Array.isArray(input.edits) ? input.edits : [];
      const file = path(input.path);
      return edits.map((raw, index) => {
        const edit = asRecord(raw) ?? {};
        const shown = defined({
          [pathKey]: file,
          [target]: str(edit.oldText),
          [replacement]: str(edit.newText),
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
        return view(name, shown, index, {
          [pathKey]:
            edits.length === 1
              ? setString("path", pathKey)
              : () => `${pathKey} cannot change for one edit of several`,
          [target]: patch("oldText", target),
          [replacement]: patch("newText", replacement),
        });
      });
    }
    default:
      return [view(call.name, { ...input }, undefined, "whole")];
  }
}
