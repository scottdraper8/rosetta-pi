import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createTestEnv, json } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { reply, type StartOptions, startSession, toolTurn } from "../support/session.ts";
import { listedAgents, subagenturaExtension } from "../support/subagentura.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
for (const name of Object.keys(process.env))
  if (name.startsWith("CLAUDE_CODE_") || name.startsWith("ANTHROPIC_DEFAULT_"))
    delete process.env[name];

const TOOLS = ["read", "bash", "edit", "write", "subagent_isolated"];
const REASONING = [{ id: "faux-1", reasoning: true }];

const claudeAgent = (dir: string, name: string, fields: string, body = `You are ${name}.`) =>
  env.write(
    join(dir, ".claude", "agents", `${name}.md`),
    `---\nname: ${name}\n${fields}\n---\n${body}\n`,
  );

const launchTurns = (name: string) => [
  toolTurn("subagent_isolated", { agent: name, task: "do the job", async: false }),
  reply("child done"),
  reply("parent done"),
];

async function session(cwd: string, options: Partial<StartOptions> = {}) {
  return startSession({
    env,
    cwd,
    confirm: true,
    tools: TOOLS,
    extensionPaths: [subagenturaExtension()],
    ...options,
  });
}

async function panelLines(started: Awaited<ReturnType<typeof session>>): Promise<string[]> {
  await started.prompt("/rosetta status");
  return [...(started.widgets.get("rosetta") ?? [])];
}

const lineFor = (lines: readonly string[], prefix: string) =>
  lines.find((line) => line.startsWith(prefix)) ?? "";

function repo(name: string, trusted = true): string {
  const dir = env.makeRepo(name);
  saveTrust(env, dir, trusted);
  return dir;
}

test("PI-43 CC-62 CC-64: at session start a Claude agent file is registered with the installed pi-subagentura, which lists it, and launching it by name runs a subagent on its prompt with only its tools and its effort (oracle: pi-subagentura 4.8.0 /subagentura-agents and subagent_isolated with agent; Claude sub-agents docs, Restrict which tools a subagent can use)", async () => {
  const cwd = repo("registered");
  claudeAgent(
    join(env.home),
    "reviewer",
    "description: Review a change\ntools: Read, Grep\nmodel: faux-1\neffort: high",
    "Report defects with file and line numbers.",
  );
  const started = await session(cwd, { fauxModels: REASONING, responses: launchTurns("reviewer") });
  const listed = await listedAgents(started);
  await started.prompt("go");
  await started.end();
  assert.equal(listed.get("reviewer"), "Review a change");
  const [result] = started.observed.toolResults;
  assert.equal(result?.isError, false, result?.text);
  assert.equal((result?.details as { model?: string } | undefined)?.model, "faux/faux-1");
  const child = started.observed.requests.findIndex((messages) =>
    messages.some((message) => message.text.includes("Report defects with file and line numbers.")),
  );
  assert.equal(child, 1, "the second model request is the subagent's, on the agent's prompt");
  assert.deepEqual(
    started.observed.requestTools[child]?.map((tool) => tool.name),
    ["read", "grep"],
  );
  assert.equal(started.observed.requestReasoning[child], "high");
});

test('PI-43: without pi-subagentura no agent is registered and /rosetta says pi-subagentura is not loaded (oracle: pi-subagentura 4.8.0 README, Named agents: `if (!request.result) throw new Error("pi-subagentura is not loaded")`)', async () => {
  const cwd = repo("unloaded");
  claudeAgent(cwd, "loner", "description: Alone");
  const started = await session(cwd, { extensionPaths: [], responses: [reply("ok")] });
  const lines = await panelLines(started);
  await started.prompt("hello");
  await started.end();
  assert.match(lineFor(lines, "- loner "), /: not registered/);
  assert.ok(lines.includes("pi-subagentura is not loaded, so no agents were registered."));
  assert.ok(
    !started.observed.systemPrompts.some((prompt) => prompt.includes("rosetta-agents")),
    "no agent list reaches the model",
  );
});

test("PI-43: two harness agents with one name are registered once: the higher scope wins (managed, project, user), then the earlier harness, and the rest are listed as duplicates (oracle: pi-subagentura 4.8.0, a second registration with the same name fails; reason: rosetta-debug reference, Subagents precedence)", async () => {
  const cwd = repo("dedup");
  claudeAgent(env.home, "shared", "description: shared from claude");
  env.write(
    join(env.codexHome, "agents", "shared.toml"),
    'name = "shared"\ndescription = "shared from codex"\ndeveloper_instructions = "Codex."\n',
  );
  claudeAgent(env.home, "scoped", "description: scoped from claude");
  env.write(
    join(cwd, ".grok", "agents", "scoped.md"),
    "---\nname: scoped\ndescription: scoped from grok\n---\nGrok.\n",
  );
  const started = await session(cwd);
  const listed = await listedAgents(started);
  const lines = await panelLines(started);
  await started.end();
  assert.equal(listed.get("shared"), "shared from claude", "the earlier harness wins a scope tie");
  assert.equal(listed.get("scoped"), "scoped from grok", "a project agent beats a user agent");
  const heading = lines.indexOf("Agents left out as duplicates:");
  assert.ok(heading > 0, lines.join("\n"));
  const duplicates = lines.slice(heading + 1);
  const duplicate = (prefix: string) => duplicates.find((line) => line.startsWith(prefix)) ?? "";
  assert.match(duplicate("- shared (Codex, user,"), /\(same name as .*shared\.md\)$/);
  assert.match(duplicate("- scoped (Claude Code, user,"), /\(same name as .*scoped\.md\)$/);
  assert.match(lineFor(lines, "- shared "), /: registered/);
  assert.match(lineFor(lines, "- scoped "), /: registered/);
});

test("PI-45: an agent named like a pi-subagentura profile file in Pi's agent directory, or in a trusted project's .pi/agents with PI_SUBAGENTURA_PROJECT_AGENTS=1, is not registered, the profile stays the one pi-subagentura lists, and /rosetta reports the clash (oracle: pi-subagentura 4.8.0 src/named-agents.ts directories and lookup)", async () => {
  const cwd = repo("clash");
  env.write(
    join(env.agentDir, "agents", "taken.md"),
    "---\nname: taken\ndescription: the profile\n---\nmine\n",
  );
  env.write(
    join(cwd, ".pi", "agents", "local.md"),
    "---\nname: local\ndescription: the project profile\n---\nmine\n",
  );
  for (const name of ["taken", "local", "free"])
    claudeAgent(env.home, name, `description: ${name} from claude`);
  process.env.PI_SUBAGENTURA_PROJECT_AGENTS = "1";
  try {
    const started = await session(cwd);
    const listed = await listedAgents(started);
    const lines = await panelLines(started);
    await started.end();
    assert.equal(listed.get("taken"), "the profile");
    assert.equal(listed.get("local"), "the project profile");
    assert.equal(listed.get("free"), "free from claude", "control: a free name is registered");
    assert.match(lineFor(lines, "- taken "), /profile .*agents\/taken\.md has the same name/);
    assert.match(lineFor(lines, "- local "), /profile .*\.pi\/agents\/local\.md has the same name/);
  } finally {
    delete process.env.PI_SUBAGENTURA_PROJECT_AGENTS;
    env.write(join(env.agentDir, "agents", "taken.md"), "");
  }
});

test("PI-46 PI-48 CC-63 CX-37 GK-41 AG-60: each harness's model is resolved against Pi's own model registry, and pi-subagentura launches the agent on that provider: Claude sonnet on the newest Sonnet, Codex and Grok ids under their own providers, an Antigravity tier on the newest Gemini model of the tier; an id Pi does not know is dropped (oracle: Claude model-config docs, on the Anthropic API sonnet selects Sonnet 5.6; Pi 1.11.0 model registry; reason for the tier: agy resolves tiers on its server)", async () => {
  const cwd = repo("models");
  claudeAgent(env.home, "sonnet-agent", "description: on sonnet\nmodel: sonnet");
  claudeAgent(env.home, "nowhere", "description: on nothing\nmodel: claude-none-1");
  env.write(
    join(env.codexHome, "agents", "codex-agent.toml"),
    'name = "codex-agent"\ndescription = "on codex"\ndeveloper_instructions = "Codex."\nmodel = "gpt-6.2-sol"\n',
  );
  env.write(
    join(env.grokHome, "agents", "grok-agent.md"),
    "---\nname: grok-agent\ndescription: on grok\nmodel: grok-4.6\n---\nGrok.\n",
  );
  env.write(
    join(env.home, ".gemini", "config", "agents", "agy-agent.md"),
    "---\nname: agy-agent\ndescription: on pro\nmodel: pro\n---\nAgy.\n",
  );
  const started = await session(cwd, { responses: launchTurns("sonnet-agent") });
  const lines = await panelLines(started);
  await started.prompt("go");
  await started.end();
  assert.match(lineFor(lines, "- sonnet-agent "), /; model anthropic\/claude-sonnet-5-6(;|$)/);
  assert.match(lineFor(lines, "- codex-agent "), /; model openai\/gpt-6\.2-sol(;|$)/);
  assert.match(lineFor(lines, "- grok-agent "), /; model xai\/grok-4\.6(;|$)/);
  assert.match(lineFor(lines, "- agy-agent "), /; model google\/gemini-3\.1-pro-preview(;|$)/);
  assert.match(lineFor(lines, "- nowhere "), /registered; model dropped: claude-none-1/);
  const [result] = started.observed.toolResults;
  assert.match(
    result?.text ?? "",
    /No API key found for anthropic/,
    "pi-subagentura resolved the model and Pi asked anthropic's credentials for it",
  );
});

test("PI-48: a harness model resolves on a Pi provider that has credentials when its own provider has none, whatever that provider calls the model (oracle: Pi 1.11.0 model registry, openrouter serves anthropic/claude-sonnet-5.6)", async () => {
  const cwd = repo("credentials");
  claudeAgent(env.home, "routed", "description: routed\nmodel: sonnet");
  env.write(
    join(env.agentDir, "auth.json"),
    json({ openrouter: { type: "api_key", key: "unused" } }),
  );
  try {
    const started = await session(cwd);
    const lines = await panelLines(started);
    await started.end();
    assert.match(
      lineFor(lines, "- routed "),
      /; model openrouter\/anthropic\/claude-sonnet-5\.6(;|$)/,
    );
  } finally {
    env.write(join(env.agentDir, "auth.json"), "{}\n");
  }
});

test("CC-63 PI-50: a Claude family alias runs on the parent's model when the parent is in that family, and follows a model switch (oracle: Claude sub-agents docs, Which version a model alias selects, Same family)", async () => {
  const cwd = repo("follow");
  claudeAgent(env.home, "opus-agent", "description: on opus\nmodel: opus");
  claudeAgent(env.home, "sonnet-agent", "description: on sonnet\nmodel: sonnet");
  env.write(
    join(env.agentDir, "auth.json"),
    json({ anthropic: { type: "api_key", key: "unused" } }),
  );
  try {
    const started = await session(cwd);
    const before = await panelLines(started);
    const opus = started.session.modelRuntime.getModel("anthropic", "claude-opus-4-7");
    assert.ok(opus, "precondition: Pi knows claude-opus-4-7");
    await started.session.setModel(opus);
    const after = await panelLines(started);
    await started.end();
    assert.match(lineFor(before, "- opus-agent "), /; model anthropic\/claude-opus-5-6(;|$)/);
    assert.match(lineFor(after, "- opus-agent "), /; model anthropic\/claude-opus-4-7(;|$)/);
    assert.match(lineFor(after, "- sonnet-agent "), /; model anthropic\/claude-sonnet-5-6(;|$)/);
  } finally {
    env.write(join(env.agentDir, "auth.json"), "{}\n");
  }
});

test("PI-47 PI-43: after a reload rosetta registers the agent again on the reloaded pi-subagentura, which lists it (oracle: Pi 1.11.0 AgentSession.reload fires session_start on the reloaded extensions; pi-subagentura 4.8.0 keeps runtime agents per extension instance)", async () => {
  const cwd = repo("reload");
  claudeAgent(env.home, "survivor", "description: survives reloads");
  const started = await session(cwd);
  await started.session.reload();
  const listed = await listedAgents(started);
  const lines = await panelLines(started);
  await started.end();
  assert.equal(listed.get("survivor"), "survives reloads");
  assert.match(lineFor(lines, "- survivor "), /: registered/);
});

test("PI-44: an agent pi-subagentura refuses is reported with its error, and a multi-line or long description is flattened and shortened to 1024 characters so pi-subagentura accepts it (oracle: pi-subagentura 4.8.0 runtime registration)", async () => {
  const cwd = repo("checks");
  claudeAgent(env.home, "bad name", "description: spaced");
  claudeAgent(env.home, "huge", "description: big", "x".repeat(64 * 1024 + 1));
  claudeAgent(env.home, "wordy", `description: "first line\\nsecond line ${"y".repeat(2000)}"`);
  const started = await session(cwd);
  const listed = await listedAgents(started);
  const lines = await panelLines(started);
  await started.end();
  const wordy = listed.get("wordy") ?? "";
  assert.ok(wordy.startsWith("first line second line y"), wordy.slice(0, 40));
  assert.equal(wordy.length, 1024);
  assert.ok(!listed.has("bad name") && !listed.has("huge"));
  assert.match(
    lineFor(lines, "- bad name "),
    /not registered: pi-subagentura refused it: Invalid named agent identifier/,
  );
  assert.match(
    lineFor(lines, "- huge "),
    /not registered: pi-subagentura refused it: Invalid named agent prompt/,
  );
});

test("PI-49 CC-67 CX-42 GK-43 AG-61: the model is shown each registered agent of every harness by name, description and Pi tools, and none that pi-subagentura did not register (oracle: Claude sub-agents docs, Claude uses each subagent's description to decide when to delegate; codex-rs/core/src/agent/role.rs:270 Available roles; Grok 2.0.30 user guide, Built-in Agent Types, '`spawn_subagent` has an optional `subagent_type` enum when plugin, project, or user agents exist. Its values are those agents'; agy 1.6.7 'Available subagents:')", async () => {
  const cwd = repo("listing");
  claudeAgent(env.home, "lister", "description: Lists things\ntools: Read");
  claudeAgent(env.home, "refused name", "description: refused");
  env.write(
    join(env.codexHome, "agents", "codex-lister.toml"),
    'name = "codex-lister"\ndescription = "Codex lists"\ndeveloper_instructions = "Codex."\n',
  );
  env.write(
    join(env.grokHome, "agents", "grok-lister.md"),
    "---\nname: grok-lister\ndescription: Grok lists\n---\nGrok.\n",
  );
  env.write(
    join(env.home, ".gemini", "config", "agents", "agy-lister.md"),
    "---\nname: agy-lister\ndescription: Agy lists\n---\nAgy.\n",
  );
  const started = await session(cwd, { responses: [reply("ok")] });
  await started.prompt("hello");
  await started.end();
  const prompt = started.observed.systemPrompts[0] ?? "";
  const section = /<rosetta-agents>\n([\s\S]*?)\n<\/rosetta-agents>/.exec(prompt)?.[1] ?? "";
  for (const line of [
    "- lister: Lists things (tools: read)",
    "- codex-lister: Codex lists",
    "- grok-lister: Grok lists",
    "- agy-lister: Agy lists",
  ])
    assert.ok(
      section.split("\n").some((entry) => entry.startsWith(line)),
      `${line}\n${section}`,
    );
  assert.ok(!section.includes("refused name"), section);
});

test("PI-49: the installed pi-subagentura shows the model neither runtime nor profile agents, in its prompt or its tool descriptions (oracle: pi-subagentura 4.8.0 src/named-agents.ts, listNamedAgents serves only /subagentura-agents)", async () => {
  const cwd = repo("upstream-listing");
  env.write(
    join(env.agentDir, "agents", "zebra-profile.md"),
    "---\nname: zebra-profile\ndescription: profile zebra\n---\nZebra.\n",
  );
  const registered: unknown[] = [];
  const register = (pi: ExtensionAPI) => {
    pi.on("session_start", () => {
      const request: { version: number; name: string; definition: object; result?: unknown } = {
        version: 1,
        name: "zebra-runtime",
        definition: { description: "runtime zebra", systemPrompt: "Zebra." },
      };
      pi.events.emit("pi-subagentura:runtime-agent-register:v1", request);
      registered.push(request.result);
    });
  };
  try {
    const started = await session(cwd, {
      extension: register,
      responses: [reply("ok")],
    });
    const listed = await listedAgents(started);
    await started.prompt("hello");
    await started.end();
    assert.equal(listed.get("zebra-runtime"), "runtime zebra", "precondition: registered");
    assert.equal(listed.get("zebra-profile"), "profile zebra", "precondition: profile found");
    const seen = [
      started.observed.systemPrompts[0] ?? "",
      ...(started.observed.requestTools[0] ?? []).map((tool) => tool.description),
    ].join("\n");
    assert.ok(!/zebra/i.test(seen), "pi-subagentura lists no named agent to the model");
  } finally {
    env.write(join(env.agentDir, "agents", "zebra-profile.md"), "");
  }
});

test("PI-48 CC-63 AG-60: every Claude alias and Antigravity tier resolves in Pi's registry to a model of the harness's own provider (reason: a Pi catalog change that leaves an alias or tier without a model fails here)", async () => {
  const cwd = repo("compat");
  for (const alias of ["opus", "sonnet", "haiku", "fable"])
    claudeAgent(env.home, `claude-${alias}`, `description: ${alias}\nmodel: ${alias}`);
  for (const tier of ["flash", "pro", "flash_lite"])
    env.write(
      join(env.home, ".gemini", "config", "agents", `agy-${tier}.md`),
      `---\nname: agy-${tier}\ndescription: ${tier}\nmodel: ${tier}\n---\nAgy.\n`,
    );
  const started = await session(cwd);
  const lines = await panelLines(started);
  await started.end();
  for (const alias of ["opus", "sonnet", "haiku", "fable"])
    assert.match(
      lineFor(lines, `- claude-${alias} `),
      new RegExp(`; model anthropic/claude-${alias}-\\d`),
    );
  assert.match(lineFor(lines, "- agy-flash "), /; model google\/gemini-[\d.]+-flash(;|$)/);
  assert.match(lineFor(lines, "- agy-pro "), /; model google\/gemini-[\d.]+-pro/);
  assert.match(
    lineFor(lines, "- agy-flash_lite "),
    /; model google\/gemini-[\d.]+-flash-lite(;|$)/,
  );
});
