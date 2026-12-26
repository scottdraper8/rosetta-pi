import { join, resolve } from "node:path";
import { asNumber, asString, isFile } from "../../shared.js";
import { readSqlite } from "../common/sqlite.js";
import type { GoalCandidate, GoalImporter, GoalScope } from "../types.js";
import { configStack, enabledLayers } from "./config.js";
import { GOALS } from "./profile.js";

/** Codex's AbsolutePathBuf: `~` and `~/...` name the home folder, anything else resolves against `base`. */
function absolutePath(raw: string, base: string, home: string): string {
  if (raw === "~") return home;
  const windows = process.platform === "win32";
  const homeRelative = raw.startsWith("~/") || (windows && raw.startsWith("~\\"));
  if (!homeRelative) return resolve(base, raw);
  return resolve(home, raw.slice(2).replace(windows ? /^[/\\]+/ : /^\/+/, ""));
}

export function sqliteHome(scope: GoalScope): string | undefined {
  const stack = configStack({
    cwd: scope.sessionCwd,
    homeDir: scope.homeDir,
    env: scope.env,
    platform: process.platform,
    parse: scope.parse,
  });
  if (!stack.home.usable) return undefined;
  const configured = enabledLayers(stack)
    .flatMap((layer) => {
      const value = layer.config[GOALS.homeKey];
      return typeof value === "string" ? [{ folder: layer.folder, value }] : [];
    })
    .at(-1);
  if (configured) return absolutePath(configured.value, configured.folder, scope.homeDir);
  const fromEnv = scope.env[GOALS.homeEnv]?.trim();
  if (fromEnv) return absolutePath(fromEnv, scope.sessionCwd, scope.homeDir);
  return stack.home.path;
}

interface GoalRow {
  threadId: string;
  goalId: string;
  objective: string;
  status: string;
  usedSeconds: number | undefined;
  updatedMs: number;
}

async function find(scope: GoalScope): Promise<readonly GoalCandidate[]> {
  const dir = sqliteHome(scope);
  if (!dir) return [];
  const goalsPath = join(dir, GOALS.goalsFile);
  const statePath = join(dir, GOALS.stateFile);
  if (!isFile(goalsPath) || !isFile(statePath)) return [];
  const goals = await readSqlite(goalsPath, (db) =>
    db
      .all(
        "SELECT thread_id, goal_id, objective, status, time_used_seconds, updated_at_ms FROM thread_goals",
      )
      .flatMap((row): GoalRow[] => {
        const threadId = asString(row.thread_id);
        const objective = asString(row.objective);
        const status = asString(row.status);
        if (!threadId || objective === undefined || !status) return [];
        return [
          {
            threadId,
            goalId: asString(row.goal_id) ?? "",
            objective,
            status,
            usedSeconds: asNumber(row.time_used_seconds),
            updatedMs: asNumber(row.updated_at_ms) ?? 0,
          },
        ];
      }),
  );
  if (!goals.ok || goals.value.length === 0) return [];
  const threads = await readSqlite(statePath, (db) => {
    const found = new Map<string, { cwd: string | undefined; rollout: string | undefined }>();
    for (const goal of goals.value) {
      const row = db.get("SELECT cwd, rollout_path FROM threads WHERE id = ?", goal.threadId);
      if (row)
        found.set(goal.threadId, { cwd: asString(row.cwd), rollout: asString(row.rollout_path) });
    }
    return found;
  });
  if (!threads.ok) return [];
  return goals.value.flatMap((goal): GoalCandidate[] => {
    const thread = threads.value.get(goal.threadId);
    if (!scope.inScope(thread?.cwd)) return [];
    return [
      {
        harness: "codex",
        objective: goal.objective,
        providerStatus: goal.status,
        status: Object.hasOwn(GOALS.statuses, goal.status)
          ? (GOALS.statuses[goal.status] ?? "unknown")
          : "unknown",
        usedSeconds: goal.usedSeconds,
        timeIsEstimate: false,
        heuristic: false,
        cwd: thread?.cwd,
        updatedMs: goal.updatedMs,
        threadId: goal.threadId,
        goalId: goal.goalId || undefined,
        transcriptPath: thread?.rollout,
      },
    ];
  });
}

export const codexGoals: GoalImporter = { find };
