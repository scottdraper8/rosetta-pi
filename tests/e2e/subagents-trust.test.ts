import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat } from "../support/files.ts";
import { startSession } from "../support/session.ts";
import { listedAgents, subagenturaExtension } from "../support/subagentura.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);

const agentFile = (dir: string, name: string) =>
  env.write(
    join(dir, ".claude", "agents", `${name}.md`),
    `---\nname: ${name}\ndescription: ${name} agent\n---\nYou are ${name}.\n`,
  );

test("PI-43: a project agent waits for Rosetta's trust decision: it is listed in the trust question and as withheld, and after /rosetta trust pi-subagentura lists it beside the user agent (reason: rosetta-debug reference, Project trust and Subagents; oracle: pi-subagentura 4.8.0 /subagentura-agents)", async () => {
  agentFile(env.repo, "planner");
  agentFile(env.home, "helper");
  const session = await startSession({
    env,
    confirm: false,
    extensionPaths: [subagenturaExtension()],
  });
  const beforeTrust = await listedAgents(session);
  await session.prompt("/rosetta status");
  const panel = [...(session.widgets.get("rosetta") ?? [])];
  await session.prompt("/rosetta trust");
  const afterTrust = await listedAgents(session);
  await session.prompt("/rosetta status");
  const trustedPanel = [...(session.widgets.get("rosetta") ?? [])];
  await session.end();
  assert.equal(session.confirms.length, 1, "precondition: Rosetta asked about trust once");
  assert.match(session.confirms[0]?.message ?? "", /claude agent planner: /);
  assert.deepEqual([...beforeTrust.keys()], ["helper"], "the project agent was withheld");
  assert.ok(
    panel.some(
      (line) =>
        line.startsWith("- planner (Claude Code, project,") &&
        line.endsWith("(not loaded until the project is trusted)"),
    ),
    panel.join("\n"),
  );
  assert.deepEqual([...afterTrust.keys()].sort(), ["helper", "planner"]);
  for (const name of ["helper", "planner"])
    assert.match(
      trustedPanel.find((line) => line.startsWith(`- ${name} `)) ?? "",
      /: registered/,
      "the agents registered before the trust change were disposed, so registering again succeeds",
    );
});
