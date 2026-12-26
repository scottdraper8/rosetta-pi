import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat } from "../support/files.ts";
import { reply, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
const shared = env.write(join(env.root, "shared", "notes.md"), "external-import-marker\n");

function project(name: string, decision?: Record<string, boolean>): string {
  const repo = env.makeRepo(name);
  env.write(join(repo, ".claude", "CLAUDE.md"), `Project memory.\n@${shared}\n`);
  if (decision) {
    const config = join(env.home, ".claude.json");
    let data: { projects?: Record<string, unknown> } = {};
    try {
      data = JSON.parse(readFileSync(config, "utf8"));
    } catch {}
    data.projects = { ...data.projects, [repo]: decision };
    env.write(config, JSON.stringify(data));
  }
  return repo;
}

async function run(repo: string, confirm?: boolean) {
  const session = await startSession({
    env,
    cwd: repo,
    responses: [reply("ok")],
    ...(confirm === undefined ? {} : { confirm }),
  });
  await session.prompt("go");
  await session.end();
  return { prompt: session.observed.systemPrompts[0] ?? "", confirms: session.confirms };
}

test("CC-8: with a UI and no recorded decision, an import outside the working directory is put to the user once with Claude's external-import dialog, and loads only when allowed (oracle: Claude memory docs, Import additional files, external import approval; claude 2.1.358 dialog strings)", async () => {
  const allowed = await run(project("external-allow"), true);
  assert.equal(allowed.confirms.length, 1);
  assert.match(allowed.confirms[0]?.title ?? "", /Allow external CLAUDE\.md file imports\?/);
  assert.ok(allowed.confirms[0]?.message.includes(shared), "the dialog lists the file");
  assert.match(allowed.prompt, /external-import-marker/);
  const declined = await run(project("external-decline"), false);
  assert.equal(declined.confirms.length, 1);
  assert.doesNotMatch(declined.prompt, /external-import-marker/);
  assert.match(declined.prompt, /Project memory\./, "control: the project file itself loads");
});

test("CC-8: a recorded approval in ~/.claude.json loads the import without asking, a recorded decline skips it without asking, and without a UI an unapproved import is skipped (oracle: Claude memory docs, external imports load only if already approved, with no prompt; claude 2.1.358 hasClaudeMdExternalIncludesApproved)", async () => {
  const approved = await run(
    project("external-approved", { hasClaudeMdExternalIncludesApproved: true }),
    false,
  );
  assert.equal(approved.confirms.length, 0);
  assert.match(approved.prompt, /external-import-marker/);
  const refused = await run(
    project("external-refused", {
      hasClaudeMdExternalIncludesApproved: false,
      hasClaudeMdExternalIncludesWarningShown: true,
    }),
    true,
  );
  assert.equal(refused.confirms.length, 0);
  assert.doesNotMatch(refused.prompt, /external-import-marker/);
  const headless = await run(project("external-headless"));
  assert.doesNotMatch(headless.prompt, /external-import-marker/);
  assert.match(headless.prompt, /Project memory\./, "control: the project file itself loads");
});
