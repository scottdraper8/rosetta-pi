import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Ajv, type ValidateFunction } from "ajv";
import { repoRoot } from "./source.ts";

const SCHEMA_DIR = join(repoRoot, "tests", "fixtures", "upstream", "codex", "schemas");

const FILE_STEM: Record<string, string> = {
  SessionStart: "session-start",
  UserPromptSubmit: "user-prompt-submit",
  PreToolUse: "pre-tool-use",
  PostToolUse: "post-tool-use",
  Stop: "stop",
  PreCompact: "pre-compact",
  PostCompact: "post-compact",
  SessionEnd: "session-end",
  Interrupt: "interrupt",
  PreModelRequest: "model-request",
  PostModelRequest: "model-request",
};

const ajv = new Ajv({ strict: false, allErrors: true });
const cache = new Map<string, ValidateFunction>();

/** A validator for Codex's generated command-hook schema (draft-07) of one event. */
export function codexSchema(event: string, direction: "input" | "output"): ValidateFunction {
  const stem = FILE_STEM[event];
  if (!stem) throw new Error(`no Codex schema for ${event}`);
  const file = join(SCHEMA_DIR, `${stem}.command.${direction}.schema.json`);
  let validate = cache.get(file);
  if (!validate) {
    validate = ajv.compile(JSON.parse(readFileSync(file, "utf8")) as object);
    cache.set(file, validate);
  }
  return validate;
}

export const schemaErrors = (validate: ValidateFunction): string =>
  ajv.errorsText(validate.errors, { separator: "; " });
