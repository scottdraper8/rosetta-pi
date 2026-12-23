import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

export const MAX_LINE_CHARS = 1_500_000;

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

/** Nearest ancestor of the real path of `cwd` (inclusive) that contains a `.git` entry. */
export function gitRoot(cwd: string): string | undefined {
  let directory = realOrResolved(cwd);
  for (;;) {
    if (existsSync(join(directory, ".git"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

export function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function previewLine(text: string, max = 80): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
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

export function readText(path: string): string | undefined {
  try {
    const text = readFileSync(path, "utf8")
      .replace(/^\uFEFF/, "")
      .trim();
    return text || undefined;
  } catch {
    return undefined;
  }
}

export function readJson(path: string): unknown {
  const text = readText(path);
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function normalizeText(text: string): string {
  return text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function contentKey(text: string): string {
  return createHash("sha256").update(normalizeText(text)).digest("hex");
}

export function displayPath(path: string): string {
  const rel = relative(homedir(), path);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? join("~", rel) : path;
}
