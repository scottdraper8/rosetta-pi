import { homedir } from "node:os";
import type { GoalCandidate, GoalScope, Harness } from "../harnesses/types.js";
import { errorMessage, gitRoot, isWithin, realOrResolved } from "../shared.js";
import type { GoalStatus } from "./store.js";

/** A candidate belongs to the session when it ran in the same repository, or in the same folder outside one. */
export function inSessionScope(candidateCwd: string | undefined, sessionCwd: string): boolean {
  if (!candidateCwd) return false;
  const candidate = realOrResolved(candidateCwd);
  const repo = gitRoot(sessionCwd);
  if (repo) return isWithin(repo, candidate) && gitRoot(candidate) === repo;
  return candidate === realOrResolved(sessionCwd);
}

/** Pi has no goal state for an unknown provider status, so it is paused with the provider status shown. */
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
