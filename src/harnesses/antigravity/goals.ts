import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { isDirectory, isFile, isWithin, realOrResolved } from "../../shared.js";
import type { GoalCandidate, GoalImporter, GoalScope } from "../types.js";
import { antigravityHome, repoRoot } from "./paths.js";
import { GOALS } from "./profile.js";

/** Conversation folders `<app_data_dir>/brain/<conversationId>` of the App, CLI and IDE. */
export function brainDirs(scope: Pick<GoalScope, "homeDir">): string[] {
  const home = antigravityHome(scope).path;
  const dirs: string[] = [];
  for (const app of GOALS.appDataDirs) {
    const root = join(home, app, GOALS.brainDir);
    if (!isDirectory(root)) continue;
    try {
      for (const entry of readdirSync(root, { withFileTypes: true }))
        if (entry.isDirectory()) dirs.push(join(root, entry.name));
    } catch {}
  }
  return dirs;
}

function readIfFile(path: string): string {
  try {
    return isFile(path) ? readFileSync(path, "utf8") : "";
  } catch {
    return "";
  }
}

/** Whether the artifacts mention an absolute path inside the session's repository (rosetta's heuristic). */
function referencesScope(text: string, root: string, scope: GoalScope): boolean {
  for (const match of text.matchAll(/(?:file:\/\/\/?)?((?:[A-Za-z]:)?[\\/][^\s)"'\]>`]+)/g)) {
    let path = match[1];
    if (path === undefined) continue;
    try {
      path = decodeURI(path);
    } catch {
      continue;
    }
    if (isWithin(root, path) && scope.inScope(path)) return true;
  }
  return false;
}

function firstHeading(markdown: string): string | undefined {
  const heading = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim();
  if (heading) return heading;
  return markdown
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("---"));
}

function candidate(dir: string, root: string, scope: GoalScope): GoalCandidate | undefined {
  const plan = readIfFile(join(dir, GOALS.planFile));
  const task = readIfFile(join(dir, GOALS.taskFile));
  if (!plan && !task) return undefined;
  let metadata = "";
  try {
    for (const name of readdirSync(dir))
      if (name.endsWith(GOALS.metadataSuffix)) metadata += readIfFile(join(dir, name));
  } catch {}
  if (!referencesScope(`${plan}\n${task}\n${metadata}`, root, scope)) return undefined;
  const objective = firstHeading(plan) ?? firstHeading(task);
  if (!objective) return undefined;
  const done = (task.match(/^\s*[-*]\s+\[[xX]\]/gm) ?? []).length;
  const open = (task.match(/^\s*[-*]\s+\[[ /]\]/gm) ?? []).length;
  const total = done + open;
  const times = [GOALS.planFile, GOALS.taskFile]
    .map((name) => join(dir, name))
    .filter(isFile)
    .map((path) => statSync(path));
  const started = Math.min(...times.map((stat) => stat.birthtimeMs || stat.mtimeMs));
  const updated = Math.max(...times.map((stat) => stat.mtimeMs));
  return {
    harness: "antigravity",
    objective,
    providerStatus: total > 0 ? `${done}/${total} tasks done` : "plan only",
    status: total > 0 && open === 0 ? "complete" : "paused",
    usedSeconds:
      Number.isFinite(started) && updated > started ? (updated - started) / 1000 : undefined,
    timeIsEstimate: true,
    heuristic: true,
    cwd: root,
    updatedMs: updated,
    threadId: basename(dir),
    goalId: undefined,
    transcriptPath: dir,
  };
}

/**
 * Antigravity keeps /goal state in its conversation database; rosetta infers a goal from a
 * conversation's implementation_plan.md and task.md when they mention a path in this repository.
 */
export const antigravityGoals: GoalImporter = {
  async find(scope) {
    const cwd = realOrResolved(scope.sessionCwd);
    const root = repoRoot(cwd) ?? cwd;
    return brainDirs(scope)
      .flatMap((dir) => candidate(dir, root, scope) ?? [])
      .sort((a, b) => b.updatedMs - a.updatedMs);
  },
};
