import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, test } from "node:test";
import type { GoalCandidate, GoalScope, Harness } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { loadHarness } from "../support/harness.ts";
import { repoRoot } from "../support/source.ts";

const MIGRATIONS = join(repoRoot, "tests/fixtures/upstream/codex/sqlite");
const STATUSES = ["active", "paused", "blocked", "usage_limited", "budget_limited", "complete"];
const TERMINAL = new Set(["budget_limited", "complete"]);

/** A terminal goal ends in Pi (complete only when Codex says so); a non-terminal one stays resumable. */
function expectedStatus(status: string): string {
  if (status === "complete") return "complete";
  if (TERMINAL.has(status)) return "cancelled";
  return status === "active" ? "active" : "paused";
}

function migrate(file: string, migrations: string): DatabaseSync {
  const db = new DatabaseSync(file);
  const dir = join(MIGRATIONS, migrations);
  for (const name of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, name), "utf8"));
  return db;
}

/** goals_1.sqlite and state_5.sqlite built from Codex's own migrations, one thread per objective. */
function buildDatabases(dir: string, cwd: string, objectives: { text: string; status: string }[]) {
  mkdirSync(dir, { recursive: true });
  const goals = migrate(join(dir, "goals_1.sqlite"), "goals_migrations");
  const state = migrate(join(dir, "state_5.sqlite"), "state_migrations");
  const insertThread = state.prepare(
    `INSERT INTO threads (id, rollout_path, created_at, updated_at, source, model_provider, cwd, title, sandbox_policy, approval_mode)
     VALUES (?, ?, 1, 1, 'cli', 'openai', ?, 't', 'workspace-write', 'on-request')`,
  );
  const insertGoal = goals.prepare(
    `INSERT INTO thread_goals (thread_id, goal_id, objective, status, time_used_seconds, created_at_ms, updated_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  objectives.forEach(({ text, status }, i) => {
    const thread = `thread-${text}`;
    insertThread.run(thread, join(dir, "sessions", `${thread}.jsonl`), cwd);
    insertGoal.run(
      thread,
      `goal-${text}`,
      text,
      status,
      60 + i,
      1_700_000_000_000,
      1_700_000_000_000 + i,
    );
  });
  goals.close();
  state.close();
}

const env = createTestEnv();
after(() => env.dispose());

const scope = (vars: Record<string, string | undefined>): GoalScope => ({
  sessionCwd: env.repo,
  homeDir: env.home,
  env: { ...process.env, ...vars },
  inScope: (path) => path === env.repo || (path?.startsWith(`${env.repo}${sep}`) ?? false),
});

describe("Codex goal import from upstream-shaped databases", () => {
  let codex: Harness;
  before(async () => {
    codex = await loadHarness("codex");
  });

  test("CX-22 CX-25: the terminal statuses budget_limited and complete import as ended goals, active as active, and the resumable rest as paused (oracle: state/goals_migrations/0001_thread_goals.sql CHECK list; state/src/model/thread_goal.rs:35-41 is_active, is_terminal)", async () => {
    const dir = join(env.root, "status-db");
    buildDatabases(
      dir,
      env.repo,
      STATUSES.map((status) => ({ text: `status-${status}`, status })),
    );
    const found = await codex.goals.find(scope({ CODEX_SQLITE_HOME: dir }));
    const byStatus = new Map<string, GoalCandidate>(found.map((g) => [g.providerStatus, g]));
    assert.deepEqual([...byStatus.keys()].sort(), [...STATUSES].sort());
    for (const status of STATUSES) {
      const goal = byStatus.get(status);
      assert.ok(goal);
      assert.equal(goal.harness, "codex");
      assert.equal(goal.objective, `status-${status}`);
      assert.equal(goal.status, expectedStatus(status), status);
      assert.equal(goal.threadId, `thread-status-${status}`);
      assert.equal(goal.goalId, `goal-status-${status}`);
      assert.equal(goal.cwd, env.repo);
      assert.equal(goal.heuristic, false);
    }
  });

  test("CX-31 CX-22: CODEX_SQLITE_HOME is trimmed and resolved against the session cwd, and replaces CODEX_HOME (oracle: core/src/config/mod.rs:304 resolve_sqlite_home_env, :4702)", async () => {
    buildDatabases(env.codexHome, env.repo, [{ text: "from-codex-home", status: "active" }]);
    buildDatabases(join(env.repo, "rel", "db"), env.repo, [{ text: "from-env", status: "active" }]);
    const viaEnv = await codex.goals.find(scope({ CODEX_SQLITE_HOME: "  rel/db  " }));
    assert.deepEqual(
      viaEnv.map((g) => g.objective),
      ["from-env"],
    );
    const viaHome = await codex.goals.find(scope({ CODEX_SQLITE_HOME: undefined }));
    assert.deepEqual(
      viaHome.map((g) => g.objective),
      ["from-codex-home"],
    );
  });

  test("CX-31 CX-22: the sqlite_home config key wins over CODEX_SQLITE_HOME (oracle: core/src/config/mod.rs:4702, cfg.sqlite_home.or(sqlite_home_env))", async () => {
    const configured = join(env.root, "configured-db");
    buildDatabases(configured, env.repo, [{ text: "from-config", status: "active" }]);
    buildDatabases(join(env.root, "env-db"), env.repo, [{ text: "from-env-db", status: "active" }]);
    env.write(join(env.codexHome, "config.toml"), `sqlite_home = ${JSON.stringify(configured)}\n`);
    const found = await codex.goals.find(scope({ CODEX_SQLITE_HOME: join(env.root, "env-db") }));
    assert.deepEqual(
      found.map((g) => g.objective),
      ["from-config"],
    );
  });
});
