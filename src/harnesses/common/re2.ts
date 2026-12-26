type Range = readonly [number, number];

export interface Re2Grammar {
  maxRepeat: number;
  perl: Readonly<Record<"d" | "s" | "w", readonly Range[]>>;
  posix: Readonly<Record<string, readonly Range[]>>;
  categories: readonly string[];
  categoryAliases: Readonly<Record<string, string>>;
  scripts: readonly string[];
  folded: readonly string[];
}

export type Re2Translation =
  | { ok: true; source: string; flags: string }
  | { ok: false; error: string; kind: "rejected" | "untranslatable" };

const MAX_EVALUATED_RUNES = 1000;

class Re2Error extends Error {
  readonly kind: "rejected" | "untranslatable";
  constructor(message: string, kind: "rejected" | "untranslatable") {
    super(message);
    this.kind = kind;
  }
}

const rejected = (message: string) => new Re2Error(message, "rejected");

interface Flags {
  fold: boolean;
  multiline: boolean;
  dotNL: boolean;
  ungreedy: boolean;
}

interface Item {
  body: string;
  negated: boolean;
}

interface Term {
  start: number;
  assertion: boolean;
  repeated: boolean;
  need: number;
}

const hex = (code: number) => `\\u{${code.toString(16)}}`;
const ANY = `${hex(0)}-${hex(0x10ffff)}`;

function rangesBody(ranges: readonly Range[]): string {
  return ranges.map(([lo, hi]) => (lo === hi ? hex(lo) : `${hex(lo)}-${hex(hi)}`)).join("");
}

let foldCandidates: string[] | undefined;

function candidates(): string[] {
  if (foldCandidates) return foldCandidates;
  const cased = /\p{CWCM}/u;
  const found = new Set<string>();
  for (let code = 0; code <= 0x10ffff; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const char = String.fromCodePoint(code);
    if (!cased.test(char)) continue;
    found.add(char);
    for (const mapped of [char.toLowerCase(), char.toUpperCase()])
      if ([...mapped].length === 1) found.add(mapped);
  }
  foldCandidates = [...found];
  return foldCandidates;
}

const extrasCache = new Map<string, string>();

function foldExtras(body: string): string {
  const cached = extrasCache.get(body);
  if (cached !== undefined) return cached;
  const folded = new RegExp(`^[${body}]$`, "iv");
  const plain = new RegExp(`^[${body}]$`, "v");
  const extras = candidates()
    .filter((char) => folded.test(char) && !plain.test(char))
    .map((char) => hex(char.codePointAt(0) as number))
    .join("");
  extrasCache.set(body, extras);
  return extras;
}

function classItem(body: string, negated: boolean, fold: boolean): Item {
  return { body: fold ? body + foldExtras(body) : body, negated };
}

const standalone = (item: Item) => (item.negated ? `[^${item.body}]` : `[${item.body}]`);

function canonicalName(name: string): string {
  let out = "";
  let first = true;
  for (const char of name) {
    if (char === "_" || char === "-" || char === " ") continue;
    if (first) {
      out += char >= "a" && char <= "z" ? char.toUpperCase() : char;
      first = false;
    } else out += char >= "A" && char <= "Z" ? char.toLowerCase() : char;
  }
  return out;
}

interface Table {
  body: string;
  fold: boolean;
  invert: boolean;
}

function unicodeTable(name: string, g: Re2Grammar): Table | undefined {
  const canonical = canonicalName(name);
  const category = (key: string): Table => ({
    body: `\\p{gc=${key}}`,
    fold: g.folded.includes(key),
    invert: false,
  });
  switch (canonical) {
    case "Any":
      return { body: ANY, fold: false, invert: false };
    case "Assigned":
      return { body: "\\p{gc=Cn}", fold: false, invert: true };
    case "Ascii":
      return { body: rangesBody([[0, 0x7f]]), fold: true, invert: false };
    case "Lc":
      return category("LC");
  }
  const key = g.categories.find((item) => item !== "LC" && canonicalName(item) === canonical);
  if (key !== undefined) return category(key);
  const script = g.scripts.find((item) => canonicalName(item) === canonical);
  if (script !== undefined) {
    const body = `\\p{Script=${script}}`;
    try {
      new RegExp(`[${body}]`, "v");
    } catch {
      throw new Re2Error(
        `the Unicode script ${script} is not in this runtime's Unicode tables`,
        "untranslatable",
      );
    }
    return { body, fold: g.folded.includes(script), invert: false };
  }
  const alias = Object.entries(g.categoryAliases).find(
    ([item]) => canonicalName(item) === canonical,
  );
  return alias ? category(alias[1]) : undefined;
}

function unicodeClass(
  cps: readonly string[],
  i: number,
  flags: Flags,
  g: Re2Grammar,
): { item: Item; next: number } {
  let negated = cps[i + 1] === "P";
  let name: string;
  let next: number;
  const head = cps[i + 2];
  if (head !== "{") {
    name = head ?? "";
    next = i + 3;
  } else {
    const end = cps.indexOf("}", i + 3);
    if (end < 0) throw rejected("invalid character class range");
    name = cps.slice(i + 3, end).join("");
    next = end + 1;
  }
  if (name.startsWith("^")) {
    negated = !negated;
    name = name.slice(1);
  }
  const table = unicodeTable(name, g);
  if (!table) throw rejected(`invalid character class range: \\p{${name}}`);
  if (table.invert) negated = !negated;
  return { item: classItem(table.body, negated, flags.fold && table.fold), next };
}

function perlItem(letter: string, fold: boolean, g: Re2Grammar): Item {
  const lower = letter.toLowerCase() as "d" | "s" | "w";
  return classItem(rangesBody(g.perl[lower]), letter !== lower, fold);
}

const PERL_LETTERS = new Set(["d", "D", "s", "S", "w", "W"]);
const C_ESCAPES: Readonly<Record<string, number>> = { a: 7, f: 12, n: 10, r: 13, t: 9, v: 11 };

function hexDigit(char: string | undefined): number {
  return char !== undefined && /^[0-9A-Fa-f]$/.test(char) ? Number.parseInt(char, 16) : -1;
}

function readEscape(cps: readonly string[], i: number): { code: number; next: number } {
  const c = cps[i + 1];
  if (c === undefined) throw rejected("trailing backslash at end of expression");
  const bad = () => rejected(`invalid escape sequence: \\${c}`);
  const octal = (char: string | undefined) => char !== undefined && char >= "0" && char <= "7";
  let j = i + 2;
  if (c === "0" || (c >= "1" && c <= "7" && octal(cps[j]))) {
    let code = Number(c);
    for (let k = 1; k < 3 && octal(cps[j]); k++, j++) code = code * 8 + Number(cps[j]);
    return { code, next: j };
  }
  if (c === "x") {
    if (cps[j] === "{") {
      let code = 0;
      let digits = 0;
      for (j++; ; j++) {
        const d = cps[j];
        if (d === undefined) throw bad();
        if (d === "}") break;
        const v = hexDigit(d);
        if (v < 0) throw bad();
        code = code * 16 + v;
        if (code > 0x10ffff) throw bad();
        digits++;
      }
      if (digits === 0) throw bad();
      return { code, next: j + 1 };
    }
    const x = hexDigit(cps[j]);
    const y = hexDigit(cps[j + 1]);
    if (x < 0 || y < 0) throw bad();
    return { code: x * 16 + y, next: j + 2 };
  }
  const simple = Object.hasOwn(C_ESCAPES, c) ? C_ESCAPES[c] : undefined;
  if (simple !== undefined) return { code: simple, next: j };
  if (c.length === 1 && c < "\x80" && !/[0-9A-Za-z]/.test(c))
    return { code: c.charCodeAt(0), next: j };
  throw bad();
}

function classChar(cps: readonly string[], j: number): { code: number; next: number } {
  if (cps[j] === "\\") return readEscape(cps, j);
  return { code: (cps[j] as string).codePointAt(0) as number, next: j + 1 };
}

function bracket(
  cps: readonly string[],
  i: number,
  flags: Flags,
  g: Re2Grammar,
): { text: string; next: number } {
  let j = i + 1;
  const negated = cps[j] === "^";
  if (negated) j++;
  const items: Item[] = [];
  const plain: Range[] = [];
  let first = true;
  while (j >= cps.length || cps[j] !== "]" || first) {
    if (j >= cps.length) throw rejected("missing closing ]");
    first = false;
    if (cps[j] === "[" && cps[j + 1] === ":" && cps.length - j > 2) {
      let close = -1;
      for (let k = j + 2; k < cps.length - 1; k++)
        if (cps[k] === ":" && cps[k + 1] === "]") {
          close = k;
          break;
        }
      if (close >= 0) {
        const raw = cps.slice(j + 2, close).join("");
        const negatedName = raw.startsWith("^");
        const name = negatedName ? raw.slice(1) : raw;
        const ranges = Object.hasOwn(g.posix, name) ? g.posix[name] : undefined;
        if (!ranges) throw rejected(`invalid character class range: [:${raw}:]`);
        items.push(classItem(rangesBody(ranges), negatedName, flags.fold));
        j = close + 2;
        continue;
      }
    }
    if (cps[j] === "\\" && (cps[j + 1] === "p" || cps[j + 1] === "P")) {
      const unicode = unicodeClass(cps, j, flags, g);
      items.push(unicode.item);
      j = unicode.next;
      continue;
    }
    if (cps[j] === "\\" && PERL_LETTERS.has(cps[j + 1] ?? "")) {
      items.push(perlItem(cps[j + 1] as string, flags.fold, g));
      j += 2;
      continue;
    }
    const lo = classChar(cps, j);
    j = lo.next;
    let hi = lo.code;
    if (cps.length - j >= 2 && cps[j] === "-" && cps[j + 1] !== "]") {
      const end = classChar(cps, j + 1);
      if (end.code < lo.code) throw rejected("invalid character class range");
      hi = end.code;
      j = end.next;
    }
    plain.push([lo.code, hi]);
  }
  if (plain.length) items.push(classItem(rangesBody(plain), false, flags.fold));
  const body = items.map((item) => (item.negated ? `[^${item.body}]` : item.body)).join("");
  return { text: `[${negated ? "^" : ""}${body}]`, next: j + 1 };
}

function readInt(cps: readonly string[], j: number): { value: number; next: number } | undefined {
  const digit = (char: string | undefined) => char !== undefined && char >= "0" && char <= "9";
  if (!digit(cps[j])) return undefined;
  if (cps[j] === "0" && digit(cps[j + 1])) return undefined;
  let value = 0;
  for (; digit(cps[j]); j++)
    if (value >= 0) value = value >= 1e8 ? -1 : value * 10 + Number(cps[j]);
  return { value, next: j };
}

function parseRepeat(
  cps: readonly string[],
  i: number,
): { min: number; max: number; next: number } | undefined {
  const low = readInt(cps, i + 1);
  if (!low) return undefined;
  let min = low.value;
  let j = low.next;
  if (j >= cps.length) return undefined;
  let max = min;
  if (cps[j] === ",") {
    j++;
    if (j >= cps.length) return undefined;
    if (cps[j] === "}") max = -1;
    else {
      const high = readInt(cps, j);
      if (!high) return undefined;
      j = high.next;
      max = high.value;
      if (max < 0) min = -1;
    }
  }
  if (cps[j] !== "}") return undefined;
  return { min, max, next: j + 1 };
}

function translate(cps: readonly string[], g: Re2Grammar): string {
  let flags: Flags = { fold: false, multiline: false, dotNL: false, ungreedy: false };
  const root = { need: 0 };
  const frames: Array<{ flags: Flags; start: number; need: number }> = [];
  const top = () => frames.at(-1) ?? root;
  let out = "";
  let last: Term | undefined;
  let lastRepeat = false;
  const push = (text: string, assertion = false) => {
    last = { start: out.length, assertion, repeated: false, need: 0 };
    out += text;
  };
  const literal = (char: string) => {
    const code = char.codePointAt(0) as number;
    const extras = flags.fold ? foldExtras(hex(code)) : "";
    if (extras) push(`[${hex(code)}${extras}]`);
    else push(/^[A-Za-z0-9_]$/.test(char) ? char : hex(code));
  };
  const openGroup = () => {
    frames.push({ flags: { ...flags }, start: out.length, need: 0 });
    out += "(?:";
    last = undefined;
  };
  const quantify = (op: string, min: number, max: number, lazy: boolean) => {
    if (lastRepeat) throw rejected("invalid nested repetition operator");
    if (!last) throw rejected("missing argument to repetition operator");
    let target = out.slice(last.start);
    if (last.assertion || last.repeated) target = `(?:${target})`;
    let quantifier = op;
    let need = last.need;
    if (op === "{") {
      quantifier = max === -1 ? `{${min},}` : min === max ? `{${min}}` : `{${min},${max}}`;
      const m = max === -1 ? min : max;
      need = max === 0 ? 0 : m > 0 ? Math.max(m, last.need * m) : last.need;
      if ((min >= 2 || max >= 2) && need > g.maxRepeat) throw rejected("invalid repeat count");
    }
    out = out.slice(0, last.start) + target + quantifier + (lazy !== flags.ungreedy ? "?" : "");
    last = { start: last.start, assertion: false, repeated: true, need };
    top().need = Math.max(top().need, need);
  };
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i] as string;
    let repeat = false;
    switch (c) {
      case "(": {
        if (cps[i + 1] !== "?") {
          openGroup();
          break;
        }
        const startsWithP = cps.length - i > 4 && cps[i + 2] === "P" && cps[i + 3] === "<";
        const startsWithName = cps.length - i > 3 && cps[i + 2] === "<";
        if (startsWithP || startsWithName) {
          const end = cps.indexOf(">", i);
          if (end < 0) throw rejected("invalid named capture");
          const name = cps.slice(i + (startsWithP ? 4 : 3), end).join("");
          if (!/^[A-Za-z0-9_]+$/.test(name)) throw rejected(`invalid named capture: ${name}`);
          openGroup();
          i = end;
          break;
        }
        const next = { ...flags };
        const keys: Readonly<Record<string, keyof Flags>> = {
          i: "fold",
          m: "multiline",
          s: "dotNL",
          U: "ungreedy",
        };
        let negate = false;
        let saw = false;
        let done = false;
        let j = i + 2;
        for (; j < cps.length; j++) {
          const f = cps[j] as string;
          const key = Object.hasOwn(keys, f) ? keys[f] : undefined;
          if (key !== undefined) {
            next[key] = !negate;
            saw = true;
            continue;
          }
          if (f === "-" && !negate) {
            negate = true;
            saw = false;
            continue;
          }
          if ((f === ":" || f === ")") && (!negate || saw)) {
            if (f === ":") openGroup();
            flags = next;
            done = true;
          }
          break;
        }
        if (!done) throw rejected("invalid or unsupported Perl syntax");
        i = j;
        break;
      }
      case ")": {
        const frame = frames.pop();
        if (!frame) throw rejected("unexpected )");
        out += ")";
        flags = frame.flags;
        last = { start: frame.start, assertion: false, repeated: false, need: frame.need };
        top().need = Math.max(top().need, frame.need);
        break;
      }
      case "|":
        out += "|";
        last = undefined;
        break;
      case "^":
        push(flags.multiline ? "(?<![^\\n])" : "^", true);
        break;
      case "$":
        push(flags.multiline ? "(?![^\\n])" : "$", true);
        break;
      case ".":
        push(flags.dotNL ? `[${ANY}]` : "[^\\n]");
        break;
      case "[": {
        const read = bracket(cps, i, flags, g);
        push(read.text);
        i = read.next - 1;
        break;
      }
      case "*":
      case "+":
      case "?": {
        const lazy = cps[i + 1] === "?";
        quantify(c, 0, 0, lazy);
        if (lazy) i++;
        repeat = true;
        break;
      }
      case "{": {
        const read = parseRepeat(cps, i);
        if (!read) {
          literal(c);
          break;
        }
        const { min, max } = read;
        if (min < 0 || min > g.maxRepeat || max > g.maxRepeat || (max >= 0 && min > max))
          throw rejected("invalid repeat count");
        const lazy = cps[read.next] === "?";
        quantify(c, min, max, lazy);
        i = read.next - 1 + (lazy ? 1 : 0);
        repeat = true;
        break;
      }
      case "\\": {
        const n = cps[i + 1];
        if (n === "A" || n === "z" || n === "b" || n === "B") {
          push(n === "A" ? "^" : n === "z" ? "$" : `\\${n}`, true);
          i++;
        } else if (n === "C") throw rejected("invalid escape sequence: \\C");
        else if (n === "Q") {
          let end = -1;
          for (let k = i + 2; k < cps.length - 1; k++)
            if (cps[k] === "\\" && cps[k + 1] === "E") {
              end = k;
              break;
            }
          for (const char of cps.slice(i + 2, end < 0 ? cps.length : end)) literal(char);
          i = end < 0 ? cps.length : end + 1;
        } else if (n === "p" || n === "P") {
          const unicode = unicodeClass(cps, i, flags, g);
          push(standalone(unicode.item));
          i = unicode.next - 1;
        } else if (n !== undefined && PERL_LETTERS.has(n)) {
          push(standalone(perlItem(n, flags.fold, g)));
          i++;
        } else {
          const read = readEscape(cps, i);
          literal(String.fromCodePoint(read.code));
          i = read.next - 1;
        }
        break;
      }
      default:
        literal(c);
    }
    lastRepeat = repeat;
  }
  if (frames.length) throw rejected("missing closing )");
  return out;
}

export function re2Source(pattern: string, g: Re2Grammar): Re2Translation {
  const cps = [...pattern.toWellFormed()];
  try {
    const source = translate(cps, g);
    if (cps.length > MAX_EVALUATED_RUNES)
      throw new Re2Error(
        `expressions longer than ${MAX_EVALUATED_RUNES} characters are not evaluated`,
        "untranslatable",
      );
    try {
      new RegExp(`^(?:${source})$`, "v");
    } catch (error) {
      throw new Re2Error(error instanceof Error ? error.message : String(error), "untranslatable");
    }
    return { ok: true, source, flags: "v" };
  } catch (error) {
    if (error instanceof Re2Error) return { ok: false, error: error.message, kind: error.kind };
    throw error;
  }
}
