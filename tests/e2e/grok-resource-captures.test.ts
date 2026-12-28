import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import type { Harness } from "../../src/harnesses/types.ts";
import type { Resources } from "../../src/sources.ts";
import { grokCapture, placeholders } from "../support/captures.ts";
import { createTestEnv, type TestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";
import { importSource, repoRoot } from "../support/source.ts";

interface Inspect {
  projectInstructions: Array<{ path: string; scope: string; vendor?: string }>;
  skills: Array<{
    name: string;
    description: string;
    userInvocable: boolean;
    disabled?: boolean;
    vendor?: string;
    source: { type: string; path?: string };
  }>;
}

interface ResourceCapture {
  cwd: string;
  files: Record<string, string>;
  links?: Record<string, string>;
  outside?: Record<string, string>;
  grokHome?: Record<string, string>;
  worktree?: string;
  inspect: Inspect;
  inspectFrom?: Record<string, Inspect>;
  messages: Array<{ subtype?: string; skills?: string[] }>;
}

interface Layout {
  env: TestEnv;
  grok: Harness;
  project: string;
  cwd: string;
  local: (value: string) => string;
  resources: (trusted?: boolean) => Resources;
}

const capture = (scenario: string) => grokCapture(scenario) as unknown as ResourceCapture;

async function layout(scenario: string, project: (env: TestEnv) => string): Promise<Layout> {
  const c = capture(scenario);
  const env = createTestEnv();
  const root = project(env);
  const base = dirname(root);
  const grokHome = c.grokHome ? join(base, "grok-home") : env.grokHome;
  const pairs: Array<[string, string]> = [
    ["<project>", root],
    ["<grok-home>", grokHome],
    ["<capture>", base],
  ];
  const local = (value: string) => placeholders(value, pairs) as string;
  for (const [file, text] of Object.entries(c.files)) env.write(join(root, file), local(text));
  for (const [file, text] of Object.entries(c.outside ?? {})) env.write(join(base, file), text);
  for (const [file, text] of Object.entries(c.grokHome ?? {}))
    env.write(join(grokHome, file), local(text));
  for (const [link, target] of Object.entries(c.links ?? {})) {
    mkdirSync(dirname(join(root, link)), { recursive: true });
    symlinkSync(target, join(root, link));
  }
  if (c.worktree) {
    mkdirSync(join(base, c.worktree), { recursive: true });
    execFileSync("git", ["config", "core.worktree", join(base, c.worktree)], { cwd: root });
  }
  if (c.grokHome) process.env.GROK_HOME = grokHome;
  const cwd = local(c.cwd);
  const grok = await loadHarness("grok");
  const { discoverResources } =
    await importSource<typeof import("../../src/sources.ts")>("sources.ts");
  return {
    env,
    grok,
    project: root,
    cwd,
    local,
    resources: (trusted = true) => discoverResources([grok], cwd, trusted, [], []),
  };
}

const lower = (paths: readonly string[]) => paths.map((path) => path.toLowerCase());

const caseInsensitive = (dir: string) => existsSync(join(dir, "PACKAGE.JSON"));

const samePaths = (actual: readonly string[], expected: readonly string[]) => {
  if (caseInsensitive(repoRoot)) assert.deepEqual(lower(actual), lower(expected));
  else assert.deepEqual(lower(actual).sort(), lower(expected).sort());
};

const frontName = (file: string) => {
  const text = readFileSync(file, "utf8");
  const name = /^---\n[\s\S]*?^name:\s*(.+)$[\s\S]*?^---$/m.exec(text)?.[1];
  const normal = name
    ?.replace(/^"|"$/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "");
  return normal || basename(dirname(file));
};

const effectiveSkills = (paths: readonly string[]) => {
  const byName = new Map<string, string>();
  for (const path of paths) if (!byName.has(frontName(path))) byName.set(frontName(path), path);
  return byName;
};

const initSkills = (c: ResourceCapture) =>
  new Set(c.messages.find((m) => m.subtype === "init")?.skills ?? []);

test("GK-2 GK-71 GK-72 GK-73: from a subfolder and from the repo root Grok's own instruction files and .grok/rules load in the captured order, gitignored and Claude or Cursor files do not load, and a rule's frontmatter is dropped (oracle: grok 2.0.30 capture resources-layout, inspect.projectInstructions from <project>/pkg and <project>: vendor-less entries in this order, no gitignored CLAUDE.local.md or .grok/rules/ignored.md, and .grok/rules/a.md at sizeBytes 24, its body alone)", async () => {
  const c = capture("resources-layout");
  const l = await layout("resources-layout", (env) => env.repo);
  try {
    for (const [from, inspect] of [
      [l.cwd, c.inspect],
      [l.project, c.inspectFrom?.[""]],
    ] as const) {
      assert.ok(inspect, "precondition: an inspect from the repo root");
      const rules = l.grok.rules(discoveryContext(l.env, { cwd: from }));
      const project = rules.items.filter((rule) => rule.scope === "project");
      const own = inspect.projectInstructions.filter((entry) => !entry.vendor);
      samePaths(
        project.map((rule) => rule.path),
        own.map((entry) => l.local(entry.path)),
      );
      for (const entry of inspect.projectInstructions.filter((e) => e.vendor)) {
        const path = l.local(entry.path);
        assert.ok(
          rules.diagnostics.some(
            (d) => d.kind === "unsupported" && d.path !== undefined && path.startsWith(d.path),
          ),
          `${path} is reported as Grok's Claude or Cursor compatibility`,
        );
      }
      for (const ignored of ["CLAUDE.local.md", ".grok/rules/ignored.md"])
        assert.ok(
          rules.diagnostics.some(
            (d) => d.kind === "skipped" && d.path === join(l.project, ignored),
          ),
          `${ignored} is skipped as gitignored`,
        );
      const a = project.find((rule) => rule.path.endsWith("a.md"));
      assert.equal(a?.body, "rule a with frontmatter");
    }
  } finally {
    l.env.dispose();
  }
});

test("GK-3 X-8@grok: from a subfolder the skills Grok offers are the captured ones, the working directory's copy of a name first, .grok before .agents, six levels deep and not in a hidden folder, while .gitignore does not hide a skill (oracle: grok 2.0.30 capture resources-layout, inspect.skills of type project from .grok/skills and .agents/skills, less the .hidden skill the init message's skills list leaves out)", async () => {
  const c = capture("resources-layout");
  const l = await layout("resources-layout", (env) => env.repo);
  try {
    const init = initSkills(c);
    const expected = c.inspect.skills.filter(
      (s) =>
        s.source.type === "project" &&
        /\/\.(grok|agents)\/skills\//.test(s.source.path ?? "") &&
        (init.has(s.name) || init.has(`repo:${s.name}`) || !s.userInvocable),
    );
    assert.ok(
      c.inspect.skills.some((s) => s.name === "hidden") && !init.has("hidden"),
      "precondition: inspect lists the hidden-folder skill and the init leaves it out",
    );
    const found = effectiveSkills(
      l.resources().skillPaths.filter((path) => path.startsWith(l.project)),
    );
    assert.deepEqual(
      [...found.values()].sort(),
      expected.map((s) => l.local(s.source.path as string)).sort(),
    );
  } finally {
    l.env.dispose();
  }
});

test("GK-4: commands from .grok/commands and .agents/commands take a normalized frontmatter name or the file name and, without a description, the body's first paragraph joined into one line, and a same-folder skill hides a command of its name (oracle: grok 2.0.30 capture resources-layout, inspect.skills with a commands/ source: bad-name from Bad_File.md, renamed with FM desc., multi with 'Para one line line two.', acmd; no clash command)", async () => {
  const c = capture("resources-layout");
  const l = await layout("resources-layout", (env) => env.repo);
  try {
    const expected = c.inspect.skills
      .filter((s) => !s.vendor && /\/commands\//.test(s.source.path ?? ""))
      .map((s) => ({
        name: s.name,
        path: l.local(s.source.path as string),
        description: s.description,
      }));
    const found = l
      .resources()
      .commands.filter((command) => command.path.startsWith(l.project))
      .map((command) => ({
        name: command.name,
        path: command.path,
        description: command.description,
      }));
    const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : 1);
    assert.deepEqual(found.sort(byName), expected.sort(byName));
  } finally {
    l.env.dispose();
  }
});

test("GK-2 GK-74: home instruction files, $GROK_HOME/rules and [paths] extra_rule_dirs load in that order, and [skills] paths adds skills while ignore hides one and disabled keeps a named skill out (oracle: grok 2.0.30 capture home-resources, inspect.projectInstructions <grok-home>/Agents.md, Claude.md, rules/hr.md, <capture>/extra-rules/er.md; inspect.skills es from configToml, es-off disabled, no hidden)", async () => {
  const c = capture("home-resources");
  const l = await layout("home-resources", (env) => join(env.home, "work"));
  try {
    const rules = l.grok.rules(discoveryContext(l.env, { cwd: l.cwd }));
    samePaths(
      rules.items.map((rule) => rule.path),
      c.inspect.projectInstructions.map((entry) => l.local(entry.path)),
    );
    const resources = l.resources();
    const offered = c.inspect.skills.filter(
      (s) => ["user", "configToml"].includes(s.source.type) && !s.disabled,
    );
    const skills = effectiveSkills(resources.skillPaths);
    for (const s of offered.filter((s) => s.source.path?.endsWith("SKILL.md")))
      assert.equal(skills.get(s.name), l.local(s.source.path as string), s.name);
    assert.ok(!skills.has("hidden"), "[skills] ignore hides the skill");
    assert.ok(!skills.has("es-off"), "[skills] disabled keeps the skill out");
    assert.ok(
      c.inspect.skills.some((s) => s.name === "es-off" && s.disabled),
      "precondition: Grok lists es-off as disabled",
    );
    assert.deepEqual(
      resources.commands.map((command) => command.name),
      offered
        .filter((s) => s.source.path?.endsWith(".md") && !s.source.path.endsWith("SKILL.md"))
        .map((s) => s.name),
    );
  } finally {
    l.env.dispose();
  }
});

for (const scenario of ["no-repo", "core-worktree"]) {
  test(`X-1@grok GK-3: ${scenario === "no-repo" ? "outside a git repository" : "when core.worktree moves the work tree away"} only the working directory's instruction files and skills load (oracle: grok 2.0.30 capture ${scenario}, inspect lists only <project>/sub's Agents.md and skill)`, async () => {
    const c = capture(scenario);
    const l = await layout(scenario, (env) =>
      scenario === "no-repo" ? join(env.home, "norepo") : env.repo,
    );
    try {
      const rules = l.grok.rules(discoveryContext(l.env, { cwd: l.cwd }));
      samePaths(
        rules.items.filter((r) => r.scope === "project").map((rule) => rule.path),
        c.inspect.projectInstructions.map((entry) => l.local(entry.path)),
      );
      const skills = l.resources().skillPaths.filter((path) => path.startsWith(l.project));
      assert.deepEqual(
        skills,
        c.inspect.skills
          .filter((s) => s.source.type === "project")
          .map((s) => l.local(s.source.path as string)),
      );
    } finally {
      l.env.dispose();
    }
  });
}

test("GK-77: an untrusted folder offers no project skills or commands (oracle: grok 2.0.30 capture untrusted, inspect.projectTrusted false with no project skill or command listed)", async () => {
  const c = capture("untrusted");
  const l = await layout("untrusted", (env) => env.repo);
  try {
    assert.ok(
      !c.inspect.skills.some((s) => s.source.type === "project"),
      "precondition: Grok lists no project skill",
    );
    const trusted = l.resources(true);
    assert.ok(
      trusted.commands.some((command) => command.name === "uc"),
      "control: trusted",
    );
    const resources = l.resources(false);
    assert.ok(!resources.skillPaths.some((path) => path.startsWith(l.project)));
    assert.ok(!resources.commands.some((command) => command.path.startsWith(l.project)));
  } finally {
    l.env.dispose();
  }
});

test("GK-73: a .grok/rules file loads without its YAML frontmatter (oracle: grok 2.0.30 capture rule-frontmatter, inspect.projectInstructions token.md at sizeBytes 13, the length of 'BODY-TOKEN-2' and its newline)", async () => {
  const c = capture("rule-frontmatter");
  const l = await layout("rule-frontmatter", (env) => env.repo);
  try {
    const entry = c.inspect.projectInstructions[0] as { sizeBytes?: number };
    assert.equal(
      entry.sizeBytes,
      "BODY-TOKEN-2\n".length,
      "precondition: Grok sized the body alone",
    );
    const rules = l.grok.rules(discoveryContext(l.env, { cwd: l.cwd }));
    assert.deepEqual(
      rules.items.filter((r) => r.scope === "project").map((rule) => rule.body),
      ["BODY-TOKEN-2"],
    );
  } finally {
    l.env.dispose();
  }
});
