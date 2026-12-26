import { posix } from "node:path";
import { globMatcher } from "../common/glob.js";
import type { ToolView } from "../types.js";
import { CONDITION } from "./profile.js";

const includes = (list: readonly string[], tool: string) => list.includes(tool);

export interface ConditionContext {
  cwd: string;
  homeDir: string;
  settingsAnchor: string;
  platform: NodeJS.Platform;
}

export function parseRule(text: string): { tool: string; pattern: string | undefined } | undefined {
  const match = /^\s*([^()\s]+)\s*(?:\(([\s\S]*)\))?\s*$/.exec(text);
  if (!match) return undefined;
  const pattern = match[2];
  return {
    tool: match[1] as string,
    pattern: pattern === undefined || pattern === "*" || pattern === "" ? undefined : pattern,
  };
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function commandPattern(pattern: string): RegExp {
  const normalized = pattern.endsWith(":*") ? `${pattern.slice(0, -2)} *` : pattern;
  const wildcards = normalized.split("*").length - 1;
  if (wildcards === 1 && normalized.endsWith(" *")) {
    const prefix = normalized.slice(0, -2);
    return new RegExp(`^${escapeRegex(prefix)}(?: [\\s\\S]*)?$`);
  }
  return new RegExp(`^${normalized.split("*").map(escapeRegex).join("[\\s\\S]*")}$`);
}

export function subcommands(command: string): string[] | undefined {
  const out: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  const flush = () => {
    if (current.trim()) out.push(current.trim());
    current = "";
  };
  for (let i = 0; i < command.length; i++) {
    const char = command[i] as string;
    if (quote === "'") {
      if (char === "'") quote = undefined;
      current += char;
      continue;
    }
    if (char === "\\") {
      current += char + (command[i + 1] ?? "");
      i++;
      continue;
    }
    if (char === "$" && command[i + 1] === "(" && command[i + 2] !== "(") {
      let depth = 1;
      let j = i + 2;
      let innerQuote: "'" | '"' | undefined;
      for (; j < command.length && depth > 0; j++) {
        const c = command[j];
        if (innerQuote) {
          if (c === innerQuote) innerQuote = undefined;
          else if (c === "\\" && innerQuote === '"') j++;
        } else if (c === "'" || c === '"') innerQuote = c;
        else if (c === "\\") j++;
        else if (c === "(") depth++;
        else if (c === ")") depth--;
      }
      if (depth > 0) return undefined;
      const inner = subcommands(command.slice(i + 2, j - 1));
      if (!inner) return undefined;
      out.push(...inner);
      current += command.slice(i, j);
      i = j - 1;
      continue;
    }
    if (char === "`") {
      const close = command.indexOf("`", i + 1);
      if (close < 0) return undefined;
      const inner = subcommands(command.slice(i + 1, close));
      if (!inner) return undefined;
      out.push(...inner);
      current += command.slice(i, close + 1);
      i = close;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = undefined;
      current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    if (char === ";" || char === "\n" || char === "|" || char === "&") {
      flush();
      if ((char === "|" || char === "&") && command[i + 1] === char) i++;
      continue;
    }
    if (char === "(" || char === ")") {
      flush();
      continue;
    }
    current += char;
  }
  if (quote) return undefined;
  flush();
  return out.map((part) =>
    part.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S*)\s+)+/, ""),
  );
}

function commandMatches(pattern: string, command: string): boolean {
  const parts = subcommands(command);
  if (!parts) return true;
  const regex = commandPattern(pattern);
  if (parts.some((part) => regex.test(part))) return true;
  const name = pattern.replace(/(?::\*| \*)$/, "");
  const beyondName = /\s/.test(name.trim());
  return beyondName && /\$\(|`|\$[A-Za-z_{]/.test(command);
}

function posixPath(path: string, platform: NodeJS.Platform): string {
  if (platform !== "win32") return path;
  const slashed = path.replace(/\\/g, "/");
  const drive = /^([A-Za-z]):(\/|$)/.exec(slashed);
  return drive ? `/${(drive[1] as string).toLowerCase()}/${slashed.slice(3)}` : slashed;
}

function pathMatches(raw: string, rawFile: string, ctx: ConditionContext): boolean {
  if (raw.startsWith(CONDITION.negation)) return false;
  const pattern = posixPath(raw, ctx.platform);
  const file = posixPath(rawFile, ctx.platform);
  const cwd = posixPath(ctx.cwd, ctx.platform);
  let base: string;
  let body: string;
  if (pattern.startsWith("//")) {
    base = "/";
    body = `/${pattern.slice(2)}`;
  } else if (pattern.startsWith("~/")) {
    base = posixPath(ctx.homeDir, ctx.platform);
    body = `/${pattern.slice(2)}`;
  } else if (pattern.startsWith("/")) {
    base = posixPath(ctx.settingsAnchor, ctx.platform);
    body = pattern;
  } else {
    base = cwd;
    body = pattern.startsWith("./") ? `/${pattern.slice(2)}` : pattern;
  }
  const trimmed = body.replace(/\/+$/, "");
  const matcher = globMatcher([trimmed, `${trimmed}/**`], {
    base,
    slashlessAnyDepth: true,
    leadingSlashAnchors: true,
    braceBudget: undefined,
    brackets: true,
    basename: false,
  });
  return matcher(posix.isAbsolute(file) ? file : posix.resolve(cwd, file));
}

function toolMatches(rule: string, names: readonly string[]): boolean {
  if (!rule.includes("*")) return names.includes(rule);
  const prefix = CONDITION.toolGlobPrefix.exec(rule)?.[0];
  if (prefix === undefined || prefix.includes("*")) return false;
  const regex = new RegExp(`^${rule.split("*").map(escapeRegex).join(".*")}$`);
  return names.some((name) => regex.test(name));
}

export function conditionMatches(rule: string, view: ToolView, ctx: ConditionContext): boolean {
  const parsed = parseRule(rule);
  if (!parsed) return false;
  if (!toolMatches(parsed.tool, view.matchNames)) return false;
  if (parsed.pattern === undefined) return true;
  const input = view.input;
  if (includes(CONDITION.commandTools, parsed.tool))
    return typeof input.command === "string" && commandMatches(parsed.pattern, input.command);
  if (includes(CONDITION.pathTools, parsed.tool))
    return typeof input.file_path === "string" && pathMatches(parsed.pattern, input.file_path, ctx);
  if (includes(CONDITION.patternTools, parsed.tool))
    return typeof input.pattern === "string" && commandPattern(parsed.pattern).test(input.pattern);
  return false;
}
