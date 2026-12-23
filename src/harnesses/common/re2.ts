export type Re2Translation =
  | { ok: true; source: string; flags: string }
  | { ok: false; error: string };

const POSIX_CLASSES: Readonly<Record<string, string>> = {
  alnum: "0-9A-Za-z",
  alpha: "A-Za-z",
  ascii: "\\x00-\\x7F",
  blank: "\\t ",
  cntrl: "\\x00-\\x1F\\x7F",
  digit: "0-9",
  graph: "!-~",
  lower: "a-z",
  print: " -~",
  punct: "!-\\/:-@\\[-`{-~",
  space: "\\t\\n\\v\\f\\r ",
  upper: "A-Z",
  word: "0-9A-Za-z_",
  xdigit: "0-9A-Fa-f",
};

const LEADING_FLAGS = /^\(\?([imsU]+)\)/;

function escapeLiteral(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
}

function hexEscape(hex: string): string | undefined {
  const code = Number.parseInt(hex, 16);
  if (!/^[0-9A-Fa-f]{1,6}$/.test(hex) || code > 0xffff) return undefined;
  return `\\u${code.toString(16).padStart(4, "0")}`;
}

/**
 * The JavaScript RegExp source and flags that match what an RE2-syntax expression (Go `regexp`,
 * Perl flags) matches, or why rosetta cannot run it. Constructs RE2 rejects (lookaround,
 * backreferences, `\Z`, `\C`) are errors, as they are upstream. RE2 constructs with no JavaScript
 * equivalent this translation covers (inline flags after the start, `(?U)`, `\p` classes, code
 * points above U+FFFF) are errors too, so the caller treats them as matching nothing.
 */
export function re2Source(pattern: string): Re2Translation {
  let rest = pattern;
  let flags = "";
  const leading = LEADING_FLAGS.exec(rest);
  if (leading) {
    const letters = leading[1] as string;
    if (letters.includes("U"))
      return { ok: false, error: "the ungreedy flag (?U) has no JavaScript equivalent" };
    flags = [...new Set(letters)].join("");
    rest = rest.slice(leading[0].length);
  }
  let out = "";
  let inClass = false;
  for (let i = 0; i < rest.length; i++) {
    const char = rest[i] as string;
    if (char === "\\") {
      const next = rest[i + 1];
      if (next === undefined) return { ok: false, error: "trailing backslash" };
      if (next === "Q") {
        const end = rest.indexOf("\\E", i + 2);
        const literal = rest.slice(i + 2, end < 0 ? rest.length : end);
        out += escapeLiteral(literal);
        i = end < 0 ? rest.length : end + 1;
        continue;
      }
      if (/[1-9]/.test(next) || next === "k")
        return { ok: false, error: "RE2 has no backreferences" };
      if (next === "Z" || next === "C") return { ok: false, error: `\\${next} is not RE2 syntax` };
      if (next === "p" || next === "P")
        return { ok: false, error: "Unicode classes (\\p) are not translated" };
      if (next === "A" && !inClass) {
        out += "^";
        i++;
        continue;
      }
      if (next === "z" && !inClass) {
        out += "$";
        i++;
        continue;
      }
      if (next === "x" && rest[i + 2] === "{") {
        const close = rest.indexOf("}", i + 3);
        const unicode = close < 0 ? undefined : hexEscape(rest.slice(i + 3, close));
        if (unicode === undefined)
          return { ok: false, error: "\\x{...} outside U+0000..U+FFFF is not translated" };
        out += unicode;
        i = close;
        continue;
      }
      out += `\\${next}`;
      i++;
      continue;
    }
    if (inClass) {
      if (char === "[" && rest[i + 1] === ":") {
        const close = rest.indexOf(":]", i + 2);
        const raw = close < 0 ? undefined : rest.slice(i + 2, close);
        const negated = raw?.startsWith("^");
        const name = negated ? raw?.slice(1) : raw;
        const members = name === undefined ? undefined : POSIX_CLASSES[name];
        if (members !== undefined && close >= 0) {
          if (negated)
            return { ok: false, error: "negated POSIX classes ([:^name:]) are not translated" };
          out += members;
          i = close + 1;
          continue;
        }
      }
      if (char === "]") inClass = false;
      out += char;
      continue;
    }
    if (char === "[") {
      inClass = true;
      out += char;
      if (rest[i + 1] === "^") {
        out += "^";
        i++;
      }
      if (rest[i + 1] === "]") {
        out += "\\]";
        i++;
      }
      continue;
    }
    if (char === "(" && rest[i + 1] === "?") {
      const head = rest.slice(i + 2, i + 4);
      if (head.startsWith("=") || head.startsWith("!") || head === "<=" || head === "<!")
        return { ok: false, error: "RE2 has no lookaround" };
      if (head.startsWith("P<")) {
        out += "(?<";
        i += 3;
        continue;
      }
      if (/^[a-zA-Z-]/.test(head) && !head.startsWith("P"))
        return { ok: false, error: "inline flags after the start are not translated" };
    }
    out += char;
  }
  return { ok: true, source: out, flags };
}
