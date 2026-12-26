import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, test } from "node:test";
import type { GoalCandidate, GoalScope, Harness } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { loadHarness, parsers } from "../support/harness.ts";
import { repoRoot } from "../support/source.ts";

const MIGRATIONS = join(repoRoot, "tests/fixtures/upstream/codex/sqlite");
const STATUSES = ["active", "paused", "blocked", "usage_limited", "budget_limited", "complete"];
const TERMINAL = new Set(["budget_limited", "complete"]);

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
  parse: parsers,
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

  test("CX-22 CX-31: a trusted project layer's sqlite_home, resolved against its .codex folder, wins over the user layer's, and an untrusted project's is ignored (oracle: config/src/loader/mod.rs:1970-1974 resolve_layer_paths against the project .codex folder; core/src/config/mod.rs:4707 cfg.sqlite_home)", async () => {
    const userDb = join(env.root, "user-layer-db");
    buildDatabases(userDb, env.repo, [{ text: "from-user-layer", status: "active" }]);
    buildDatabases(join(env.repo, ".codex", "db"), env.repo, [
      { text: "from-project-layer", status: "active" },
    ]);
    env.write(join(env.repo, ".codex", "config.toml"), 'sqlite_home = "db"\n');
    const user = (trust: string) =>
      env.write(
        join(env.codexHome, "config.toml"),
        `sqlite_home = ${JSON.stringify(userDb)}\n[projects.${JSON.stringify(env.repo)}]\ntrust_level = "${trust}"\n`,
      );
    try {
      user("trusted");
      const trusted = await codex.goals.find(scope({ CODEX_SQLITE_HOME: undefined }));
      assert.deepEqual(
        trusted.map((g) => g.objective),
        ["from-project-layer"],
      );
      user("untrusted");
      const untrusted = await codex.goals.find(scope({ CODEX_SQLITE_HOME: undefined }));
      assert.deepEqual(
        untrusted.map((g) => g.objective),
        ["from-user-layer"],
        "control: an untrusted project layer is disabled",
      );
    } finally {
      rmSync(join(env.repo, ".codex"), { recursive: true, force: true });
      env.write(join(env.codexHome, "config.toml"), "");
    }
  });

  test("CX-22: a sqlite_home that starts with ~/ is under the home folder (oracle: utils/absolute-path/src/lib.rs:28-44 maybe_expand_home_directory)", async () => {
    buildDatabases(join(env.home, "tilde-db"), env.repo, [
      { text: "from-tilde", status: "active" },
    ]);
    env.write(join(env.codexHome, "config.toml"), 'sqlite_home = "~/tilde-db"\n');
    try {
      const found = await codex.goals.find(scope({ CODEX_SQLITE_HOME: undefined }));
      assert.deepEqual(
        found.map((g) => g.objective),
        ["from-tilde"],
      );
    } finally {
      env.write(join(env.codexHome, "config.toml"), "");
    }
  });

  test("CX-24: a goal committed to a WAL database whose writer still holds it open, not yet checkpointed, is read (reason: Codex keeps its state databases open in WAL mode, codex-rs/state/src/sqlite.rs:2, and whether node:sqlite read-only connections see such rows is Node behaviour Codex's sources cannot settle)", async () => {
    const dir = join(env.root, "wal-db");
    buildDatabases(dir, env.repo, []);
    const writer = new DatabaseSync(join(dir, "goals_1.sqlite"));
    try {
      assert.equal(writer.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode, "wal");
      writer.exec("PRAGMA wal_autocheckpoint = 0");
      const state = new DatabaseSync(join(dir, "state_5.sqlite"));
      state
        .prepare(
          `INSERT INTO threads (id, rollout_path, created_at, updated_at, source, model_provider, cwd, title, sandbox_policy, approval_mode)
           VALUES ('thread-wal', 'r.jsonl', 1, 1, 'cli', 'openai', ?, 't', 'workspace-write', 'on-request')`,
        )
        .run(env.repo);
      state.close();
      writer
        .prepare(
          `INSERT INTO thread_goals (thread_id, goal_id, objective, status, time_used_seconds, created_at_ms, updated_at_ms)
           VALUES ('thread-wal', 'goal-wal', 'from-wal', 'active', 1, 1, 1)`,
        )
        .run();
      assert.ok(
        statSync(join(dir, "goals_1.sqlite-wal")).size > 0,
        "precondition: the row is only in the write-ahead log",
      );
      const found = await codex.goals.find(scope({ CODEX_SQLITE_HOME: dir }));
      assert.deepEqual(
        found.map((g) => g.objective),
        ["from-wal"],
      );
    } finally {
      writer.close();
    }
  });
});
