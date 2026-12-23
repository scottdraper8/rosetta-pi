import { isAbsolute, resolve } from "node:path";
import { globMatcher } from "../common/glob.js";
import type { ToolView } from "../types.js";

/** Tools whose `if` pattern is tested against the shell command, a file path, or the `pattern` argument. */
const COMMAND_TOOLS = ["Bash", "PowerShell", "Monitor"];
const PATH_TOOLS = ["Read", "Edit", "Write", "NotebookEdit"];
const PATTERN_TOOLS = ["Grep", "Glob"];

export interface ConditionContext {
  cwd: string;
  homeDir: string;
  /** Where a single leading `/` anchors: the settings source's directory. */
  settingsAnchor: string;
}

/** `Tool` or `Tool(pattern)`; undefined when the text is not one permission rule. */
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

/** A command pattern: `*` stands for any text, and a lone trailing ` *` (or `:*`) also matches the bare command. */
export function commandPattern(pattern: string): RegExp {
  const normalized = pattern.endsWith(":*") ? `${pattern.slice(0, -2)} *` : pattern;
  const wildcards = normalized.split("*").length - 1;
  if (wildcards === 1 && normalized.endsWith(" *")) {
    const prefix = normalized.slice(0, -2);
    return new RegExp(`^${escapeRegex(prefix)}(?: [\\s\\S]*)?$`);
  }
  return new RegExp(`^${normalized.split("*").map(escapeRegex).join("[\\s\\S]*")}$`);
}

/**
 * Splits a shell command into simple commands, including those inside `$()` and backticks.
 * Undefined when the quoting or nesting cannot be followed.
 */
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

/** Gitignore-style path pattern with Claude's `//`, `~/`, `/` and relative anchors. */
function pathMatches(pattern: string, file: string, ctx: ConditionContext): boolean {
  let base: string;
  let body: string;
  if (pattern.startsWith("//")) {
    base = "/";
    body = `/${pattern.slice(2)}`;
  } else if (pattern.startsWith("~/")) {
    base = ctx.homeDir;
    body = `/${pattern.slice(2)}`;
  } else if (pattern.startsWith("/")) {
    base = ctx.settingsAnchor;
    body = pattern;
  } else {
    base = ctx.cwd;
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
  const absolute = isAbsolute(file) ? file : resolve(ctx.cwd, file);
  return matcher(absolute);
}

/** Whether the handler's `if` rule admits this tool call. */
export function conditionMatches(rule: string, view: ToolView, ctx: ConditionContext): boolean {
  const parsed = parseRule(rule);
  if (!parsed) return false;
  if (!view.matchNames.includes(parsed.tool)) return false;
  if (parsed.pattern === undefined) return true;
  const input = view.input;
  if (COMMAND_TOOLS.includes(parsed.tool))
    return typeof input.command === "string" && commandMatches(parsed.pattern, input.command);
  if (PATH_TOOLS.includes(parsed.tool))
    return typeof input.file_path === "string" && pathMatches(parsed.pattern, input.file_path, ctx);
  if (PATTERN_TOOLS.includes(parsed.tool))
    return typeof input.pattern === "string" && commandPattern(parsed.pattern).test(input.pattern);
  return false;
}
