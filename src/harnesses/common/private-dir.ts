import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dirs = new Map<string, string>();

function removeAll(): void {
  for (const dir of dirs.values()) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
  dirs.clear();
}

/**
 * One folder per prefix and session, made with mkdtemp so it is private to the user and nothing
 * planted in a shared temp directory is used, and removed when the process exits.
 */
export function privateSessionDir(prefix: string, sessionId: string): string | undefined {
  const key = `${prefix}\0${sessionId}`;
  const known = dirs.get(key);
  if (known !== undefined) return known;
  try {
    const dir = mkdtempSync(join(tmpdir(), `${prefix}-`));
    if (dirs.size === 0) process.once("exit", removeAll);
    dirs.set(key, dir);
    return dir;
  } catch {
    return undefined;
  }
}
