import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { reply, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);

async function firstUserText(cwd: string, input: string): Promise<string> {
  const session = await startSession({ env, cwd, responses: [reply("ok")] });
  await session.prompt(input);
  await session.end();
  return (
    session.observed.requests[0]
      ?.filter((m) => m.role === "user")
      .map((m) => m.text)
      .join("\n") ?? ""
  );
}

test("AG-57 AG-56: typing /<name> with text sends an Antigravity workflow's body, without its frontmatter, followed by the text after a blank line (oracle: Antigravity workflows docs, 'invoke workflows in the agent using a slash command with the format `/workflow-name`'; agy 1.6.7 workflowparse.ParseWorkflowContent takes the text after the second --- as the body)", async () => {
  const repo = env.makeRepo("workflow-e2e");
  saveTrust(env, repo, true);
  env.write(
    join(repo, ".agents", "workflows", "release.md"),
    "---\nname: ship\ndescription: Ship a release\n---\n1. Tag AG-WF-7c1e.\n2. Publish.\n",
  );
  const text = await firstUserText(repo, "/ship v2.0");
  assert.match(text, /1\. Tag AG-WF-7c1e\.\n2\. Publish\.\n\nv2\.0/);
  assert.doesNotMatch(text, /description: Ship a release/);
});

test("AG-58 AG-57: a project workflow waits for rosetta's trust decision, while a global workflow expands without it (reason: rosetta-debug reference, Project trust; oracle: Antigravity migration docs, global workflows in ~/.gemini/config/global_workflows)", async () => {
  const repo = env.makeRepo("workflow-untrusted");
  saveTrust(env, repo, false);
  env.write(join(repo, ".agents", "workflows", "local.md"), "---\n---\nLocal AG-WF-0d4a.\n");
  env.write(
    join(env.home, ".gemini", "config", "global_workflows", "everywhere.md"),
    "---\n---\nGlobal AG-WF-93f2.\n",
  );
  assert.doesNotMatch(await firstUserText(repo, "/local"), /AG-WF-0d4a/);
  assert.match(await firstUserText(repo, "/everywhere"), /Global AG-WF-93f2\./);
});
