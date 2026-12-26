import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import type { FileAccess } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

const access = (overrides: Partial<FileAccess>): FileAccess => ({
  toolName: "read",
  input: { path: "big/file.ts" },
  output: "file\n",
  resolvePath: (raw) => resolve(env.repo, raw),
  contextWindow: 200_000,
  model: "claude-sonnet-4-5",
  ...overrides,
});

const BIG = `big-start${"x".repeat(250_000)}big-end\n`;
env.write(join(env.repo, "big", "CLAUDE.md"), BIG);
env.write(join(env.repo, "big", "file.ts"), "file\n");

async function shown(overrides: Partial<FileAccess>): Promise<string> {
  const claude = await loadHarness("claude");
  const rule = claude
    .rulesOnAccess(discoveryContext(env), access(overrides))
    .items.find((item) => item.body.startsWith("big-start"));
  assert.ok(rule, "precondition: the subdirectory CLAUDE.md loads on access");
  return rule.body;
}

const kept = (body: string) => body.length - body.replace(/^big-startx*/, "").length;

test("CC-4: an on-demand file is cut at 40,000 characters with a 200K window, and at 1M at 200,000 on Claude Opus 4.6 and Sonnet 4.6 and 150,000 on later models (oracle: Claude memory docs, Claude ignores the end of my subdirectory CLAUDE.md)", async () => {
  assert.equal(kept(await shown({})), 40_000);
  const million = { contextWindow: 1_000_000 };
  assert.equal(kept(await shown({ ...million, model: "claude-opus-4-6" })), 200_000);
  assert.equal(kept(await shown({ ...million, model: "claude-sonnet-4-6" })), 200_000);
  assert.equal(kept(await shown({ ...million, model: "claude-opus-4-7" })), 150_000);
});

test("CC-4: a paths rule attached when a matching file is read is cut to the same limit (oracle: Claude memory docs, the limit applies to path-scoped rules in .claude/rules)", async () => {
  const claude = await loadHarness("claude");
  env.write(
    join(env.repo, ".claude", "rules", "ts.md"),
    `---\npaths: "**/*.ts"\n---\nrule-start${"r".repeat(45_000)}rule-end\n`,
  );
  const rule = claude
    .rulesOnAccess(discoveryContext(env), access({}))
    .items.find((item) => item.body.startsWith("rule-start"));
  assert.ok(rule, "the paths rule is attached on read");
  assert.doesNotMatch(rule.body, /rule-end/);
  assert.match(rule.body, /Read the file for the rest/);
});

test("CC-4: a single-file Bash view counts only when it prints some of the file's text, as the read-before-edit check counts it (oracle: Claude tools reference, Edit tool behavior)", async () => {
  const claude = await loadHarness("claude");
  const bash = (command: string, output: string) =>
    claude
      .rulesOnAccess(
        discoveryContext(env),
        access({ toolName: "bash", input: { command }, output }),
      )
      .items.some((item) => item.body.startsWith("big-start"));
  assert.equal(
    bash("grep -l file big/file.ts", "big/file.ts\n"),
    false,
    "a file name that is not the file's text loads nothing",
  );
  assert.equal(
    bash("grep file big/file.ts", "file\n"),
    true,
    "control: a line of the file loads it",
  );
});
