import assert from "node:assert/strict";
import { join, sep } from "node:path";
import { after, before, describe, test } from "node:test";
import type { GoalScope, Harness } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

const scope: GoalScope = {
  sessionCwd: env.repo,
  homeDir: env.home,
  env: { ...process.env },
  inScope: (path) => path === env.repo || (path?.startsWith(`${env.repo}${sep}`) ?? false),
};

/** A transcript in Claude Code's project folder for the repository: a `/goal`, then `later` records. */
function transcript(sessionId: string, objective: string, later: string[]) {
  const dir = join(env.home, ".claude", "projects", env.repo.replace(/[^A-Za-z0-9]/g, "-"));
  const record = (minute: number, fields: Record<string, unknown>) =>
    JSON.stringify({
      cwd: env.repo,
      sessionId,
      timestamp: `2026-12-23T10:${String(minute).padStart(2, "0")}:00.000Z`,
      ...fields,
    });
  const lines = [
    record(0, {
      type: "user",
      message: {
        role: "user",
        content: `<command-name>/goal</command-name>\n<command-args>${objective}</command-args>`,
      },
    }),
    ...later.map((content, i) => record(i + 1, { type: "system", content })),
  ];
  env.write(join(dir, `${sessionId}.jsonl`), `${lines.join("\n")}\n`);
}

describe("Claude goal import from transcripts", () => {
  let claude: Harness;
  before(async () => {
    claude = await loadHarness("claude");
  });

  test("CC-48: a goal that ended by its own stop rule imports as ended without being complete (oracle: Claude /goal docs, How evaluation works and When a goal ends at a limit in its condition; Claude Code 2.1.357 string 'Goal ended by its own stop rule')", async () => {
    const limited = "all tests pass or stop after 20 turns";
    const open = "the changelog lists every merged PR";
    transcript("limited", limited, ["Goal ended by its own stop rule"]);
    transcript("open", open, []);
    const found = await claude.goals.find(scope);
    const of = (objective: string) => found.find((goal) => goal.objective === objective);
    assert.equal(
      of(open)?.status,
      "unknown",
      "control: a goal with no outcome record is not ended",
    );
    const goal = of(limited);
    assert.ok(goal, "precondition: the stop-rule transcript was read");
    assert.equal(goal.status, "cancelled");
  });
});
