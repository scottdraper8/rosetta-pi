import { readdirSync } from "node:fs";
import { join } from "node:path";
import { asNumber, asRecord, asString, isFile, mtimeMs, readJson } from "../../shared.js";
import type { GoalCandidate, GoalImporter, GoalScope } from "../types.js";
import { homePath } from "./paths.js";
import { GOALS } from "./profile.js";

function children(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(dir, entry.name));
  } catch {
    return [];
  }
}

/** One session's goal, matched by the cwd its summary records rather than by its folder's name. */
export function readGrokGoal(sessionDir: string, scope: GoalScope): GoalCandidate | undefined {
  const statePath = join(sessionDir, GOALS.stateFile);
  const state = asRecord(readJson(statePath));
  if (!state) return undefined;
  const summary = asRecord(readJson(join(sessionDir, GOALS.summaryFile)));
  const cwd = asString(asRecord(summary?.info)?.cwd);
  if (!scope.inScope(cwd)) return undefined;
  const objective = asString(state.objective);
  if (!objective) return undefined;
  const providerStatus = asString(state.status) ?? "";
  const elapsed = asNumber(state.elapsed_ms);
  const transcript = join(sessionDir, GOALS.transcript);
  return {
    harness: "grok",
    objective,
    providerStatus,
    status: GOALS.statuses[providerStatus] ?? "unknown",
    usedSeconds: elapsed === undefined ? undefined : elapsed / 1000,
    timeIsEstimate: false,
    heuristic: false,
    cwd,
    updatedMs: mtimeMs(statePath),
    threadId: sessionDir.split(/[\\/]/).pop(),
    goalId: asString(state.goal_id),
    transcriptPath: isFile(transcript) ? transcript : sessionDir,
  };
}

export const grokGoals: GoalImporter = {
  async find(scope) {
    const sessions = join(homePath(scope), GOALS.sessionsDir);
    const candidates: GoalCandidate[] = [];
    for (const project of children(sessions))
      for (const session of children(project)) {
        try {
          const goal = readGrokGoal(session, scope);
          if (goal) candidates.push(goal);
        } catch {}
      }
    return candidates.sort((a, b) => b.updatedMs - a.updatedMs);
  },
};
