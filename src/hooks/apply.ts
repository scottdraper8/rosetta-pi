import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { Value } from "typebox/value";
import { asRecord } from "../shared.js";

function isEdit(value: unknown): boolean {
  const record = asRecord(value);
  return typeof record?.oldText === "string" && typeof record.newText === "string";
}

/**
 * Brings a rewritten `edit` input to the shape Pi's own argument preparation produces
 * (`edits: [{ oldText, newText }]`), since that preparation already ran before `tool_call`.
 */
export function normalizeRewrite(
  toolName: string,
  input: Record<string, unknown>,
): Record<string, unknown> {
  if (toolName !== "edit") return input;
  const next = { ...input };
  if (isEdit(next.edits)) next.edits = [next.edits];
  if (typeof next.oldText === "string" && typeof next.newText === "string") {
    const edits = Array.isArray(next.edits) ? [...next.edits] : [];
    edits.push({ oldText: next.oldText, newText: next.newText });
    delete next.oldText;
    delete next.newText;
    next.edits = edits;
  }
  return next;
}

/** Undefined when `input` satisfies the Pi tool's parameter schema; otherwise the reason. */
export function checkToolInput(
  pi: ExtensionAPI,
  toolName: string,
  input: Record<string, unknown>,
): string | undefined {
  let schema: unknown;
  try {
    schema = pi.getAllTools().find((tool) => tool.name === toolName)?.parameters;
  } catch {
    schema = undefined;
  }
  if (!schema) return `Pi reports no parameter schema for ${toolName}`;
  try {
    if (Value.Check(schema as TSchema, input)) return undefined;
    const first = Value.Errors(schema as TSchema, input)[0];
    return first
      ? `the rewritten input does not match the ${toolName} schema: ${first.instancePath || "/"} ${first.message}`
      : `the rewritten input does not match the ${toolName} schema`;
  } catch (error) {
    return `the ${toolName} schema could not be checked: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Replaces Pi's validated input object in place, which is how a `tool_call` handler rewrites a call. */
export function replaceInput(target: Record<string, unknown>, next: Record<string, unknown>): void {
  for (const key of Object.keys(target)) if (!(key in next)) delete target[key];
  Object.assign(target, next);
}
