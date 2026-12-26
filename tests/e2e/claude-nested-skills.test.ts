import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { type PiObservation, reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);

const textsIn = (observed: PiObservation, index: number, role: string) =>
  (observed.requests[index] ?? [])
    .filter((message) => message.role === role)
    .map((message) => message.text)
    .join("\n");

function writeSkills(repo: string) {
  env.write(
    join(repo, "sub", ".claude", "skills", "demo", "SKILL.md"),
    "---\ndescription: Demo skill LAZY-DESC-7f3a\n---\nSkill body LAZY-BODY-7f3a for $ARGUMENTS.\n",
  );
  env.write(
    join(repo, ".claude", "skills", "deploy", "SKILL.md"),
    "---\ndescription: Root deploy\n---\nROOT-DEPLOY-7f3a\n",
  );
  env.write(
    join(repo, "sub", ".claude", "skills", "deploy", "SKILL.md"),
    "---\ndescription: Nested deploy\n---\nNESTED-DEPLOY-7f3a\n",
  );
  env.write(join(repo, "sub", "a.txt"), "a\n");
  env.write(join(repo, "sub", "b.txt"), "b\n");
}

test("X-8@claude: a subdirectory's .claude/skills loads the first time a file there is read: not in the launch prompt or the command table before, then announced once, listed for the model and invocable by name, a clashing name qualified by its directory (oracle: Claude skills docs, Where skills live, nested skills)", async () => {
  const repo = env.makeRepo("nested-skills");
  saveTrust(env, repo, true);
  writeSkills(repo);
  const session = await startSession({
    env,
    cwd: repo,
    responses: [
      reply("before"),
      toolTurn("read", { path: "sub/a.txt" }),
      toolTurn("read", { path: "sub/b.txt" }),
      reply("read"),
      reply("demo"),
      reply("deploy"),
    ],
  });
  await session.prompt("/demo early");
  await session.prompt("go");
  await session.prompt("/demo now");
  await session.prompt("/sub:deploy");
  await session.end();
  const { observed } = session;
  assert.doesNotMatch(observed.systemPrompts[0] ?? "", /LAZY-DESC-7f3a/);
  assert.doesNotMatch(textsIn(observed, 0, "user"), /LAZY-BODY-7f3a/);
  const notice = textsIn(observed, 2, "toolResult");
  assert.match(notice, /demo: Demo skill LAZY-DESC-7f3a/);
  assert.match(notice, /sub\/\.claude\/skills\/demo\/SKILL\.md/);
  const later = textsIn(observed, 3, "toolResult").replace(notice, "");
  assert.doesNotMatch(later, /LAZY-DESC-7f3a/, "the notice comes once");
  const prompt = observed.systemPrompts[4] ?? "";
  assert.match(prompt, /<name>demo<\/name>\s*<description>Demo skill LAZY-DESC-7f3a/);
  assert.match(prompt, /<name>sub:deploy<\/name>/);
  assert.match(textsIn(observed, 4, "user"), /Skill body LAZY-BODY-7f3a for now\./);
  assert.match(textsIn(observed, 5, "user"), /NESTED-DEPLOY-7f3a/);
});

test("X-8@claude: a subdirectory's skills stay unloaded while the project is not trusted and load on the next access once it is trusted (oracle: rosetta's trust gate for project skills, README Trust)", async () => {
  const repo = env.makeRepo("nested-skills-untrusted");
  saveTrust(env, repo, false);
  writeSkills(repo);
  const session = await startSession({
    env,
    cwd: repo,
    responses: [
      toolTurn("read", { path: "sub/a.txt" }),
      reply("read"),
      toolTurn("read", { path: "sub/b.txt" }),
      reply("read again"),
    ],
  });
  await session.prompt("go");
  saveTrust(env, repo, true);
  await session.prompt("again");
  await session.end();
  const { observed } = session;
  assert.doesNotMatch(textsIn(observed, 1, "toolResult"), /LAZY-DESC-7f3a/);
  assert.doesNotMatch(observed.systemPrompts[2] ?? "", /LAZY-DESC-7f3a/);
  assert.match(textsIn(observed, 3, "toolResult"), /demo: Demo skill LAZY-DESC-7f3a/);
});

test("X-8@claude: a skill loaded from a subdirectory also runs as /skill:<name>, and a clashing one is listed under its directory-qualified name with an instruction to use it for that directory's files and a description naming the directory (oracle: Claude skills docs, Where skills live, nested skill name clash)", async () => {
  const repo = env.makeRepo("nested-skills-command");
  saveTrust(env, repo, true);
  writeSkills(repo);
  const session = await startSession({
    env,
    cwd: repo,
    responses: [toolTurn("read", { path: "sub/a.txt" }), reply("read"), reply("demo")],
  });
  await session.prompt("go");
  await session.prompt("/skill:demo please");
  await session.end();
  const { observed } = session;
  const notice = textsIn(observed, 1, "toolResult");
  assert.match(notice, /sub:deploy: Nested deploy \(for files in sub\)/);
  assert.match(notice, /deploy also names an earlier skill; use sub:deploy .* in sub/);
  assert.match(textsIn(observed, 2, "user"), /Skill body LAZY-BODY-7f3a for please\./);
});
