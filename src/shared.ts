import { createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

export const MAX_LINE_CHARS = 1_500_000;

const SECRET_KEY =
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|aws_secret_access_key|secret|password|passwd|auth[_-]?token)/i;
const ASSIGNMENT =
  /([A-Za-z0-9_."'-]{0,80}(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|aws_secret_access_key|secret|password|passwd|auth[_-]?token)[A-Za-z0-9_."'-]{0,40})\s*([:=])\s*("(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\S+)/gi;
const PRIVATE_KEY_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const PRIVATE_KEY_END = /-----END [A-Z0-9 ]+-----/;

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  return undefined;
}

export function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return path;
}

export function agentDir(): string {
  const envDir = process.env.PI_CODING_AGENT_DIR?.trim();
  if (envDir) return expandHome(envDir);
  return join(homedir(), ".pi", "agent");
}

export function realOrResolved(path: string): string {
  const absolute = resolve(path);
  const missing: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      return resolve(realpathSync(current), ...missing);
    } catch {
      const parent = dirname(current);
      if (parent === current) return absolute;
      missing.unshift(basename(current));
      current = parent;
    }
  }
}

export function findRepoRoot(cwd: string): string | undefined {
  let directory = realOrResolved(cwd);
  for (;;) {
    if (existsSync(join(directory, ".git"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function inSessionScope(candidateCwd: string | undefined, sessionCwd: string): boolean {
  if (!candidateCwd) return false;
  const candidate = realOrResolved(candidateCwd);
  const repo = findRepoRoot(sessionCwd);
  if (repo) return isWithin(repo, candidate) && findRepoRoot(candidate) === repo;
  return candidate === realOrResolved(sessionCwd);
}

export function previewLine(text: string, max = 80): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

function isSecretValue(value: string, separator: string): boolean {
  const raw = value.replace(/^['"]|['"]$/g, "");
  if (!raw || /^(true|false|null|none|undefined|enabled|disabled)$/i.test(raw)) return false;
  if (separator === ":" && raw.length < 8 && !/\d/.test(raw) && !/^['"]/.test(value)) return false;
  return true;
}

export function redactText(text: string): string {
  const out: string[] = [];
  let inKey = false;
  for (const line of text.split("\n")) {
    if (inKey) {
      out.push("[redacted]");
      if (PRIVATE_KEY_END.test(line)) inKey = false;
      continue;
    }
    if (PRIVATE_KEY_BEGIN.test(line)) {
      inKey = !PRIVATE_KEY_END.test(line);
      out.push("[redacted]");
      continue;
    }
    if (/authorization\s*:/i.test(line)) {
      out.push("[redacted]");
      continue;
    }
    ASSIGNMENT.lastIndex = 0;
    out.push(
      line
        .replace(/bearer\s+[A-Za-z0-9._~+/-]{12,}/gi, "[redacted]")
        .replace(ASSIGNMENT, (full, key: string, separator: string, value: string) => {
          if (!SECRET_KEY.test(key) || !isSecretValue(value, separator)) return full;
          return `${key}=[redacted]`;
        }),
    );
  }
  return out.join("\n");
}

export function formatElapsed(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m ${secs}s`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

export interface Frontmatter {
  meta: Record<string, string | string[]>;
  body: string;
}

export function parseFrontmatter(content: string): Frontmatter {
  const match = content.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/);
  if (!match) return { meta: {}, body: content };
  const meta: Record<string, string | string[]> = {};
  const [, rawMeta = "", body = ""] = match;
  let listKey: string | undefined;
  for (const rawLine of rawMeta.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "");
    const item = line.match(/^\s*-\s+(.*)$/)?.[1];
    if (item !== undefined && listKey) {
      const current = meta[listKey];
      const list = Array.isArray(current) ? current : [];
      list.push(unquote(item.trim()));
      meta[listKey] = list;
      continue;
    }
    const sep = line.indexOf(":");
    if (sep <= 0 || /^\s/.test(line)) continue;
    const key = line.slice(0, sep).trim();
    const value = line.slice(sep + 1).trim();
    listKey = undefined;
    if (!value) {
      listKey = key;
      meta[key] = [];
    } else if (value.startsWith("[") && value.endsWith("]")) {
      meta[key] = value
        .slice(1, -1)
        .split(",")
        .map((part) => unquote(part.trim()))
        .filter(Boolean);
    } else {
      meta[key] = unquote(value);
    }
  }
  return { meta, body };
}

function unquote(value: string): string {
  if (
    value.length >= 2 &&
    ((value[0] === '"' && value.endsWith('"')) || (value[0] === "'" && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

export function metaString(
  meta: Record<string, string | string[]>,
  key: string,
): string | undefined {
  const value = meta[key];
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.join(", ");
  return undefined;
}

export function metaList(meta: Record<string, string | string[]>, key: string): string[] {
  const value = meta[key];
  if (Array.isArray(value)) return value;
  if (typeof value === "string")
    return value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
  return [];
}

function expandBraces(pattern: string): string[] {
  const match = pattern.match(/\{([^{}]*)\}/);
  const options = match?.[1];
  if (!match || match.index === undefined || options === undefined) return [pattern];
  const before = pattern.slice(0, match.index);
  const after = pattern.slice(match.index + match[0].length);
  return options.split(",").flatMap((option) => expandBraces(`${before}${option}${after}`));
}

function globSource(pattern: string): string {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern.charAt(i);
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        const slashAfter = pattern[i + 2] === "/";
        source += slashAfter ? "(?:.*/)?" : ".*";
        i += slashAfter ? 2 : 1;
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return source;
}

export function matchesGlob(path: string, pattern: string): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "");
  let cleaned = pattern.trim().replace(/^\.\//, "");
  if (!cleaned) return false;
  if (cleaned.startsWith("/")) cleaned = cleaned.slice(1);
  else if (!cleaned.includes("/")) cleaned = `**/${cleaned}`;
  return expandBraces(cleaned).some((option) =>
    new RegExp(`^${globSource(option)}$`).test(normalized),
  );
}

export async function forEachLine(
  path: string,
  onLine: (line: string) => boolean | undefined,
): Promise<number> {
  const stream = createReadStream(path, { encoding: "utf8", highWaterMark: 256 * 1024 });
  let current = "";
  let skipping = false;
  let skippedLarge = 0;
  let stopped = false;
  const emit = (line: string) => {
    if (onLine(line.endsWith("\r") ? line.slice(0, -1) : line) === false) stopped = true;
  };
  try {
    for await (const chunk of stream as AsyncIterable<string>) {
      let start = 0;
      for (let i = 0; i < chunk.length && !stopped; i++) {
        if (chunk.charCodeAt(i) !== 10) continue;
        const piece = chunk.slice(start, i);
        if (skipping) skippedLarge += 1;
        else emit(current + piece);
        current = "";
        skipping = false;
        start = i + 1;
      }
      if (stopped) return skippedLarge;
      const rest = chunk.slice(start);
      if (skipping) continue;
      if (current.length + rest.length > MAX_LINE_CHARS) {
        skipping = true;
        current = "";
      } else {
        current += rest;
      }
    }
    if (skipping) skippedLarge += 1;
    else if (current) emit(current);
  } finally {
    stream.destroy();
  }
  return skippedLarge;
}

export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function mtimeMs(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}
