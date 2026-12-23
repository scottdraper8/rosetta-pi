/** The exact-name list form of a matcher grammar. */
export interface ExactList {
  /** A matcher made only of these characters is a list of exact names; tested against the whole matcher. */
  alphabet: RegExp;
  /** Separates the names of the list. */
  separators: RegExp;
  /** Whitespace around each name is ignored. */
  trimNames: boolean;
}

export interface MatcherGrammar {
  /** Matcher values that match everything, compared as written. An absent matcher always matches everything. */
  matchAll: readonly string[];
  /** Tried before the regular-expression form; undefined when every other matcher is a regular expression. */
  exact: ExactList | undefined;
  /** `none`: the expression may match anywhere in a name; `full`: it must match the whole name (`^(?:m)$`). */
  anchor: "none" | "full";
  /** Flags of the JavaScript RegExp standing in for the upstream regex engine. */
  flags: string;
}

export type MatcherForm =
  | { kind: "all" }
  | { kind: "exact"; names: readonly string[] }
  | { kind: "regex"; regex: RegExp }
  | { kind: "invalid"; error: string };

/** How `grammar` reads `matcher`; an invalid expression matches nothing. */
export function matcherForm(grammar: MatcherGrammar, matcher: string | undefined): MatcherForm {
  if (matcher === undefined || grammar.matchAll.includes(matcher)) return { kind: "all" };
  const exact = grammar.exact;
  if (exact && matcher.length > 0 && exact.alphabet.test(matcher)) {
    const names = matcher
      .split(exact.separators)
      .map((name) => (exact.trimNames ? name.trim() : name))
      .filter((name) => name.length > 0);
    return { kind: "exact", names };
  }
  const source = grammar.anchor === "full" ? `^(?:${matcher})$` : matcher;
  try {
    return { kind: "regex", regex: new RegExp(source, grammar.flags) };
  } catch (error) {
    return { kind: "invalid", error: error instanceof Error ? error.message : String(error) };
  }
}

/** True when `matcher` selects any of `candidates` (a tool's names, or an event's matcher value). */
export function matcherSelects(
  grammar: MatcherGrammar,
  matcher: string | undefined,
  candidates: readonly string[],
): boolean {
  const form = matcherForm(grammar, matcher);
  switch (form.kind) {
    case "all":
      return true;
    case "exact":
      return candidates.some((candidate) => form.names.includes(candidate));
    case "regex":
      return candidates.some((candidate) => {
        form.regex.lastIndex = 0;
        return form.regex.test(candidate);
      });
    case "invalid":
      return false;
  }
}

/** `names` followed by every alias the table lists for any of them, without duplicates. */
export function withAliases(
  table: Readonly<Record<string, readonly string[]>>,
  names: readonly string[],
): string[] {
  const out: string[] = [];
  for (const name of names) if (!out.includes(name)) out.push(name);
  for (const name of names)
    for (const alias of table[name] ?? []) if (!out.includes(alias)) out.push(alias);
  return out;
}
