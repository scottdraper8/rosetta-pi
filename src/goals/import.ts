import { homedir } from "node:os";
import type { GoalCandidate, GoalScope, Harness } from "../harnesses/types.js";
import { parsers } from "../parse.js";
import { errorMessage, gitRoot, isWithin, realOrResolved } from "../shared.js";
import { type Goal, type GoalStatus, goalExists, label, readGoal } from "./store.js";

export function inSessionScope(candidateCwd: string | undefined, sessionCwd: string): boolean {
  if (!candidateCwd) return false;
  const candidate = realOrResolved(candidateCwd);
  const repo = gitRoot(sessionCwd);
  if (repo) return isWithin(repo, candidate) && gitRoot(candidate) === repo;
  return candidate === realOrResolved(sessionCwd);
}

export function readPiGoal(sourceSessionId: string, sessionCwd: string): Goal {
  const named = `The goal in Pi session ${sourceSessionId}`;
  if (!goalExists(sourceSessionId))
    throw new Error(`No Pi goal was found for session ${sourceSessionId}.`);
  const source = readGoal(sourceSessionId);
  if (!source) throw new Error(`${named} has a malformed record and was not imported.`);
  if (!inSessionScope(source.cwd, sessionCwd))
    throw new Error(
      `${named} was set in ${source.cwd}, which is not in this session's repository or working directory.`,
    );
  if (source.status === "active")
    throw new Error(
      `${named} is active. Pause it in that session first; reopening a closed session also pauses it.`,
    );
  if (source.status !== "paused")
    throw new Error(`${named} is ${label(source.status)}; only a paused goal can be imported.`);
  return source;
}

export function importedStatus(candidate: GoalCandidate): GoalStatus {
  return candidate.status === "unknown" || candidate.status === "active"
    ? "paused"
    : candidate.status;
}

export async function findGoalCandidates(
  harnesses: readonly Harness[],
  sessionCwd: string,
): Promise<{ candidates: GoalCandidate[]; failures: string[] }> {
  const scope: GoalScope = {
    sessionCwd,
    homeDir: homedir(),
    env: { ...process.env },
    parse: parsers,
    inScope: (path) => inSessionScope(path, sessionCwd),
  };
  const candidates: GoalCandidate[] = [];
  const failures: string[] = [];
  for (const harness of harnesses) {
    try {
      candidates.push(...(await harness.goals.find(scope)));
    } catch (error) {
      failures.push(`${harness.label}: ${errorMessage(error)}`);
    }
  }
  candidates.sort((a, b) => b.updatedMs - a.updatedMs);
  return { candidates, failures };
}
