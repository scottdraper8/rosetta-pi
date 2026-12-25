export interface ArgumentSyntax {
  whole: readonly string[];
  indexed: boolean;
  positional: boolean;
  base: 0 | 1;
  names: readonly string[];
  variables: Readonly<Record<string, string>>;
  backslashEscape: boolean;
  appendUnused: string | undefined;
  split: "shell" | "whitespace";
}

export function shellWords(text: string): string[] {
  const words: string[] = [];
  let current = "";
  let inWord = false;
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else current += char;
    } else if (quote === '"') {
      if (char === '"') quote = undefined;
      else if (char === "\\" && i + 1 < text.length && /["\\$`]/.test(text[i + 1] as string))
        current += text[++i];
      else current += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
    } else if (char === "\\" && i + 1 < text.length) {
      current += text[++i];
      inWord = true;
    } else if (/\s/.test(char)) {
      if (inWord) words.push(current);
      current = "";
      inWord = false;
    } else {
      current += char;
      inWord = true;
    }
  }
  if (inWord) words.push(current);
  return words;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function renderArguments(template: string, args: string, syntax: ArgumentSyntax): string {
  const trimmed = args.trim();
  const words =
    syntax.split === "shell" ? shellWords(trimmed) : trimmed.split(/\s+/).filter(Boolean);
  const alternatives: string[] = [];
  for (const spelling of [...syntax.whole].sort((a, b) => b.length - a.length))
    alternatives.push(`(?<whole>${escapeRegex(spelling.replace(/^\$/, ""))})(?![\\w[])`);
  if (syntax.indexed) alternatives.push("ARGUMENTS\\[(?<indexed>\\d+)\\]");
  if (syntax.positional) alternatives.push("(?<positional>\\d+)");
  if (syntax.names.length)
    alternatives.push(
      `(?<name>${[...syntax.names]
        .sort((a, b) => b.length - a.length)
        .map(escapeRegex)
        .join("|")})(?!\\w)`,
    );
  let received = false;
  let rendered = template;
  if (alternatives.length) {
    const pattern = new RegExp(`(?<slashes>\\\\*)\\$(?:${alternatives.join("|")})`, "g");
    rendered = template.replace(pattern, (match, ...rest) => {
      const groups = rest.at(-1) as Record<string, string | undefined>;
      const slashes = groups.slashes ?? "";
      const token = match.slice(slashes.length);
      if (syntax.backslashEscape && slashes.length === 1) return token;
      let value: string | undefined;
      if (groups.whole !== undefined) {
        value = trimmed;
        received ||= trimmed.length > 0;
      } else if (groups.indexed !== undefined || groups.positional !== undefined) {
        const index = Number(groups.indexed ?? groups.positional) - syntax.base;
        value = index >= 0 ? words[index] : undefined;
        if (value !== undefined) received = true;
      } else if (groups.name !== undefined) {
        value = words[syntax.names.indexOf(groups.name)] ?? "";
        received ||= trimmed.length > 0;
      }
      return value === undefined ? match : `${slashes}${value}`;
    });
  }
  if (!received && trimmed && syntax.appendUnused !== undefined)
    rendered = `${rendered.replace(/\s*$/, "")}\n\n${syntax.appendUnused}${trimmed}`;
  for (const [name, value] of Object.entries(syntax.variables))
    rendered = rendered.split(`\${${name}}`).join(value);
  return rendered;
}
