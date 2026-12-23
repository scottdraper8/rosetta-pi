import type { Parsers } from "../types.js";

export interface ReadFrontmatter {
  /** Undefined when the text has no frontmatter or it did not parse. */
  data: Record<string, unknown> | undefined;
  /** The parse error, when the frontmatter did not parse. */
  error: string | undefined;
  /** Text after the closing fence, or the whole text when there is no fence. */
  body: string;
}

export function readFrontmatter(parse: Parsers, text: string): ReadFrontmatter {
  const found = parse.frontmatter(text);
  if (!found.data) return { data: undefined, error: undefined, body: found.body };
  return found.data.ok
    ? { data: found.data.value, error: undefined, body: found.body }
    : { data: undefined, error: found.data.error, body: found.body };
}

export type FieldValue<T> =
  | { kind: "absent" }
  | { kind: "ok"; value: T }
  | { kind: "wrong-type"; actual: string };

function typeName(value: unknown): string {
  return Array.isArray(value) ? "list" : value === null ? "null" : typeof value;
}

/** A string field; `null` counts as absent, as YAML writes an empty value. */
export function fmString(
  data: Record<string, unknown> | undefined,
  key: string,
): FieldValue<string> {
  const value = data?.[key];
  if (value === undefined || value === null) return { kind: "absent" };
  return typeof value === "string"
    ? { kind: "ok", value }
    : { kind: "wrong-type", actual: typeName(value) };
}

/**
 * A list of strings, given as a YAML list or as one string split by `split` (items trimmed, empty
 * items dropped). With `split` undefined a string is not accepted.
 */
export function fmStringList(
  data: Record<string, unknown> | undefined,
  key: string,
  split: RegExp | undefined,
): FieldValue<string[]> {
  const value = data?.[key];
  if (value === undefined || value === null) return { kind: "absent" };
  if (typeof value === "string" && split)
    return {
      kind: "ok",
      value: value
        .split(split)
        .map((item) => item.trim())
        .filter(Boolean),
    };
  if (Array.isArray(value) && value.every((item) => typeof item === "string"))
    return { kind: "ok", value: value.map((item) => item.trim()).filter(Boolean) };
  return { kind: "wrong-type", actual: typeName(value) };
}
