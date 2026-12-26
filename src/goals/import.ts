import { homedir } from "node:os";
import type { GoalCandidate, GoalScope, Harness } from "../harnesses/types.js";
import { parsers } from "../parse.js";
import { errorMessage, gitRoot, isWithin, realOrResolved } from "../shared.js";
import type { GoalStatus } from "./store.js";

export function inSessionScope(candidateCwd: string | undefined, sessionCwd: string): boolean {
  if (!candidateCwd) return false;
  const candidate = realOrResolved(candidateCwd);
  const repo = gitRoot(sessionCwd);
  if (repo) return isWithin(repo, candidate) && gitRoot(candidate) === repo;
  return candidate === realOrResolved(sessionCwd);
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
