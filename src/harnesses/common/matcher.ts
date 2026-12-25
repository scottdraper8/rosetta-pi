export interface ExactList {
  alphabet: RegExp;
  separators: RegExp;
  trimNames: boolean;
}

export interface MatcherGrammar {
  matchAll: readonly string[];
  exact: ExactList | undefined;
  anchor: "none" | "full";
  flags: string;
}

export type MatcherForm =
  | { kind: "all" }
  | { kind: "exact"; names: readonly string[] }
  | { kind: "regex"; regex: RegExp }
  | { kind: "invalid"; error: string };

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
