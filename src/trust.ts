import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentDir, piTrustStore } from "./pi.js";
import { asRecord, errorMessage, gitRoot, realOrResolved } from "./shared.js";

export type TrustState = "trusted" | "untrusted" | "undecided";

export interface TrustDecision {
  state: TrustState;
  source: "pi" | "rosetta" | undefined;
  key: string;
  problem: string | undefined;
}

export function trustKey(cwd: string): string {
  return gitRoot(cwd) ?? realOrResolved(cwd);
}

function storePath(): string {
  return join(agentDir(), "rosetta", "trust.json");
}

function readStore(): Record<string, unknown> {
  try {
    return asRecord(JSON.parse(readFileSync(storePath(), "utf8"))) ?? {};
  } catch {
    return {};
  }
}

/**
 * Rosetta's trust decision for project hooks, skills and commands: Pi's saved decision first, then
 * rosetta's own stored answer. Pi's `isProjectTrusted()` is never consulted, because Pi trusts
 * folders that hold no Pi project files without asking.
 */
export function readTrust(cwd: string): TrustDecision {
  const key = trustKey(cwd);
  let problem: string | undefined;
  try {
    const saved = piTrustStore()?.get(cwd);
    if (saved === true || saved === false)
      return { state: saved ? "trusted" : "untrusted", source: "pi", key, problem };
  } catch (error) {
    problem = `Pi's trust store could not be read: ${errorMessage(error)}`;
  }
  const entry = asRecord(readStore()[key]);
  if (typeof entry?.trusted === "boolean")
    return { state: entry.trusted ? "trusted" : "untrusted", source: "rosetta", key, problem };
  return { state: "undecided", source: undefined, key, problem };
}

export function saveTrust(cwd: string, trusted: boolean): void {
  const path = storePath();
  const store = readStore();
  store[trustKey(cwd)] = { trusted, decidedAt: new Date().toISOString() };
  mkdirSync(join(agentDir(), "rosetta"), { recursive: true, mode: 0o700 });
  const temp = `${path}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
  writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

export function hostHasTrustStore(): boolean {
  try {
    return piTrustStore() !== undefined;
  } catch {
    return true;
  }
}
