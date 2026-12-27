import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { AgentFile, Harness } from "../../src/harnesses/types.ts";
import { createTestEnv, json } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const modelName = (model: AgentFile["model"]) =>
  model === undefined ? "inherit" : (model.ids[0] ?? `family ${model.family?.name}`);

const env = createTestEnv();
after(() => env.dispose());

const VARIABLES = [
  "CLAUDE_CODE_SUBAGENT_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL_FORCE",
  "CLAUDE_CODE_EFFORT_LEVEL",
  "CLAUDE_CODE_SUBAGENT_EFFORT",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
];
for (const name of VARIABLES) delete process.env[name];

let claude: Harness | undefined;
async function harness(): Promise<Harness> {
  claude ??= await loadHarness("claude");
  return claude;
}

function setup(name: string) {
  const repo = env.makeRepo(name);
  const config = join(env.root, `config-${name}`);
  const systemRoot = join(env.root, `system-${name}`);
  const managed = join(systemRoot, "etc", "claude-code");
  const userAgents = join(config, "agents");
  const projectAgents = join(repo, ".claude", "agents");
  const agentFile = (dir: string, file: string, front: Record<string, unknown>, body = "") =>
    env.write(join(dir, file), `---\n${json(front).trim()}\n---\n${body}`);
  const discover = async (vars: Record<string, string> = {}, cwd = repo) =>
    (await harness()).agents(
      discoveryContext(env, {
        cwd,
        platform: "linux",
        systemRoot,
        env: { ...process.env, CLAUDE_CONFIG_DIR: config, ...vars },
      }),
    );
  const agents = async (vars: Record<string, string> = {}, cwd = repo) =>
    (await discover(vars, cwd)).items;
  const named = async (agentName: string, vars: Record<string, string> = {}) => {
    const found = (await agents(vars)).find((item) => item.name === agentName);
    assert.ok(found, `precondition: ${agentName} is discovered`);
    return found as AgentFile;
  };
  return { repo, config, managed, userAgents, projectAgents, agentFile, discover, agents, named };
}

test("CC-60: agents load from the managed folder's .claude/agents, every .claude/agents from the working directory up to the repository root (closest first) and the user's agents folder, scanned recursively, in that precedence order (oracle: Claude sub-agents docs, Choose the subagent scope)", async () => {
  const s = setup("cc60");
  const sub = join(s.repo, "packages", "web");
  s.agentFile(join(s.managed, ".claude", "agents"), "m.md", { name: "shared", description: "m" });
  s.agentFile(join(sub, ".claude", "agents"), "near.md", { name: "shared", description: "near" });
  s.agentFile(join(s.projectAgents, "review", "deep"), "root.md", {
    name: "shared",
    description: "root",
  });
  s.agentFile(s.userAgents, "u.md", { name: "shared", description: "user" });
  s.agentFile(join(env.root, ".claude", "agents"), "above.md", {
    name: "shared",
    description: "above the repository",
  });
  const found = await s.agents({}, sub);
  assert.deepEqual(
    found.map((agent) => [agent.description, agent.scope]),
    [
      ["m", "managed"],
      ["near", "project"],
      ["root", "project"],
      ["user", "user"],
    ],
    "managed, then the project folder closest to the working directory, then the user folder; nothing above the repository root",
  );
});

test("CC-61: the body is the system prompt and the name field, not the filename, names the agent; files without a name are documentation, and a name starting with '-', containing ':' or over 256 characters, a missing description or unparsable YAML skips the file (oracle: Claude sub-agents docs, Subagent files Claude Code skips; binary strings 'Invalid \"name\": names must not contain \":\"')", async () => {
  const s = setup("cc61");
  s.agentFile(s.projectAgents, "file-name.md", { name: "reviewer", description: "d" }, "Review.\n");
  s.agentFile(s.projectAgents, "notes.md", { description: "no name here" });
  env.write(join(s.projectAgents, "plain.md"), "Just documentation.\n");
  s.agentFile(s.projectAgents, "dash.md", { name: "-dash", description: "d" });
  s.agentFile(s.projectAgents, "colon.md", { name: "plugin:agent", description: "d" });
  s.agentFile(s.projectAgents, "long.md", { name: "x".repeat(257), description: "d" });
  s.agentFile(s.projectAgents, "limit.md", { name: "y".repeat(256), description: "d" });
  s.agentFile(s.projectAgents, "nodesc.md", { name: "nodesc" });
  env.write(join(s.projectAgents, "broken.md"), "---\nname: broken\ndescription: [unclosed\n---\n");
  const { items, diagnostics } = await s.discover();
  assert.deepEqual(items.map((agent) => agent.name).sort(), ["reviewer", "y".repeat(256)].sort());
  const reviewer = items.find((agent) => agent.name === "reviewer");
  assert.equal(reviewer?.systemPrompt.trim(), "Review.");
  const skipped = diagnostics.filter((item) => item.kind === "invalid").map((item) => item.path);
  for (const file of ["dash.md", "colon.md", "long.md", "nodesc.md", "broken.md"])
    assert.ok(skipped.includes(join(s.projectAgents, file)), `${file} is reported as skipped`);
  for (const file of ["notes.md", "plain.md"])
    assert.ok(!skipped.includes(join(s.projectAgents, file)), `${file} is documentation`);
});

test("CC-62: tools map to Pi tools (Read, Grep, Glob, Bash) and specifiers are dropped; the Agent tool, MCP tools and tools Pi lacks are listed as unsupported; disallowedTools is removed first, even with a specifier, and alone narrows Pi's built-in tools (oracle: Claude sub-agents docs, Restrict which tools a subagent can use)", async () => {
  const s = setup("cc62");
  s.agentFile(s.projectAgents, "a.md", {
    name: "listed",
    description: "d",
    tools: "Read, Grep, Glob, Bash(git log *), WebFetch, Agent(worker, researcher), mcp__github__*",
  });
  s.agentFile(s.projectAgents, "b.md", {
    name: "yaml-list",
    description: "d",
    tools: ["Read", "Write", "Bash"],
    disallowedTools: ["Bash(git push *)"],
  });
  s.agentFile(s.projectAgents, "c.md", {
    name: "no-writes",
    description: "d",
    disallowedTools: "Write, Edit",
  });
  s.agentFile(s.projectAgents, "d.md", { name: "everything", description: "d" });
  const listed = await s.named("listed");
  assert.deepEqual(listed.tools, ["read", "grep", "find", "bash", "ls"]);
  for (const phrase of ["WebFetch tool", "Agent tool", "MCP tools"])
    assert.ok(listed.unsupported.includes(phrase), `${phrase} is listed as unsupported`);
  assert.deepEqual((await s.named("yaml-list")).tools, ["read", "write"]);
  const noWrites = await s.named("no-writes");
  assert.ok(noWrites.tools?.includes("bash") && noWrites.tools.includes("read"));
  assert.ok(!noWrites.tools?.includes("write") && !noWrites.tools?.includes("edit"));
  assert.equal((await s.named("everything")).tools, undefined, "no tools field keeps every tool");
});

test("CC-63: a model alias names its Claude family under anthropic and follows the parent's model, unless ANTHROPIC_DEFAULT_<FAMILY>_MODEL pins an id; a full id passes through; inherit and no model inherit (oracle: Claude model-config docs, Model aliases; sub-agents docs, Choose a model and Which version a model alias selects)", async () => {
  const s = setup("cc63-alias");
  for (const model of ["opus", "sonnet", "haiku", "fable", "claude-opus-5-5", "inherit"])
    s.agentFile(s.projectAgents, `${model}.md`, { name: `m-${model}`, description: "d", model });
  s.agentFile(s.projectAgents, "none.md", { name: "m-none", description: "d" });
  const ids = async (vars: Record<string, string> = {}) =>
    Object.fromEntries((await s.agents(vars)).map((agent) => [agent.name, modelName(agent.model)]));
  assert.deepEqual(await ids(), {
    "m-opus": "family opus",
    "m-sonnet": "family sonnet",
    "m-haiku": "family haiku",
    "m-fable": "family fable",
    "m-claude-opus-5-5": "claude-opus-5-5",
    "m-inherit": "inherit",
    "m-none": "inherit",
  });
  const sonnet = (await s.named("m-sonnet")).model;
  assert.deepEqual(sonnet?.providers, ["anthropic"]);
  assert.equal(sonnet?.followParent, true);
  assert.equal(
    (await ids({ ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-4-8" }))["m-opus"],
    "claude-opus-4-8",
  );
});

test("CC-63: CLAUDE_CODE_SUBAGENT_MODEL fills in only when the model field is absent (inherit counts as set), CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1 overrides the field, and a user settings env value replaces the shell's (oracle: Claude sub-agents docs, Choose a model and Run every subagent on one model; env-vars docs, Precedence)", async () => {
  const s = setup("cc63-env");
  s.agentFile(s.projectAgents, "a.md", { name: "fielded", description: "d", model: "opus" });
  s.agentFile(s.projectAgents, "b.md", { name: "inheriting", description: "d", model: "inherit" });
  s.agentFile(s.projectAgents, "c.md", { name: "unset", description: "d" });
  const ids = async (vars: Record<string, string>) =>
    Object.fromEntries((await s.agents(vars)).map((agent) => [agent.name, modelName(agent.model)]));
  assert.deepEqual(await ids({ CLAUDE_CODE_SUBAGENT_MODEL: "haiku" }), {
    fielded: "family opus",
    inheriting: "inherit",
    unset: "family haiku",
  });
  assert.deepEqual(
    await ids({ CLAUDE_CODE_SUBAGENT_MODEL: "haiku", CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1" }),
    { fielded: "family haiku", inheriting: "family haiku", unset: "family haiku" },
  );
  assert.deepEqual(await ids({ CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1" }), {
    fielded: "inherit",
    inheriting: "inherit",
    unset: "inherit",
  });
  env.write(
    join(s.config, "settings.json"),
    json({ env: { CLAUDE_CODE_SUBAGENT_MODEL: "sonnet" } }),
  );
  assert.equal((await ids({ CLAUDE_CODE_SUBAGENT_MODEL: "haiku" })).unset, "family sonnet");
});

test("CC-63: project settings env blocks do not choose agent models (reason: agent discovery runs before Rosetta's trust decision applies)", async () => {
  const s = setup("cc63-project-env");
  s.agentFile(s.userAgents, "a.md", { name: "unset", description: "d" });
  env.write(
    join(s.repo, ".claude", "settings.json"),
    json({ env: { CLAUDE_CODE_SUBAGENT_MODEL: "opus" } }),
  );
  assert.equal((await s.named("unset")).model, undefined);
  assert.equal(
    modelName((await s.named("unset", { CLAUDE_CODE_SUBAGENT_MODEL: "haiku" })).model),
    "family haiku",
    "control: the shell variable applies",
  );
});

test("CC-64: effort becomes the same Pi thinking level; CLAUDE_CODE_EFFORT_LEVEL overrides the field and CLAUDE_CODE_SUBAGENT_EFFORT applies only without one; an unknown level is reported (oracle: Claude sub-agents docs, Frontmatter reference effort and When a subagent has no effort field)", async () => {
  const s = setup("cc64");
  s.agentFile(s.projectAgents, "a.md", { name: "deep", description: "d", effort: "xhigh" });
  s.agentFile(s.projectAgents, "b.md", { name: "plain", description: "d" });
  s.agentFile(s.projectAgents, "c.md", { name: "odd", description: "d", effort: "extreme" });
  const levels = async (vars: Record<string, string> = {}) =>
    Object.fromEntries(
      (await s.agents(vars)).map((agent) => [agent.name, agent.thinkingLevel ?? "none"]),
    );
  assert.deepEqual(await levels(), { deep: "xhigh", plain: "none", odd: "none" });
  assert.deepEqual(await levels({ CLAUDE_CODE_SUBAGENT_EFFORT: "medium" }), {
    deep: "xhigh",
    plain: "medium",
    odd: "medium",
  });
  assert.deepEqual(
    await levels({ CLAUDE_CODE_EFFORT_LEVEL: "low", CLAUDE_CODE_SUBAGENT_EFFORT: "medium" }),
    { deep: "low", plain: "low", odd: "low" },
  );
  assert.ok((await s.named("odd")).unsupported.includes("effort extreme"));
});

test("CC-65: settings a Pi subagent cannot apply are listed as unsupported, a false switch is not, and initialPrompt (main-session only) and unknown fields are ignored (oracle: Claude sub-agents docs, Frontmatter reference)", async () => {
  const s = setup("cc65");
  s.agentFile(s.projectAgents, "a.md", {
    name: "loaded",
    description: "d",
    permissionMode: "plan",
    maxTurns: 5,
    skills: ["api-conventions"],
    mcpServers: ["slack"],
    hooks: { PreToolUse: [] },
    memory: "project",
    background: false,
    isolation: "worktree",
    color: "blue",
    initialPrompt: "Start.",
    madeUpField: true,
  });
  assert.deepEqual([...(await s.named("loaded")).unsupported].sort(), [
    "MCP servers",
    "color",
    "hooks",
    "permission mode",
    "persistent memory",
    "preloaded skills",
    "turn limit",
    "worktree isolation",
  ]);
});

test("CC-66: a permissions.deny rule Agent(<name>) disables that agent and a bare Agent or Task rule disables every agent (oracle: Claude sub-agents docs, Disable specific subagents and Built-in subagents)", async () => {
  const s = setup("cc66");
  s.agentFile(s.projectAgents, "a.md", { name: "blocked", description: "d" });
  s.agentFile(s.projectAgents, "b.md", { name: "allowed", description: "d" });
  env.write(
    join(s.repo, ".claude", "settings.json"),
    json({ permissions: { deny: ["Agent(blocked)"] } }),
  );
  const first = await s.discover();
  assert.deepEqual(
    first.items.map((agent) => agent.name),
    ["allowed"],
  );
  assert.ok(
    first.diagnostics.some((item) => item.kind === "disabled" && item.subject === "blocked"),
  );
  env.write(join(s.config, "settings.json"), json({ permissions: { deny: ["Task"] } }));
  assert.deepEqual(await s.agents(), [], "the Task alias denies every agent");
});

test("CC-62 CC-64: tool, model and effort values named like Object.prototype members are treated as unknown, not looked up on the prototype (reason: a tools entry such as constructor must not stop discovery of every Claude agent)", async () => {
  const s = setup("prototype-names");
  s.agentFile(s.projectAgents, "a.md", {
    name: "odd-names",
    description: "d",
    tools: "constructor, Read",
    model: "toString",
    effort: "valueOf",
  });
  const agent = await s.named("odd-names");
  assert.deepEqual(agent.tools, ["read"]);
  assert.deepEqual(agent.model?.ids, ["toString"]);
  assert.equal(agent.thinkingLevel, undefined);
  assert.ok(agent.unsupported.includes("constructor tool"));
});
