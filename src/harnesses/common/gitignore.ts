import { readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { isWithin } from "../../shared.js";

interface Rule {
  base: string;
  negate: boolean;
  dirOnly: boolean;
  pattern: RegExp;
}

function globSource(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i] as string;
    if (char === "*" && glob[i + 1] === "*") {
      const slashAfter = glob[i + 2] === "/";
      const atStart = i === 0 || glob[i - 1] === "/";
      if (atStart && slashAfter) {
        out += "(?:.*/)?";
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
    } else if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else if (char === "[") {
      const close = glob.indexOf("]", i + 2);
      if (close === -1) out += "\\[";
      else {
        const body = glob
          .slice(i + 1, close)
          .replace(/^!/, "^")
          .replace(/\\/g, "\\\\");
        out += `[${body}]`;
        i = close;
      }
    } else if (char === "\\" && i + 1 < glob.length) {
      out += (glob[i + 1] as string).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
      i += 1;
    } else out += char.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return out;
}

function parse(base: string, text: string): Rule[] {
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/(?<!\\)\s+$/, "");
    if (!line || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    if (negate) line = line.slice(1);
    if (line.startsWith("\\#") || line.startsWith("\\!")) line = line.slice(1);
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.slice(0, -1);
    if (!line) continue;
    const anchored = line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    const source = globSource(line);
    rules.push({
      base,
      negate,
      dirOnly,
      pattern: new RegExp(anchored ? `^${source}$` : `^(?:.*/)?${source}$`),
    });
  }
  return rules;
}

function rulesFor(root: string, dir: string, cache: Map<string, Rule[]>): Rule[] {
  const chain: string[] = [];
  for (let at = dir; isWithin(root, at); at = dirname(at)) {
    chain.unshift(at);
    if (at === root || dirname(at) === at) break;
  }
  return chain.flatMap((at) => {
    let rules = cache.get(at);
    if (!rules) {
      let text = "";
      try {
        text = readFileSync(join(at, ".gitignore"), "utf8");
      } catch {}
      rules = parse(at, text);
      cache.set(at, rules);
    }
    return rules;
  });
}

function matches(rules: readonly Rule[], path: string, isDir: boolean): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    const rel = relative(rule.base, path).split(sep).join("/");
    if (rule.pattern.test(rel)) ignored = !rule.negate;
  }
  return ignored;
}

/** Tests paths below a repository root against the .gitignore files from that root down to each path's folder. */
export function gitignoreMatcher(root: string): (path: string) => boolean {
  const cache = new Map<string, Rule[]>();
  return (path) => {
    if (!isWithin(root, path) || path === root) return false;
    const parts = relative(root, path).split(sep);
    let at = root;
    for (let i = 0; i < parts.length; i++) {
      at = join(at, parts[i] as string);
      const isDir = i < parts.length - 1;
      if (matches(rulesFor(root, dirname(at), cache), at, isDir)) return true;
    }
    return false;
  };
}
