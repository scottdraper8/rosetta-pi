import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat } from "../support/files.ts";
import { startSession } from "../support/session.ts";
import { KEY, scriptedCustom, toggleFirstMatch } from "../support/tui.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);

const skill = (name: string) => `---\nname: ${name}\ndescription: ${name} skill\n---\n${name}.\n`;
const codexBundled = env.write(
  join(env.codexHome, "skills", ".system", "imagegen", "SKILL.md"),
  skill("imagegen"),
);
const codexOwn = env.write(join(env.codexHome, "skills", "own", "SKILL.md"), skill("own"));
const grokBundled = env.write(
  join(env.grokHome, "bundled", "skills", "docx", "SKILL.md"),
  skill("docx"),
);
const grokManaged = env.write(
  join(env.grokHome, "managed-skills", "loop", "SKILL.md"),
  skill("loop"),
);
const grokOwn = env.write(join(env.grokHome, "skills", "mine", "SKILL.md"), skill("mine"));

async function loadedSkills(keys?: readonly string[]) {
  const renders: string[][] = [];
  const session = await startSession({
    env,
    ...(keys ? { mode: "tui" as const, custom: scriptedCustom(keys, renders) } : {}),
  });
  const paths = session.session.resourceLoader.getSkills().skills.map((s) => s.filePath);
  if (keys) await session.prompt("/rosetta imports");
  const notifications = [...session.notifications];
  await session.end();
  return { paths, renders, notifications };
}

const row = (renders: string[][], label: string) =>
  renders[0]?.find((line) => line.includes(label))?.trim();

test("CX-4 GK-3 GK-80: skills Codex keeps in $CODEX_HOME/skills/.system and Grok in $GROK_HOME/bundled/skills and $GROK_HOME/managed-skills stay out of Pi while user skills in the same homes load, until /rosetta imports turns provider-bundled skills on; a bundled skill set off on its own stays off (oracle: codex-capture skills-trusted.json skill root r4, grok-guide 08-skills.md Bundled and Plugin Skills, grok-agent-host-runtime grokManagedSkillsDir; reason: rosetta leaves skills a harness ships with itself out by default)", async () => {
  const first = await loadedSkills([KEY.enter, KEY.escape]);
  assert.ok(first.paths.includes(codexOwn), "control: a $CODEX_HOME/skills skill loads");
  assert.ok(first.paths.includes(grokOwn), "control: a $GROK_HOME/skills skill loads");
  assert.equal(first.paths.includes(codexBundled), false, "Codex's bundled skill stays out");
  assert.equal(first.paths.includes(grokBundled), false, "Grok's bundled skill stays out");
  assert.equal(first.paths.includes(grokManaged), false, "Grok's managed skill stays out");
  assert.match(row(first.renders, "provider-bundled skills") ?? "", /off$/);
  assert.match(row(first.renders, "skill imagegen") ?? "", /off$/);
  assert.match(row(first.renders, "skill own") ?? "", /on$/);
  assert.match(
    first.renders.at(-1)?.find((line) => line.includes("provider-bundled skills")) ?? "",
    /on$/,
    "precondition: the switch shows on after Enter",
  );
  assert.ok(
    first.notifications.some((message) => message.includes("/reload")),
    "precondition: the change asked for a reload, which the test session refuses",
  );

  const second = await loadedSkills([...toggleFirstMatch("imagegen"), KEY.escape]);
  assert.ok(second.paths.includes(codexBundled), "Codex's bundled skill loads once switched on");
  assert.ok(second.paths.includes(grokBundled), "Grok's bundled skill loads once switched on");
  assert.ok(second.paths.includes(grokManaged), "Grok's managed skill loads once switched on");

  const third = await loadedSkills();
  assert.equal(third.paths.includes(codexBundled), false, "the skill set off on its own stays off");
  assert.ok(third.paths.includes(grokBundled), "control: the other bundled skill still loads");
});
