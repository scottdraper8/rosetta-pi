import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";
import { listedAgents, subagenturaExtension } from "../support/subagentura.ts";
import { KEY, scriptedCustom, toggleFirstMatch } from "../support/tui.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));
const claude = join(env.home, ".claude");

const skill = (name: string) => `---\nname: ${name}\ndescription: ${name} skill\n---\n${name}.\n`;
const agent = (name: string) =>
  `---\nname: ${name}\ndescription: ${name} agent\n---\nYou are ${name}.\n`;
for (const name of ["zzskill", "keepskill"])
  env.write(join(claude, "skills", name, "SKILL.md"), skill(name));
for (const name of ["zzcmd", "keepcmd"])
  env.write(join(claude, "commands", `${name}.md`), `Command body ${name}.\n`);
for (const name of ["zzrule", "keeprule"])
  env.write(join(claude, "rules", `${name}.md`), `Rule text ${name}.\n`);
for (const name of ["zzagent", "keepagent"])
  env.write(join(claude, "agents", `${name}.md`), agent(name));
const nested = join(env.repo, "sub", ".claude");
for (const name of ["xxdeep", "deepkeep"])
  env.write(join(nested, "skills", name, "SKILL.md"), skill(name));
for (const name of ["yydeep", "deepkeeprule"])
  env.write(join(nested, "rules", `${name}.md`), `Rule text ${name}.\n`);
env.write(join(env.repo, "sub", "a.txt"), "a\n");
const zzhook = recorder.script("zzhook");
const keephook = recorder.script("keephook");
claudeSettings(env, join(claude, "settings.json"), {
  UserPromptSubmit: [{ hooks: [{ command: zzhook.command }, { command: keephook.command }] }],
});

const TURNED_OFF = ["zzskill", "zzcmd", "zzrule", "zzhook", "zzagent", "xxdeep", "yydeep"];
const KEPT = [
  "keepskill",
  "keepcmd",
  "keeprule",
  "keephook",
  "keepagent",
  "deepkeep",
  "deepkeeprule",
];

test("each skill, command, rule, hook and agent turned off in /rosetta imports, a subfolder's rules and skills that load once a file there is read included, stays out of the next session while one of the same kind from the same place still loads (reason: the user chooses item by item what rosetta imports)", async () => {
  const renders: string[][] = [];
  const chooser = await startSession({
    env,
    mode: "tui",
    custom: scriptedCustom([...TURNED_OFF.flatMap(toggleFirstMatch), KEY.escape], renders),
    extensionPaths: [subagenturaExtension()],
  });
  await chooser.prompt("/rosetta imports");
  await chooser.end();
  const shown = renders[0] ?? [];
  for (const name of [...TURNED_OFF, ...KEPT])
    assert.ok(
      shown.some((line) => line.includes(name) && line.trim().endsWith("on")),
      `precondition: the list offered ${name}, on`,
    );

  const session = await startSession({
    env,
    responses: [reply("one"), reply("two"), toolTurn("read", { path: "sub/a.txt" }), reply("read")],
    confirm: true,
    extensionPaths: [subagenturaExtension()],
  });
  const loader = session.session.resourceLoader;
  const skills = loader.getSkills().skills.map((s) => s.name);
  const agents = await listedAgents(session);
  await session.prompt("/keepcmd");
  await session.prompt("/zzcmd");
  await session.prompt("read sub/a.txt");
  await session.end();
  const system = session.observed.systemPrompts.join("\n");
  const sent = session.observed.requests.map((request) =>
    request
      .filter((m) => m.role === "user")
      .map((m) => m.text)
      .join("\n"),
  );

  assert.ok(skills.includes("keepskill"), "control: the other skill loads");
  assert.equal(skills.includes("zzskill"), false, "the skill turned off stays out");
  assert.match(sent[0] ?? "", /Command body keepcmd\./, "control: the other command runs");
  assert.match(sent[1] ?? "", /\/zzcmd/, "precondition: the second prompt reached the model");
  assert.equal(
    sent[1]?.includes("Command body zzcmd."),
    false,
    "the command turned off is not one",
  );
  assert.ok(system.includes("Rule text keeprule."), "control: the other rule loads");
  assert.equal(system.includes("Rule text zzrule."), false, "the rule turned off stays out");
  assert.equal(keephook.runs().length, 3, "control: the other hook runs");
  assert.equal(zzhook.runs().length, 0, "the hook turned off does not run");
  assert.ok(agents.has("keepagent"), "control: the other agent is registered");
  assert.equal(agents.has("zzagent"), false, "the agent turned off is not registered");
  const onRead = session.observed.requests
    .flat()
    .filter((message) => message.role === "toolResult")
    .map((message) => message.text)
    .join("\n");
  assert.match(onRead, /deepkeep/, "control: the other nested skill loads once sub/a.txt is read");
  assert.doesNotMatch(onRead, /xxdeep/, "the nested skill turned off stays out");
  assert.match(
    onRead,
    /Rule text deepkeeprule\./,
    "control: the other nested rule loads on the read",
  );
  assert.doesNotMatch(onRead, /Rule text yydeep\./, "the nested rule turned off stays out");
});
