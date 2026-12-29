import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, test } from "node:test";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type CodexCapture, codexCapture, placeholders } from "../support/captures.ts";
import { type CodexReplay, codexOnly, layOut, replayCodex } from "../support/codex-replay.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const echoTool: ExtensionFactory = (pi) => {
  pi.registerTool({
    name: "mcp__capture__echo",
    label: "Echo",
    description: "Echo the text back",
    parameters: Type.Object({ text: Type.String() }),
    async execute(_id, params) {
      return { content: [{ type: "text", text: params.text }], details: {} };
    },
  });
};

const replays: Array<Pick<CodexReplay, "env">> = [];
after(() => {
  for (const replay of replays) replay.env.dispose();
});

async function replay(
  capture: CodexCapture,
  responses: Parameters<typeof replayCodex>[1],
  options: Parameters<typeof replayCodex>[2] = {},
): Promise<CodexReplay> {
  const result = await replayCodex(capture, responses, options);
  replays.push(result);
  return result;
}

type Payload = Record<string, unknown>;
const keysOf = (value: unknown) => Object.keys((value ?? {}) as Payload);
const ours = (rosetta: CodexReplay, event: string) =>
  rosetta.runs.filter((run) => run.event === event).map((run) => (run.input ?? {}) as Payload);
const theirs = (capture: CodexCapture, event: string) =>
  capture.hooks.filter((hook) => hook.event === event).map((hook) => hook.payload as Payload);

/** Which handlers ran, by event and mark, whatever order parallel handlers finished in. */
const ran = (runs: ReadonlyArray<{ event: string; mark?: string | undefined }>) =>
  runs.map((run) => `${run.event}#${run.mark ?? ""}`).sort();

function sameKeys(rosetta: CodexReplay, capture: CodexCapture) {
  for (const event of new Set(capture.hooks.map((hook) => hook.event))) {
    const mine = ours(rosetta, event);
    const recorded = theirs(capture, event);
    assert.equal(mine.length, recorded.length, `${event} fired as often as in the capture`);
    for (const [index, payload] of recorded.entries())
      assert.deepEqual(keysOf(mine[index]), keysOf(payload), `${event}[${index}] keys and order`);
  }
}

/** What the model read for each captured tool call, without code mode's script wrapper. */
function capturedToolTexts(capture: CodexCapture): string[] {
  return capture.transcript
    .filter((item) => item.type === "custom_tool_call_output")
    .map((item) => {
      const [, body = ""] = item.output as string[];
      return body.replace(/^Script error:\n/, "");
    });
}

/** The model-visible messages Codex recorded, with the replay's paths in place of the capture's. */
function capturedMessages(rosetta: CodexReplay, capture: CodexCapture, role: string): string[] {
  return capture.transcript
    .filter((item) => item.type === "message" && item.role === role)
    .map((item) => placeholders((item.content as string[]).join(""), rosetta.pairs) as string);
}

const lastRequest = (rosetta: CodexReplay) => rosetta.requests.at(-1) ?? [];
const toolResults = (rosetta: CodexReplay) =>
  lastRequest(rosetta)
    .filter((message) => message.role === "toolResult")
    .map((message) => message.text);
const shellPrompt =
  (text = "hello") =>
  () => [toolTurn("bash", { command: "cat notes.txt" }), reply(text)];

test("CX-17 CX-10 CX-13 X-25@codex X-26@codex X-27@codex: every Codex event of a shell turn sends the captured keys in the captured order and fires in the captured sequence, with permission_mode bypassPermissions, source startup, the Bash tool_input and raw output, stop_hook_active false and SessionEnd reason other (oracle: codex 0.180.0 capture lifecycle)", async () => {
  const capture = codexCapture("lifecycle");
  const rosetta = await replay(capture, shellPrompt());
  assert.deepEqual(
    rosetta.runs.map((run) => run.event),
    capture.hooks.map((hook) => hook.event),
  );
  sameKeys(rosetta, capture);
  const fields = [
    "permission_mode",
    "source",
    "tool_name",
    "tool_input",
    "tool_response",
    "stop_hook_active",
    "last_assistant_message",
    "reason",
  ];
  for (const [index, hook] of capture.hooks.entries()) {
    const mine = rosetta.runs[index]?.input ?? {};
    for (const field of fields)
      if (field in (hook.payload as object))
        assert.deepEqual(mine[field], (hook.payload as Payload)[field], `${hook.event}.${field}`);
  }
  assert.deepEqual(rosetta.toolTexts, capturedToolTexts(capture));
});

test("CX-14 CX-18: Pi write and edit calls reach Codex hooks as apply_patch with the captured patch text, select the apply_patch, Write and Edit matchers, and report Codex's exec-format result naming the added and modified file (oracle: codex 0.180.0 capture apply-patch)", async () => {
  const capture = codexCapture("apply-patch");
  const rosetta = await replay(capture, () => [
    toolTurn("write", { path: "out.txt", content: "one\n" }),
    toolTurn("edit", { path: "out.txt", edits: [{ oldText: "one", newText: "two" }] }),
    reply("DONE"),
  ]);
  assert.deepEqual(ran(rosetta.runs), ran(capture.hooks));
  sameKeys(rosetta, capture);
  const wall = (value: unknown) =>
    typeof value === "string"
      ? value.replace(/Wall time: [0-9.]+ seconds/, "Wall time: N seconds")
      : value;
  const facts = (payloads: Payload[]) =>
    payloads
      .map((payload) =>
        JSON.stringify([payload.tool_name, payload.tool_input, wall(payload.tool_response)]),
      )
      .sort();
  for (const event of ["PreToolUse", "PostToolUse"])
    assert.deepEqual(facts(ours(rosetta, event)), facts(theirs(capture, event)), event);
  for (const response of ours(rosetta, "PostToolUse").map((payload) => payload.tool_response))
    assert.match(String(response), /\nWall time: \d+(\.\d)? seconds\n/);
});

test("CX-19: a PreToolUse deny skips the call and the model reads Codex's block text for the reason; PostToolUse does not fire and Stop still does (oracle: codex 0.180.0 capture pre-tool-deny)", async () => {
  const capture = codexCapture("pre-tool-deny");
  const rosetta = await replay(capture, shellPrompt(""));
  assert.deepEqual(ran(rosetta.runs), ran(capture.hooks));
  assert.deepEqual(rosetta.toolTexts, []);
  assert.deepEqual(toolResults(rosetta), capturedToolTexts(capture));
});

test("CX-19: a PreToolUse deny on an MCP tool reads 'Tool call blocked by PreToolUse hook: <reason>. Tool: <name>', the reason's trailing period dropped (oracle: codex 0.180.0 capture pre-tool-deny-mcp)", async () => {
  const capture = codexCapture("pre-tool-deny-mcp");
  const rosetta = await replay(
    capture,
    () => [toolTurn("mcp__capture__echo", { text: "hello" }), reply("blocked")],
    { extensions: [echoTool], tools: ["mcp__capture__echo"] },
  );
  assert.deepEqual(ran(rosetta.runs), ran(capture.hooks));
  assert.deepEqual(toolResults(rosetta), capturedToolTexts(capture).slice(-1));
});

test("CX-19 CX-33: a PreToolUse hook that exits 2 with stderr blocks the call with the same block text, and one that exits 2 with empty stderr lets the call run (oracle: codex 0.180.0 captures pre-tool-exit-2, pre-tool-exit-2-empty)", async () => {
  const blocked = codexCapture("pre-tool-exit-2");
  const stopped = await replay(blocked, shellPrompt(""));
  assert.deepEqual(ran(stopped.runs), ran(blocked.hooks));
  assert.deepEqual(toolResults(stopped), capturedToolTexts(blocked));
  const empty = codexCapture("pre-tool-exit-2-empty");
  const ranAnyway = await replay(empty, shellPrompt());
  assert.deepEqual(ran(ranAnyway.runs), ran(empty.hooks));
  assert.deepEqual(ranAnyway.toolTexts, capturedToolTexts(empty));
});

test("CX-19 X-19@codex: a PreToolUse updatedInput rewrites the command that runs, and PostToolUse sees the rewritten input and its output (oracle: codex 0.180.0 capture pre-tool-updated-input)", async () => {
  const capture = codexCapture("pre-tool-updated-input");
  const rosetta = await replay(capture, shellPrompt());
  const post = ours(rosetta, "PostToolUse")[0];
  const recorded = theirs(capture, "PostToolUse")[0];
  assert.deepEqual(post?.tool_input, recorded?.tool_input);
  assert.equal(post?.tool_response, recorded?.tool_response);
  assert.deepEqual(rosetta.toolTexts, capturedToolTexts(capture));
});

test("CX-19 CX-17: a PostToolUse decision block replaces what the model reads with the reason, and Stop's last_assistant_message is null after the empty reply that follows (oracle: codex 0.180.0 capture post-tool-block)", async () => {
  const capture = codexCapture("post-tool-block");
  const rosetta = await replay(capture, shellPrompt(""));
  assert.deepEqual(ran(rosetta.runs), ran(capture.hooks));
  assert.deepEqual(toolResults(rosetta), capturedToolTexts(capture));
  assert.equal(theirs(capture, "Stop")[0]?.last_assistant_message, null);
  assert.equal(ours(rosetta, "Stop")[0]?.last_assistant_message, null);
});

test("CX-19: PostToolUse additionalContext reaches the model as its own message holding just the text, and the tool output is unchanged (oracle: codex 0.180.0 capture post-tool-context)", async () => {
  const capture = codexCapture("post-tool-context");
  const rosetta = await replay(capture, shellPrompt());
  const request = lastRequest(rosetta);
  const result = request.findIndex((message) => message.role === "toolResult");
  assert.equal(request[result]?.text, capturedToolTexts(capture)[0]);
  assert.deepEqual(
    request.slice(result + 1).map((message) => message.text),
    capturedMessages(rosetta, capture, "developer").filter((text) => text.includes("TOKEN")),
  );
});

test("CX-19: a UserPromptSubmit block keeps the prompt from the model, so no model request and no Stop follow, and SessionEnd still fires (oracle: codex 0.180.0 capture prompt-block)", async () => {
  const capture = codexCapture("prompt-block");
  const rosetta = await replay(capture, () => [reply("START")]);
  assert.deepEqual(ran(rosetta.runs), ran(capture.hooks));
  assert.equal(rosetta.requests.length, 0);
});

test("CX-19: UserPromptSubmit additionalContext follows the prompt as its own message holding just the text (oracle: codex 0.180.0 capture prompt-context)", async () => {
  const capture = codexCapture("prompt-context");
  const rosetta = await replay(capture, () => [reply("CONTEXT")]);
  const prompt = capturedMessages(rosetta, capture, "user").at(-1);
  const context = capturedMessages(rosetta, capture, "developer").at(-1);
  assert.deepEqual(
    lastRequest(rosetta)
      .filter((message) => message.role !== "system")
      .map((message) => message.text),
    [prompt, context],
  );
});

test("CX-19 X-29@codex: a Stop block and a Stop exit 2 continue the turn with Codex's hook_prompt message, numbered by the handler's place in Codex's event-ordered hook list, a quote in the hook file's path escaped as &quot;, and the next Stop sees stop_hook_active true (oracle: codex 0.180.0 captures stop-block, stop-exit-2)", async () => {
  for (const [name, again] of [
    ["stop-block", "AGAIN"],
    ["stop-exit-2", "EXITTWO"],
    ["stop-block-quoted-source", "AGAIN"],
  ] as const) {
    const capture = codexCapture(name);
    const rosetta = await replay(capture, () => [reply("START"), reply(again)]);
    assert.deepEqual(ran(rosetta.runs), ran(capture.hooks), name);
    const stopFacts = (payloads: Payload[]) =>
      payloads.map((payload) => [payload.stop_hook_active, payload.last_assistant_message]);
    assert.deepEqual(stopFacts(ours(rosetta, "Stop")), stopFacts(theirs(capture, "Stop")), name);
    const hookPrompts = (texts: string[]) =>
      texts.filter((text) => text.startsWith("<hook_prompt"));
    assert.deepEqual(
      hookPrompts(lastRequest(rosetta).map((message) => message.text)),
      hookPrompts(capturedMessages(rosetta, capture, "user")),
      name,
    );
  }
});

test("CX-19: SessionStart additionalContext reaches the model before the prompt (oracle: codex 0.180.0 capture session-start-context)", async () => {
  const capture = codexCapture("session-start-context");
  const rosetta = await replay(capture, () => [reply("OK")]);
  const [context] = capturedMessages(rosetta, capture, "developer").filter((text) =>
    text.includes("TOKEN"),
  );
  assert.ok(context);
  assert.ok(rosetta.session.observed.systemPrompts[0]?.includes(context));
});

test("CX-21 X-16@codex: hooks run in the session's working directory, a subfolder of the project here, their payload cwd names it, and their environment is the process's with only what the shell sets added (oracle: codex 0.180.0 capture hook-cwd)", async () => {
  const capture = codexCapture("hook-cwd");
  const rosetta = await replay(capture, () => [toolTurn("bash", { command: "pwd" }), reply("x")]);
  assert.deepEqual(ran(rosetta.runs), ran(capture.hooks));
  const cwd = placeholders(capture.cwd, rosetta.pairs);
  for (const hook of capture.hooks) assert.equal(hook.cwd, capture.cwd);
  for (const run of rosetta.runs) {
    assert.equal(run.cwd, cwd, run.event);
    assert.equal(run.input?.cwd, cwd, run.event);
  }
  const shell = ["PWD", "OLDPWD", "SHLVL", "LOGNAME", "_"];
  const launched = ["PATH", "HOME", "CODEX_HOME", "USER", "SHELL", "LANG", "TERM", "TMPDIR"];
  const added = (env: Record<string, string>, base: readonly string[]) =>
    Object.keys(env).filter((key) => !base.includes(key) && !shell.includes(key));
  for (const hook of capture.hooks) assert.deepEqual(added(hook.env, launched), [], hook.event);
  const login = spawnSync(process.env.SHELL || "/bin/sh", ["-lc", "env"], { encoding: "utf8" });
  const profile = [...login.stdout.matchAll(/^([A-Za-z_]\w*)=/gm)].map((match) => match[1] ?? "");
  for (const run of rosetta.runs)
    assert.deepEqual(added(run.env, [...Object.keys(process.env), ...profile]), [], run.event);
});

test("CX-7 CX-27: hooks.json and config.toml [hooks] in one layer both run, and rosetta reports Codex's warning about the two representations (oracle: codex 0.180.0 capture hooks-both-files)", async () => {
  const capture = codexCapture("hooks-both-files");
  const rosetta = await replay(capture, () => [reply("OK")]);
  assert.deepEqual(ran(rosetta.runs), ran(capture.hooks));
  const codex = await loadHarness("codex");
  const messages = codex.hooks
    .discover(discoveryContext(rosetta.env))
    .diagnostics.map((item) => item.message);
  for (const warning of capture.hookList?.after.warnings ?? [])
    assert.ok(messages.includes(placeholders(warning, rosetta.pairs) as string), warning);
});

test("CX-8: features.hooks = false and features.codex_hooks = false each switch every hook off, and hooks = true wins over codex_hooks = false (oracle: codex 0.180.0 captures features-off, features-legacy-off, features-alias)", async () => {
  for (const name of ["features-off", "features-legacy-off", "features-alias"]) {
    const capture = codexCapture(name);
    const rosetta = await replay(capture, () => [reply("OK")]);
    assert.deepEqual(ran(rosetta.runs), ran(capture.hooks), name);
  }
});

test("CX-7 CX-28 X-2@codex X-11@codex: project .codex hooks.json and config.toml layers from the project root down to the working directory run in a trusted project, and only user hooks run when trust_level is untrusted or unset (oracle: codex 0.180.0 captures project-trusted, project-untrusted, project-unset)", async () => {
  for (const name of ["project-trusted", "project-untrusted", "project-unset"]) {
    const capture = codexCapture(name);
    const rosetta = await replay(capture, () => [reply("OK")]);
    assert.deepEqual(ran(rosetta.runs), ran(capture.hooks), name);
  }
});

test("CX-26 X-11@codex: exactly the handlers Codex ran under the trust records it wrote run, including ones trusted under a sibling's hash that differs only in timeout, workspace-roots false, the default context limit or a clamped timeout, and none that is untrusted, disabled or changed in matcher, blocking, roots, limit, status or async (oracle: codex 0.180.0 capture hook-trust)", async () => {
  const capture = codexCapture("hook-trust");
  const rosetta = await replay(capture, shellPrompt());
  assert.deepEqual(ran(rosetta.runs), ran(capture.hooks));
});

/** A resource scenario laid out for Pi, with Pi's loaded skills and context files and the first request's system prompt. */
async function loadResources(capture: CodexCapture) {
  const laid = layOut(capture);
  replays.push(laid);
  const cwd = placeholders(capture.cwd, laid.pairs) as string;
  const session = await startSession({
    env: laid.env,
    cwd,
    responses: [reply("OK")],
    extension: await codexOnly(),
  });
  await session.prompt("go");
  const loader = session.session.resourceLoader;
  const result = {
    ...laid,
    cwd,
    skills: loader.getSkills().skills.map((skill) => ({ name: skill.name, path: skill.filePath })),
    contextFiles: loader.getAgentsFiles().agentsFiles,
    systemPrompt: session.observed.systemPrompts[0] ?? "",
  };
  await session.end();
  return result;
}

function promptInput(capture: CodexCapture, dir: string) {
  const input = capture.promptInput?.[dir];
  if (!input) throw new Error(`${capture.scenario} has no prompt input for ${JSON.stringify(dir)}`);
  return input;
}

/** The global and project parts of Codex's AGENTS.md message. */
function agentsMessage(capture: CodexCapture, dir: string) {
  const text = promptInput(capture, dir)
    .messages.filter((item) => item.role === "user")
    .flatMap((item) => item.content as string[])
    .find((part) => part.startsWith("# AGENTS.md instructions"));
  const body = /<INSTRUCTIONS>\n([\s\S]*?)\n<\/INSTRUCTIONS>/.exec(text ?? "")?.[1] ?? "";
  const [global = "", project = ""] = body.split("\n\n--- project-doc ---\n\n");
  return {
    global: global.trim(),
    project: project
      .split("\n\n")
      .map((part) => part.trim())
      .filter(Boolean),
  };
}

test("CX-2 CX-3 X-11@codex: Codex's global instructions, AGENTS.md after a blank AGENTS.override.md, reach the model in every trust state, and the project files Pi loads are the ones Codex reads in a trusted or unset project, per directory the override before AGENTS.md with an empty override shadowing it; an untrusted project gets no project docs from Codex (oracle: codex 0.180.0 captures agents-md-trusted, agents-md-untrusted, agents-md-unset)", async () => {
  for (const name of ["agents-md-trusted", "agents-md-unset", "agents-md-untrusted"]) {
    const capture = codexCapture(name);
    const pi = await loadResources(capture);
    const codex = agentsMessage(capture, "pkg/sub");
    assert.equal(codex.global, "home agents", name);
    assert.ok(pi.systemPrompt.includes(`\n${codex.global}`), name);
    if (name === "agents-md-untrusted") {
      assert.deepEqual(codex.project, [], name);
      continue;
    }
    assert.deepEqual(
      pi.contextFiles.map((file) => file.content.trim()).filter(Boolean),
      codex.project,
      name,
    );
  }
});

/** Codex's skill list as absolute paths, read through the prompt's skill-roots table. */
function codexSkillPaths(
  rosetta: { pairs: Array<[string, string]> },
  capture: CodexCapture,
  dir: string,
) {
  const text = promptInput(capture, dir)
    .messages.flatMap((item) => (item.content as string[] | undefined) ?? [])
    .find((part) => part.startsWith("<skills_instructions>"));
  const roots = new Map(
    [...(text ?? "").matchAll(/^- `(r\d+)` = `(.*)`$/gm)].map((match) => [
      match[1] as string,
      placeholders(match[2], rosetta.pairs) as string,
    ]),
  );
  return [...(text ?? "").matchAll(/^- (\S+): \(file: (r\d+)\/(.*)\)$/gm)].map((match) => ({
    name: match[1] as string,
    path: `${roots.get(match[2] as string)}/${match[3]}`,
  }));
}

test("CX-4 CX-34 X-8@codex: Pi loads the skills Codex lists from project .codex/skills folders, CODEX_HOME/skills and the .agents/skills folders, six folders deep but not seven, skipping hidden folders, following a symlinked skill, finding a skill nested in another, and loading project .codex/skills whether or not Codex trusts the project; [skills.bundled] enabled = false drops .system (oracle: codex 0.180.0 captures skills-trusted, skills-untrusted, skills-bundled-off)", async () => {
  for (const [name, dir] of [
    ["skills-trusted", "pkg/sub"],
    ["skills-untrusted", "pkg/sub"],
    ["skills-bundled-off", ""],
  ] as const) {
    const capture = codexCapture(name);
    const pi = await loadResources(capture);
    const system = `${pi.env.codexHome}/skills/.system/`;
    const own = (skills: Array<{ name: string; path: string }>) =>
      skills.filter((skill) => !skill.path.startsWith(system));
    const codex = own(codexSkillPaths(pi, capture, dir));
    const loaded = own(pi.skills);
    assert.deepEqual(
      [...new Set(loaded.map((skill) => skill.name))].sort(),
      [...new Set(codex.map((skill) => skill.name))].sort(),
      name,
    );
    const paths = new Set(codex.map((skill) => skill.path));
    for (const skill of loaded) assert.ok(paths.has(skill.path), `${name}: ${skill.path}`);
    if (name === "skills-bundled-off")
      assert.equal(
        pi.skills.some((skill) => skill.path.startsWith(system)),
        false,
      );
  }
});

/** The custom roles Codex offers spawn_agent, without its compiled-in default, explorer and worker. */
function codexRoles(capture: CodexCapture): Array<[string, string]> {
  const text = promptInput(capture, "").agentTypes ?? "";
  return [...text.matchAll(/^([\w-]+): \{\n([\s\S]*?)\n\}$/gm)]
    .map((match) => [match[1] as string, match[2] as string] as [string, string])
    .filter(([role]) => !["default", "explorer", "worker"].includes(role));
}

test("CX-35 CX-36 CX-38 CX-42: rosetta offers the roles Codex offers, with Codex's descriptions: role files anywhere below CODEX_HOME/agents and an [agents.<name>] table, a project .codex/agents role replacing a home role of the same name in a trusted project only, and no role from a file without developer_instructions or a non-.toml file; Codex's compiled-in roles are not returned (oracle: codex 0.180.0 captures agent-roles-trusted, agent-roles-untrusted, agent-roles-none)", async () => {
  const codex = await loadHarness("codex");
  for (const name of ["agent-roles-trusted", "agent-roles-untrusted", "agent-roles-none"]) {
    const capture = codexCapture(name);
    const laid = layOut(capture);
    replays.push(laid);
    const found = codex.agents(discoveryContext(laid.env));
    assert.deepEqual(
      found.items.map((agent) => [agent.name, agent.description]).sort(),
      codexRoles(capture).sort(),
      name,
    );
  }
});
