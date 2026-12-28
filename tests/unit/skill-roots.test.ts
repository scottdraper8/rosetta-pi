import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { HarnessId, ScanPolicy } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

const ROOTS: Record<HarnessId, string> = {
  claude: join(env.home, ".claude", "skills"),
  codex: join(env.codexHome, "skills"),
  grok: join(env.grokHome, "skills"),
  antigravity: join(env.home, ".gemini", "config", "skills"),
};

async function policy(id: HarnessId): Promise<ScanPolicy> {
  env.write(join(ROOTS[id], "probe", "SKILL.md"), "---\nname: probe\ndescription: probe\n---\n");
  const harness = await loadHarness(id);
  const root = harness.skills(discoveryContext(env)).items.find((r) => r.path === ROOTS[id]);
  assert.ok(root, `precondition: ${id} reports ${ROOTS[id]} as a skill root`);
  return root.scan;
}

test("X-8@claude: a Claude skill is <root>/<name>/SKILL.md, one level, and symlinked skill folders load (oracle: Claude skills docs, Choose where skills load)", async () => {
  const scan = await policy("claude");
  assert.equal(scan.maxDepth, 1);
  assert.equal(scan.followSymlinks, true);
  assert.equal(scan.versionedPackages, false);
});

test("X-8@codex: Codex keeps descending past a SKILL.md, prunes hidden directories, follows directory symlinks, has no node_modules exclusion, and reaches skill folders six levels deep (oracle: codex-rs/ext/skills/src/loader/discovery.rs:73, :142; discovery_tests.rs:98-103)", async () => {
  const scan = await policy("codex");
  assert.equal(scan.descendPastSkill, true);
  assert.equal(scan.skipHidden, true);
  assert.equal(scan.followSymlinks, true);
  assert.equal(scan.skipNames.includes("node_modules"), false);
  assert.equal(scan.maxDepth, 6);
});

test("X-8@grok: Grok loads a skill nested inside another skill (oracle: Grok 2.0.30 user guide, Skill Locations, 'each folder with a `SKILL.md`, including nested folders.'; grok 2.0.30 capture discovery, inspect skills lists nested from .grok/skills/alpha/nested/SKILL.md)", async () => {
  const scan = await policy("grok");
  assert.equal(scan.descendPastSkill, true);
  assert.ok(scan.maxDepth >= 2);
});

test("X-8@antigravity: Antigravity scans one level, plus versioned <package>/<version>/SKILL.md packages (oracle: Antigravity docs, Scan depth; Skill locations)", async () => {
  const scan = await policy("antigravity");
  assert.equal(scan.maxDepth, 1);
  assert.equal(scan.versionedPackages, true);
});
