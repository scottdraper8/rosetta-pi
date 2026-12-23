import { matcherForm } from "../common/matcher.js";
import { re2Source } from "../common/re2.js";
import { type AntigravityEvent, EVENTS, MATCHER } from "./profile.js";

/** How rosetta reads an Antigravity tool matcher. */
export type ToolMatcher =
  | { kind: "all" }
  | { kind: "regex"; regex: RegExp }
  /** Not RE2: Antigravity logs it and the group never matches. */
  | { kind: "invalid"; error: string }
  /** RE2 that rosetta cannot evaluate in JavaScript. */
  | { kind: "untranslatable"; error: string };

export function readToolMatcher(matcher: string | undefined): ToolMatcher {
  if (matcher === undefined || MATCHER.matchAll.includes(matcher)) return { kind: "all" };
  const translated = re2Source(matcher);
  if (!translated.ok)
    return {
      kind: translated.kind === "rejected" ? "invalid" : "untranslatable",
      error: translated.error,
    };
  const form = matcherForm(
    { ...MATCHER, matchAll: [], flags: translated.flags },
    translated.source,
  );
  if (form.kind === "regex") return { kind: "regex", regex: form.regex };
  if (form.kind === "invalid") return { kind: "invalid", error: form.error };
  return { kind: "all" };
}

/**
 * A gate whose matcher rosetta cannot evaluate runs for every tool call, so a call Antigravity would
 * gate is never let through unchecked; any other hook with such a matcher does not run.
 */
export function untranslatableRuns(event: AntigravityEvent): boolean {
  return EVENTS[event].role === "tool-gate";
}

/** True when the event's tool matcher selects one of `names`: RE2 anchored to the whole name. */
export function toolMatcherSelects(
  event: AntigravityEvent,
  matcher: string | undefined,
  names: readonly string[],
): boolean {
  const read = readToolMatcher(matcher);
  switch (read.kind) {
    case "all":
      return true;
    case "regex":
      return names.some((name) => {
        read.regex.lastIndex = 0;
        return read.regex.test(name);
      });
    case "invalid":
      return false;
    case "untranslatable":
      return untranslatableRuns(event);
  }
}
