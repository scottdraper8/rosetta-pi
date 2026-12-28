import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import type { DiscoveryContext, FileAccess, Harness } from "../../src/harnesses/types.ts";
import { type ClaudeCapture, claudeCapture, placeholders } from "../support/captures.ts";
import { createTestEnv, type TestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";
import { importSource } from "../support/source.ts";

const envs: TestEnv[] = [];
after(() => {
  for (const env of envs) env.dispose();
});

interface Layout {
  capture: ClaudeCapture;
  claude: Harness;
  ctx: DiscoveryContext;
  project: string;
  cwd: string;
  back: (value: unknown) => unknown;
}

async function layout(scenario: string): Promise<Layout> {
  const capture = claudeCapture(scenario);
  const env = createTestEnv();
  envs.push(env);
  const base = join(env.root, "capture");
  const project = join(base, "project");
  mkdirSync(project, { recursive: true });
  execFileSync("git", ["init", "--quiet", project], { stdio: "ignore" });
  for (const [file, text] of Object.entries(capture.files)) env.write(join(project, file), text);
  for (const [file, text] of Object.entries(capture.home ?? {}))
    env.write(join(env.home, file), text);
  for (const [file, text] of Object.entries(capture.outside ?? {}))
    env.write(join(base, file), text);
  const cwd = capture.cwd.replace("<project>", project);
  const pairs: [string, string][] = [
    [project, "<project>"],
    [env.home, "<home>"],
    [base, "<capture>"],
  ];
  return {
    capture,
    claude: await loadHarness("claude"),
    ctx: discoveryContext(env, { cwd }),
    project,
    cwd,
    back: (value) => placeholders(value, pairs),
  };
}

interface Instruction {
  path: string;
  content: string;
}

function attachments(capture: ClaudeCapture, type: string): Record<string, unknown>[] {
  return capture.context
    .map((entry) => entry.attachment as Record<string, unknown> | undefined)
    .filter((attachment): attachment is Record<string, unknown> => attachment?.type === type);
}

function instructions(capture: ClaudeCapture): Instruction[] {
  const [found] = attachments(capture, "instructions");
  assert.ok(found, `${capture.scenario} captured the instructions sent at launch`);
  return (found.files as Instruction[]).map(({ path, content }) => ({ path, content }));
}

function launchRules(l: Layout): Instruction[] {
  return l.claude
    .rules(l.ctx)
    .items.filter((rule) => rule.trigger.kind === "always")
    .map((rule) => ({ path: l.back(rule.path) as string, content: rule.body.trim() }));
}

const RULES_DIR = "<project>/.claude/rules/";

function rulesAsSet(list: Instruction[]): Instruction[] {
  const rules = list.filter((item) => item.path.startsWith(RULES_DIR));
  const sorted = [...rules].sort((a, b) => a.path.localeCompare(b.path));
  let next = 0;
  return list.map((item) =>
    item.path.startsWith(RULES_DIR) ? (sorted[next++] as Instruction) : item,
  );
}

test("CC-2 CC-3 CC-4 CC-5 CC-7 X-2@claude X-5@claude: launched in pkg/inner, the instructions load as the capture lists them: user CLAUDE.md and rules, every CLAUDE.md from above the repo down, the project's .claude/rules, CLAUDE.local.md after them, pkg's rules, then pkg/inner/CLAUDE.md; HTML comments and rule frontmatter are dropped, a paths rule waits, AGENTS.md stays out and imports outside the launch folder are not followed (oracle: claude 2.1.358 capture memory-layout, the instructions attachment; reason: Claude lists .claude/rules in directory order, so that block compares as a set)", async () => {
  const l = await layout("memory-layout");
  assert.deepEqual(rulesAsSet(launchRules(l)), rulesAsSet(instructions(l.capture)));
});

test("CC-8: from the repo root, @imports expand right after the importing file up to 4 hops, skipping code spans, fenced blocks, missing files and a home import that needs approval, a rule's imports follow the rule, and a file imported twice loads once (oracle: claude 2.1.358 capture memory-imports, the instructions attachment)", async () => {
  const l = await layout("memory-imports");
  assert.deepEqual(launchRules(l), instructions(l.capture));
});

function access(l: Layout, toolName: string, input: Record<string, unknown>): FileAccess {
  const path = typeof input.path === "string" ? resolve(l.cwd, input.path) : undefined;
  return {
    toolName,
    input,
    output: path ? readFileSync(path, "utf8") : "h\n",
    resolvePath: (raw) => resolve(l.cwd, raw),
    contextWindow: 200_000,
    model: "claude-haiku-4-5",
  };
}

function onAccess(l: Layout, toolName: string, input: Record<string, unknown>): Instruction[] {
  return l.claude
    .rulesOnAccess(l.ctx, access(l, toolName, input))
    .items.map((rule) => ({ path: l.back(rule.path) as string, content: rule.body }));
}

test("CC-58: with no CLAUDE.md anywhere, AGENTS.md and .claude/AGENTS.md load from the launch folder and above, AGENTS.override.md and .agents/AGENTS.md do not, and a subfolder's AGENTS.md loads when a file in it is read (oracle: claude 2.1.358 capture agents-md, the instructions attachment and the context the Read added)", async () => {
  const l = await layout("agents-md");
  assert.deepEqual(launchRules(l), instructions(l.capture));
  const [added] = attachments(l.capture, "hook_additional_context");
  const [text] = (added?.content as string[] | undefined) ?? [];
  const nested = /^Contents of (.+):\n\n([\s\S]*)$/.exec(text ?? "");
  assert.ok(nested, "the capture shows the nested AGENTS.md");
  assert.deepEqual(onAccess(l, "read", { path: "sub/f.txt" }), [
    { path: nested[1], content: nested[2] },
  ]);
});

test("CC-4 CC-6 X-4@claude X-8@claude: reading a file loads its folder's CLAUDE.md and CLAUDE.local.md and the folder's skills, an AGENTS.md-only folder adds nothing while a CLAUDE.md exists, paths rules given as a YAML list or a comma string load on a matching read, and a shell cat of one file loads that file's CLAUDE.md (oracle: claude 2.1.358 capture nested-memory, nested_memory and skill_listing attachments in order)", async () => {
  const l = await layout("nested-memory");
  assert.deepEqual(launchRules(l), instructions(l.capture));
  const loaded = [
    ...onAccess(l, "read", { path: "sub/f.txt" }),
    ...onAccess(l, "read", { path: "agentsonly/g.txt" }),
    ...onAccess(l, "read", { path: "src/x.ts" }),
    ...onAccess(l, "read", { path: "src/y.py" }),
    ...onAccess(l, "bash", { command: `cat ${join(l.project, "deep", "h.txt")}` }),
  ];
  assert.deepEqual(
    loaded,
    attachments(l.capture, "nested_memory").map((attachment) => {
      const content = attachment.content as { content: string };
      return { path: attachment.path as string, content: content.content };
    }),
  );
  const skills = l.claude.skillsOnAccess?.(l.ctx, access(l, "read", { path: "sub/f.txt" })).items;
  const [listing] = attachments(l.capture, "skill_listing");
  assert.deepEqual(
    skills?.map((skill) => `- ${skill.name}: ${skill.description}`),
    [String(listing?.content).replace(/ \(from .*\)$/, "")],
  );
  assert.equal(skills?.[0]?.directory, "sub");
});

function listingLines(capture: ClaudeCapture): Map<string, string> {
  const [listing] = attachments(capture, "skill_listing");
  const lines = String(listing?.content ?? "").split("\n");
  return new Map(
    lines.flatMap((line) => {
      const found = /^- (\S+)(?: \([^)]*\))?: (.*)$/.exec(line);
      return found ? [[found[1] as string, found[2] as string]] : [];
    }),
  );
}

test("CC-9 X-8@claude X-10@claude: launched in pkg, the skill folders that load are the user's, pkg's and the repo root's, one level deep, with the user's dup first; a nested group, a lazy subfolder skill and a skill above the repo do not load (oracle: claude 2.1.358 capture resources, init skills and the skill listing, compared by skill folder)", async () => {
  const l = await layout("resources");
  const { discoverResources } =
    await importSource<typeof import("../../src/sources.ts")>("sources.ts");
  const found = discoverResources([l.claude], l.cwd, true, [], []);
  const folders = [...new Set(found.skillPaths.map((path) => basename(dirname(path))))];
  const init = new Set(
    (l.capture.messages.find((message) => message.subtype === "init")?.skills as string[]) ?? [],
  );
  const listed = listingLines(l.capture);
  const own = new Set(
    [...Object.keys(l.capture.files), ...Object.keys(l.capture.home ?? {})].flatMap((file) => {
      const found = /(?:^|\/)\.claude\/skills\/([^/]+)\/SKILL\.md$/.exec(file);
      return found ? [found[1] as string] : [];
    }),
  );
  const captured = [...own].filter((name) => init.has(name) || listed.has(name));
  assert.deepEqual([...folders].sort(), [...captured].sort());
  const dup = found.skillPaths.find((path) => basename(dirname(path)) === "dup");
  assert.equal(l.back(dup), "<home>/.claude/skills/dup/SKILL.md");
  assert.match(readFileSync(dup as string, "utf8"), new RegExp(listed.get("dup") ?? "missing"));
});

test("CC-10 X-9@claude: commands load from the user's and the repo's .claude/commands, a subfolder namespaces its files, a skill of the same name hides a command, and a command without a description takes its first paragraph (oracle: claude 2.1.358 capture resources, slash commands and the skill listing)", async () => {
  const l = await layout("resources");
  const commands = l.claude.commands(l.ctx).items;
  const listed = listingLines(l.capture);
  const captured = [...listed].filter(([, description]) => description.includes("PLANT-COMMAND"));
  assert.deepEqual(
    commands.map((command) => [command.name, command.description]).sort(),
    captured.sort(),
  );
});

test("CC-60 CC-61: subagents load from the user's folder and every project .claude/agents up to the repo root, recursively, named by their name field; the closest copy of a name wins, and files without frontmatter or a description are skipped (oracle: claude 2.1.358 capture resources, the agent listing)", async () => {
  const l = await layout("resources");
  const [listing] = attachments(l.capture, "agent_listing_delta");
  const captured = ((listing?.addedLines as string[]) ?? []).map((line) => {
    const found = /^- (\S+): (.*) \(Tools: All tools\)$/.exec(line);
    assert.ok(found, line);
    return [found[1], found[2]];
  });
  const first = new Map<string, string>();
  for (const agent of l.claude.agents(l.ctx).items)
    if (!first.has(agent.name)) first.set(agent.name, agent.description);
  assert.deepEqual([...first].sort(), captured.sort());
});
