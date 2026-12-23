import { readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { asRecord, asString, forEachLine, isDirectory, realOrResolved } from "../../shared.js";
import type { GoalCandidate, GoalImporter, GoalScope, ImportedGoalStatus } from "../types.js";
import { GOALS, HOME } from "./profile.js";
import { claudeHome, repoRoot } from "./settings.js";

/** A project folder name: every character that is not a letter or digit becomes `-`. */
export function claudeProjectKey(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, "-");
}

/**
 * Whether a project folder can hold this scope's transcripts: the scope's key or a key below it.
 * Keys past the length limit end in an undocumented hash, so only their first part is compared.
 */
function keyMatches(name: string, key: string): boolean {
  if (key.length > GOALS.keyLimit) return name.startsWith(key.slice(0, GOALS.keyLimit));
  return name === key || name.startsWith(`${key}-`);
}

function projectDirs(scope: GoalScope): string[] {
  const home = claudeHome(scope);
  const root = join(home.path, GOALS.projectsDir);
  const named = scope.env[GOALS.projectDirNameEnv];
  if (named && scope.env[HOME.variable]) {
    const dir = join(root, named);
    return isDirectory(dir) ? [dir] : [];
  }
  if (!isDirectory(root)) return [];
  const cwd = realOrResolved(scope.sessionCwd);
  const key = claudeProjectKey(repoRoot(cwd) ?? cwd);
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && keyMatches(entry.name, key))
      .map((entry) => join(root, entry.name));
  } catch {
    return [];
  }
}

function slashCommand(text: string): { name: string; args: string } | undefined {
  const name = /<command-name>\s*\/?([^<\s]+)\s*<\/command-name>/.exec(text)?.[1];
  if (!name) return undefined;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? "";
  return { name, args: args.trim() };
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block) => asString(asRecord(block)?.text) ?? "").join("\n");
}

const CLEAR = new Set<string>(GOALS.clearAliases);

/** The last `/goal` set in one transcript, and what later records say about it. Never throws on odd records. */
export async function readClaudeGoal(
  path: string,
): Promise<Omit<GoalCandidate, "harness"> | undefined> {
  let cwd: string | undefined;
  let objective: string | undefined;
  let setAt: number | undefined;
  let lastAt: number | undefined;
  let status: ImportedGoalStatus = "unknown";
  let providerStatus = "set";
  let sessionId: string | undefined;
  await forEachLine(path, (line) => {
    if (!line) return undefined;
    const stamp = /"timestamp"\s*:\s*"([^"]+)"/.exec(line)?.[1];
    const stampMs = stamp ? Date.parse(stamp) : Number.NaN;
    if (Number.isFinite(stampMs)) lastAt = stampMs;
    if (!/goal|command-name/i.test(line)) return undefined;
    let record: Record<string, unknown> | undefined;
    try {
      record = asRecord(JSON.parse(line));
    } catch {
      return undefined;
    }
    if (!record) return undefined;
    cwd = asString(record.cwd) ?? cwd;
    sessionId = asString(record.sessionId) ?? sessionId;
    const type = asString(record.type);
    if (type === "user") {
      const command = slashCommand(messageText(asRecord(record.message)?.content));
      if (!command) return undefined;
      if (command.name === GOALS.clearCommand) {
        if (objective && status === "unknown") {
          status = "cancelled";
          providerStatus = "cleared by /clear";
        }
        return undefined;
      }
      if (command.name !== GOALS.command || !command.args) return undefined;
      if (CLEAR.has(command.args.toLowerCase())) {
        if (objective && status === "unknown") {
          status = "cancelled";
          providerStatus = "cleared";
        }
        return undefined;
      }
      objective = command.args;
      setAt = Number.isFinite(stampMs) ? stampMs : undefined;
      status = "unknown";
      providerStatus = "set";
      return undefined;
    }
    if (!objective || status !== "unknown" || type === "assistant") return undefined;
    if (line.includes(GOALS.stopRuleText)) {
      status = "cancelled";
      providerStatus = "ended by its own stop rule";
    } else if (line.includes(GOALS.achievedText)) {
      status = "complete";
      providerStatus = "achieved";
    } else if (line.includes(GOALS.failedText)) {
      status = "cancelled";
      providerStatus = "failed";
    }
    return undefined;
  });
  if (!objective) return undefined;
  return {
    objective,
    providerStatus,
    status,
    usedSeconds:
      setAt !== undefined && lastAt !== undefined && lastAt > setAt
        ? (lastAt - setAt) / 1000
        : undefined,
    timeIsEstimate: true,
    heuristic: true,
    cwd,
    updatedMs: lastAt ?? 0,
    threadId: sessionId ?? basename(path, ".jsonl"),
    goalId: undefined,
    transcriptPath: path,
  };
}

/** Goals from the newest Claude Code transcripts of this repository (or folder). */
export const claudeGoals: GoalImporter = {
  async find(scope) {
    const files: Array<{ path: string; mtime: number }> = [];
    for (const dir of projectDirs(scope)) {
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of entries) {
        if (!name.endsWith(".jsonl")) continue;
        const path = join(dir, name);
        try {
          const stats = statSync(path);
          if (stats.isFile()) files.push({ path, mtime: stats.mtimeMs });
        } catch {}
      }
    }
    files.sort((a, b) => b.mtime - a.mtime);
    const candidates: GoalCandidate[] = [];
    for (const file of files.slice(0, GOALS.scanLimit)) {
      try {
        const goal = await readClaudeGoal(file.path);
        if (goal && scope.inScope(goal.cwd))
          candidates.push({ harness: "claude", ...goal, updatedMs: goal.updatedMs || file.mtime });
      } catch {}
    }
    return candidates;
  },
};
