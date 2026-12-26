import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);

const skill = (name: string, text: string) =>
  `---\nname: ${name}\ndescription: ${text}\n---\n${text} body.\n`;

const piSkill = env.write(
  join(env.repo, ".agents", "skills", "lint", "SKILL.md"),
  skill("lint", "Run the linter"),
);
const claudeCopy = env.write(
  join(env.home, ".claude", "skills", "lint", "SKILL.md"),
  skill("lint", "Run the linter"),
);
const shallow = env.write(
  join(env.home, ".claude", "skills", "shallow", "SKILL.md"),
  skill("shallow", "A one-level Claude skill"),
);
const deep = env.write(
  join(env.home, ".claude", "skills", "group", "deep", "SKILL.md"),
  skill("deep", "A two-level Claude skill"),
);

let loaded: string[] = [];
let diagnostics: { path?: string; message: string }[] = [];

before(async () => {
  const session = await startSession({ env });
  const result = session.session.resourceLoader.getSkills();
  loaded = result.skills.map((s) => s.filePath);
  diagnostics = result.diagnostics.map((d) => ({
    message: d.message,
    ...(d.path ? { path: d.path } : {}),
  }));
  await session.end();
  assert.ok(loaded.includes(piSkill), "precondition: Pi loaded its own .agents/skills skill");
  assert.ok(loaded.includes(shallow), "precondition: rosetta passed a one-level Claude skill");
});

test("PI-5: a Claude skill with the same content as a skill Pi already loaded is not passed to Pi (oracle: Pi skills docs, .agents/skills discovery; reason: rosetta drops a harness skill whose text matches one Pi loaded)", () => {
  assert.equal(loaded.includes(claudeCopy), false);
  assert.deepEqual(
    diagnostics.filter((d) => d.path === claudeCopy),
    [],
    "Pi saw no second copy (no collision diagnostic)",
  );
});

test("X-8@claude: a SKILL.md two levels below ~/.claude/skills is not a Claude skill (oracle: Claude skills docs, .claude/skills/<name>/SKILL.md)", () => {
  assert.equal(loaded.includes(deep), false);
});
