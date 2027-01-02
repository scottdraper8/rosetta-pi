import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv, json } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);

const skill = (name: string) => `---\nname: ${name}\ndescription: ${name} skill\n---\n${name}.\n`;
const system = join(env.codexHome, "skills", ".system");

const user = env.write(join(env.codexHome, "skills", "user-own", "SKILL.md"), skill("user-own"));
const bundled = env.write(join(system, "bundled", "SKILL.md"), skill("bundled"));
const nested = env.write(join(system, "group", "nested", "SKILL.md"), skill("nested"));
const deep = (levels: number) =>
  env.write(
    join(env.codexHome, "skills", ...Array.from({ length: levels }, (_, i) => `d${i}`), "SKILL.md"),
    skill(`deep-${levels}`),
  );
const sixDeep = deep(6);
const sevenDeep = deep(7);
const outside = join(env.root, "elsewhere", "linked");
env.write(join(outside, "SKILL.md"), skill("linked"));
mkdirSync(system, { recursive: true });
symlinkSync(outside, join(system, "linked"), "dir");

async function loadedSkills(): Promise<string[]> {
  const session = await startSession({ env });
  const paths = session.session.resourceLoader.getSkills().skills.map((s) => s.filePath);
  await session.end();
  return paths;
}

test("CX-4 X-8@codex: with provider-bundled skills turned on in /rosetta imports, bundled skills Codex extracted to $CODEX_HOME/skills/.system load as direct child folders, without following symlinks, and [skills.bundled] enabled = false drops them (oracle: codex-rs/skills/src/lib.rs:70-86; ext/skills/src/host_roots.rs:166-170; ext/skills/src/loader/discovery.rs:69-74, :110-148; config/src/skills_config.rs:143-161)", async () => {
  env.write(join(env.agentDir, "rosetta", "imports.json"), json({ bundled: true }));
  const on = await loadedSkills();
  assert.ok(on.includes(user), "control: a $CODEX_HOME/skills skill loads");
  assert.ok(on.includes(bundled), "a bundled skill loads");
  assert.equal(on.includes(nested), false, "only direct children of .system are skills");
  assert.equal(
    on.some((path) => path.endsWith(join("linked", "SKILL.md"))),
    false,
    "a symlinked .system folder is not followed",
  );
  env.write(join(env.codexHome, "config.toml"), "[skills.bundled]\nenabled = false\n");
  const off = await loadedSkills();
  assert.ok(off.includes(user), "control: user skills still load");
  assert.equal(off.includes(bundled), false);
});

test("X-8@codex: a skill folder six levels below $CODEX_HOME/skills loads and one seven levels deep does not (oracle: codex-rs/ext/skills/src/loader/discovery_tests.rs:98-103; exec-server/src/local_file_system.rs:706)", async () => {
  const paths = await loadedSkills();
  assert.ok(paths.includes(sixDeep));
  assert.equal(paths.includes(sevenDeep), false);
});
