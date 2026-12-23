import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { asNumber, asString, isFile } from "../../shared.js";
import { readSqlite } from "../common/sqlite.js";
import type { GoalCandidate, GoalImporter, GoalScope } from "../types.js";
import { codexHome, systemDir } from "./config.js";
import { GOALS, HOME } from "./profile.js";

const TOML_ESCAPES: Readonly<Record<string, string>> = {
  b: "\b",
  t: "\t",
  n: "\n",
  f: "\f",
  r: "\r",
  e: "\x1b",
  '"': '"',
  "\\": "\\",
};

/** A TOML string value as written on one line, without a trailing comment. */
function tomlString(raw: string): string | undefined {
  const literal = /^'([^']*)'\s*(?:#.*)?$/.exec(raw);
  if (literal) return literal[1];
  const basic = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(raw);
  if (!basic) return undefined;
  return (basic[1] ?? "").replace(
    /\\(u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|.)/g,
    (_match, code: string) =>
      code.length > 1
        ? String.fromCodePoint(Number.parseInt(code.slice(1), 16))
        : (TOML_ESCAPES[code] ?? code),
  );
}

const KEY = GOALS.homeKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const HOME_KEY = new RegExp(`^(?:${KEY}|"${KEY}"|'${KEY}')\\s*=\\s*(.+)$`);

/**
 * The top-level `sqlite_home` string of a config.toml, read without a TOML parser (goal import
 * receives none): the key before the first table header, as a one-line string.
 */
function configuredHome(path: string): string | undefined {
  if (!isFile(path)) return undefined;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) return undefined;
    const match = HOME_KEY.exec(trimmed);
    if (match?.[1]) return tomlString(match[1].trim());
  }
  return undefined;
}

/** Codex's sqlite home: the `sqlite_home` config key, else `$CODEX_SQLITE_HOME` (trimmed, resolved against cwd), else CODEX_HOME. */
export function sqliteHome(scope: GoalScope): string | undefined {
  const home = codexHome({ env: scope.env, homeDir: scope.homeDir, cwd: scope.sessionCwd });
  if (!home.usable) return undefined;
  const layers = [
    {
      dir: systemDir({ env: scope.env, platform: process.platform }),
      value: undefined as string | undefined,
    },
    { dir: home.path, value: undefined as string | undefined },
  ].map((layer) => ({ ...layer, value: configuredHome(join(layer.dir, HOME.configFile)) }));
  const configured = layers.filter((layer) => layer.value !== undefined).at(-1);
  if (configured?.value !== undefined)
    return isAbsolute(configured.value)
      ? configured.value
      : resolve(configured.dir, configured.value);
  const fromEnv = scope.env[GOALS.homeEnv]?.trim();
  if (fromEnv) return resolve(scope.sessionCwd, fromEnv);
  return home.path;
}

interface GoalRow {
  threadId: string;
  goalId: string;
  objective: string;
  status: string;
  usedSeconds: number | undefined;
  updatedMs: number;
}

/** Goals from goals_1.sqlite joined to their threads in state_5.sqlite, read-only; unreadable files give none. */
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
