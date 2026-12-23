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

/** Whether `pattern` uses syntax RE2 rejects and JavaScript accepts. */
function rejectedByRe2(pattern: string): boolean {
  const { groupHeads, escapes } = MATCHER.re2Rejects;
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i] as string;
    if (char === "\\") {
      const next = pattern[i + 1];
      if (next === undefined) return true;
      if (next === "Q") {
        const end = pattern.indexOf("\\E", i + 2);
        if (end < 0) return false;
        i = end + 1;
        continue;
      }
      if (escapes.includes(next)) return true;
      i++;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      continue;
    }
    if (char === "[") {
      inClass = true;
      if (pattern[i + 1] === "^") i++;
      if (pattern[i + 1] === "]") i++;
      continue;
    }
    if (char === "(" && groupHeads.some((head) => pattern.startsWith(head, i + 1))) return true;
  }
  return false;
}

export function readToolMatcher(matcher: string | undefined): ToolMatcher {
  if (matcher === undefined || MATCHER.matchAll.includes(matcher)) return { kind: "all" };
  const translated = re2Source(matcher);
  if (!translated.ok)
    return {
      kind: rejectedByRe2(matcher) ? "invalid" : "untranslatable",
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
