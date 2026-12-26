import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());
const systemRoot = join(env.root, "system");
const managed = join(systemRoot, "etc", "claude-code");
const ctx = () => discoveryContext(env, { platform: "linux", systemRoot });

test("CC-2: the managed CLAUDE.md and managed claudeMd load before the user CLAUDE.md, and claudeMdExcludes cannot exclude them (oracle: Claude memory docs, Deploy organization-wide CLAUDE.md)", async () => {
  const claude = await loadHarness("claude");
  const file = env.write(join(managed, "CLAUDE.md"), "managed-memory-marker\n");
  env.write(
    join(managed, "managed-settings.json"),
    JSON.stringify({ claudeMd: "inline-managed-marker", claudeMdExcludes: [file] }),
  );
  env.write(join(env.home, ".claude", "CLAUDE.md"), "user-memory-marker\n");
  const rules = claude.rules(ctx()).items;
  const at = (marker: string) => rules.findIndex((rule) => rule.body.includes(marker));
  assert.ok(at("managed-memory-marker") >= 0, "the managed file loads despite the exclusion");
  assert.ok(at("inline-managed-marker") >= 0, "managed claudeMd loads");
  assert.ok(at("managed-memory-marker") < at("user-memory-marker"));
  assert.ok(at("inline-managed-marker") < at("user-memory-marker"));
  assert.equal(rules[at("managed-memory-marker")]?.scope, "managed");
  env.write(join(env.repo, ".claude", "settings.json"), JSON.stringify({ claudeMd: "project-x" }));
  assert.ok(
    claude.rules(ctx()).items.every((rule) => !rule.body.includes("project-x")),
    "control: claudeMd in project settings has no effect",
  );
});

test("CC-9: skills in .claude/skills of the managed settings directory load first, ahead of personal and project skills (oracle: Claude skills docs, Choose where skills load, Enterprise; Resolve skills that share a name)", async () => {
  const claude = await loadHarness("claude");
  env.write(join(managed, ".claude", "skills", "deploy", "SKILL.md"), "managed deploy\n");
  env.write(join(env.home, ".claude", "skills", "deploy", "SKILL.md"), "personal deploy\n");
  const roots = claude.skills(ctx()).items;
  assert.equal(roots[0]?.path, join(managed, ".claude", "skills"));
  assert.equal(roots[0]?.scope, "managed");
  assert.equal(roots[1]?.scope, "user", "personal skills follow the enterprise ones");
});
