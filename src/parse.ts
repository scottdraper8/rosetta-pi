import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import type { Frontmatter, FrontmatterOptions, ParseResult, Parsers } from "./harnesses/types.js";
import { asRecord, errorMessage } from "./shared.js";

const FENCE = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

function toml(text: string): ParseResult<Record<string, unknown>> {
  try {
    return { ok: true, value: parseToml(text) as Record<string, unknown> };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

function yaml(text: string, options: FrontmatterOptions = {}): ParseResult<unknown> {
  try {
    const schema = options.scalars === "text" ? "failsafe" : "core";
    return { ok: true, value: parseYaml(text, { schema }) as unknown };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

function frontmatter(text: string, options: FrontmatterOptions = {}): Frontmatter {
  const source = text.replace(/^\uFEFF/, "");
  const match = FENCE.exec(source);
  if (!match) return { data: undefined, body: source };
  const body = source.slice(match[0].length);
  const parsed = yaml(match[1] ?? "", options);
  if (!parsed.ok) return { data: parsed, body };
  if (parsed.value === null || parsed.value === undefined)
    return { data: { ok: true, value: {} }, body };
  const record = asRecord(parsed.value);
  return {
    data: record
      ? { ok: true, value: record }
      : { ok: false, error: "frontmatter is not a mapping" },
    body,
  };
}

export const parsers: Parsers = { toml, yaml: (text) => yaml(text), frontmatter };
