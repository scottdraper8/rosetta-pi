import type { Parsers } from "../types.js";

export interface ReadFrontmatter {
  data: Record<string, unknown> | undefined;
  error: string | undefined;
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
