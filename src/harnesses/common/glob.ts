import { basename, isAbsolute, relative } from "node:path";

export interface GlobOptions {
  /** Relative patterns are matched against the path relative to this directory; undefined matches the absolute path. */
  base: string | undefined;
  /** A pattern without `/` (apart from a leading one) matches at any depth. */
  slashlessAnyDepth: boolean;
  /** A leading `/` anchors the pattern at the base directory. */
  leadingSlashAnchors: boolean;
  /** `{a,b}` expands, sharing this budget of expanded patterns across one list; undefined keeps braces literal. */
  braceBudget: number | undefined;
  /** `[...]` is a bracket expression; an unterminated one makes the pattern invalid. Otherwise `[` is literal. */
  brackets: boolean;
  /** The pattern is also tested against the file's base name. */
  basename: boolean;
}

function expandBraces(pattern: string): string[] {
  let depth = 0;
  let start = -1;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (char === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (char === "}" && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        const inner = pattern.slice(start + 1, i);
        const parts: string[] = [];
        let level = 0;
        let from = 0;
        for (let j = 0; j < inner.length; j++) {
          const c = inner[j];
          if (c === "\\") j++;
          else if (c === "{") level++;
          else if (c === "}") level--;
          else if (c === "," && level === 0) {
            parts.push(inner.slice(from, j));
            from = j + 1;
          }
        }
        parts.push(inner.slice(from));
        if (parts.length < 2) continue;
        const head = pattern.slice(0, start);
        const tail = pattern.slice(i + 1);
        return parts.flatMap((part) => expandBraces(`${head}${part}${tail}`));
      }
    }
  }
  return [pattern];
}

function escapeRegex(char: string): string {
  return char.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/** A RegExp for one glob (no braces), or undefined when the glob is invalid. */
export function globRegex(pattern: string, brackets: boolean): RegExp | undefined {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i] as string;
    if (char === "\\" && i + 1 < pattern.length) {
      source += escapeRegex(pattern[++i] as string);
    } else if (char === "*") {
      if (pattern[i + 1] === "*") {
        const atStart = i === 0 || pattern[i - 1] === "/";
        const atEnd = i + 2 === pattern.length || pattern[i + 2] === "/";
        if (atStart && atEnd) {
          i += 2;
          source += i < pattern.length ? "(?:[^/]*/)*" : ".*";
          continue;
        }
        i++;
      }
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else if (char === "[" && brackets) {
      const close = pattern.indexOf("]", i + 2);
      if (close < 0) return undefined;
      let body = pattern.slice(i + 1, close);
      if (body.includes("/")) return undefined;
      const negate = body.startsWith("!") || body.startsWith("^");
      if (negate) body = body.slice(1);
      source += `[${negate ? "^" : ""}${body.replace(/\\/g, "\\\\").replace(/\]/g, "\\]")}]`;
      i = close;
    } else {
      source += escapeRegex(char);
    }
  }
  try {
    return new RegExp(`^${source}$`);
  } catch {
    return undefined;
  }
}

/** A predicate over absolute paths that is true when any pattern matches; invalid patterns match nothing. */
export function globMatcher(
  patterns: readonly string[],
  options: GlobOptions,
): (absolutePath: string) => boolean {
  const regexes: RegExp[] = [];
  let budget = options.braceBudget ?? 0;
  for (const raw of patterns) {
    let expanded = [raw];
    if (options.braceBudget !== undefined && raw.includes("{")) {
      const all = expandBraces(raw);
      if (all.length <= budget) {
        budget -= all.length;
        expanded = all;
      }
    }
    for (const pattern of expanded) {
      let body = pattern;
      let anchored = false;
      if (options.leadingSlashAnchors && body.startsWith("/") && options.base !== undefined) {
        body = body.slice(1);
        anchored = true;
      }
      if (body.endsWith("/")) body = `${body}**`;
      if (!anchored && options.slashlessAnyDepth && !body.includes("/")) body = `**/${body}`;
      const regex = globRegex(body, options.brackets);
      if (regex) regexes.push(regex);
    }
  }
  return (absolutePath) => {
    const subjects: string[] = [];
    if (options.base === undefined) subjects.push(absolutePath.replace(/\\/g, "/"));
    else {
      const rel = relative(options.base, absolutePath);
      if (rel && !rel.startsWith("..") && !isAbsolute(rel)) subjects.push(rel.replace(/\\/g, "/"));
    }
    if (options.basename) subjects.push(basename(absolutePath));
    return regexes.some((regex) => subjects.some((subject) => regex.test(subject)));
  };
}
