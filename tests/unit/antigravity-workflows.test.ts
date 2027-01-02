import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { CommandFile, Harness } from "../../src/harnesses/types.ts";
import { createTestEnv, json } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

const context = { sessionId: "s", cwd: env.repo, launchCwd: env.repo };
const workflow = (front: string, body: string) => `---\n${front}---\n${body}\n`;

describe("Antigravity workflows", () => {
  let harness: Harness;
  before(async () => {
    harness = await loadHarness("antigravity");
  });

  const commands = (cwd: string, homeDir = join(env.root, "empty-home")) =>
    harness.commands(discoveryContext(env, { cwd, homeDir }));

  const named = (items: readonly CommandFile[], name: string) => {
    const found = items.find((item) => item.name === name);
    assert.ok(found, `precondition: /${name} is found (${items.map((item) => item.name)})`);
    return found;
  };

  test("AG-10 AG-56: workflows load from the personal folder's .agents/workflows, each project .agents/.agent/_agents/_agent workflows folder from the working directory outward, then ~/.gemini/config/global_workflows; ~/.gemini/config/workflows is not read (oracle: Antigravity migration docs, Comparison table and Using /migrate-workflows; agy 1.6.7 customization kind workflow with folders workflows and global_workflows)", () => {
    const repo = env.makeRepo("workflow-folders");
    const cwd = join(repo, "pkg");
    env.write(join(repo, ".gemini", "config.json"), json({ personal_customization_dir: "me" }));
    env.write(join(repo, "me", ".agents", "workflows", "personal.md"), workflow("", "personal"));
    env.write(join(cwd, "_agent", "workflows", "nested.md"), workflow("", "nested"));
    env.write(join(repo, ".agents", "workflows", "root.md"), workflow("", "root"));
    env.write(join(repo, ".agent", "workflows", "legacy.md"), workflow("", "legacy"));
    const home = join(env.root, "folders-home");
    const gemini = join(home, ".gemini", "config");
    env.write(join(gemini, "global_workflows", "global.md"), workflow("", "global"));
    env.write(join(gemini, "workflows", "migrated.md"), workflow("", "migrated"));

    const items = commands(cwd, home).items;
    assert.deepEqual(
      items.map((item) => [item.name, item.scope]),
      [
        ["personal", "project"],
        ["nested", "project"],
        ["root", "project"],
        ["legacy", "project"],
        ["global", "user"],
      ],
    );
    assert.ok(items.every((item) => item.harness === "antigravity" && item.render));
  });

  test("AG-56: the frontmatter name names the command, else the file name without .md; the description describes it; the body after the second --- is trimmed and later --- lines stay in it (oracle: agy 1.6.7 workflowparse.ParseWorkflowContent splits on --- and rejoins parts[2:]; customizations.DefaultSkillName strips .md)", () => {
    const repo = env.makeRepo("workflow-format");
    const dir = join(repo, ".agents", "workflows");
    env.write(
      join(dir, "file-name.md"),
      workflow("name: deploy\ndescription: Ship it\n", "\nStep one.\n---\nStep two."),
    );
    env.write(join(dir, "plain.md"), workflow("description: Plain\n", "Body."));
    const items = commands(repo).items;
    const deploy = named(items, "deploy");
    assert.equal(deploy.description, "Ship it");
    assert.equal(deploy.render?.("", context), "Step one.\n---\nStep two.");
    assert.equal(named(items, "plain").description, "Plain");
    assert.ok(!items.some((item) => item.name === "file-name"), "control: the file name yields");
  });

  test("AG-56: an unquoted description holding ': ' still parses, as agy's NormalizeFrontmatterDescription quotes it (oracle: agy 1.6.7 workflowparse.NormalizeFrontmatterDescription)", () => {
    const repo = env.makeRepo("workflow-description");
    env.write(
      join(repo, ".agents", "workflows", "notes.md"),
      workflow("description: Release notes: draft and review\n", "Write notes."),
    );
    assert.equal(
      named(commands(repo).items, "notes").description,
      "Release notes: draft and review",
    );
  });

  test("AG-56: a file with fewer than two --- lines is reported invalid and not loaded; disable-slash-command: true skips it; a folder holding workflow.json is reported unsupported (oracle: agy 1.6.7 workflowparse.ParseWorkflowContent 'invalid frontmatter format' when the split has fewer than three parts; yaml tag disable-slash-command)", () => {
    const repo = env.makeRepo("workflow-rejects");
    const dir = join(repo, ".agents", "workflows");
    env.write(join(dir, "bare.md"), "Just steps.\n");
    env.write(join(dir, "hidden.md"), workflow("disable-slash-command: true\n", "Hidden."));
    env.write(join(dir, "kept.md"), workflow("", "Kept."));
    env.write(join(dir, "script", "workflow.json"), json({ name: "script" }));
    const found = commands(repo);
    assert.deepEqual(
      found.items.map((item) => item.name),
      ["kept"],
    );
    const kinds = found.diagnostics.map((item) => [item.kind, item.subject]);
    assert.deepEqual(kinds, [
      ["invalid", "bare.md"],
      ["skipped", "hidden"],
      ["unsupported", "script"],
    ]);
  });

  test("AG-58: a skill takes precedence over a workflow of the same name, which is skipped with a diagnostic; a workflow with no such skill loads (oracle: Antigravity migration docs FAQ, 'Skills take precedence over legacy workflows')", () => {
    const repo = env.makeRepo("workflow-skill");
    env.write(join(repo, ".agents", "skills", "deploy", "SKILL.md"), "---\nname: deploy\n---\nx\n");
    env.write(join(repo, ".agents", "workflows", "deploy.md"), workflow("", "Workflow deploy."));
    env.write(join(repo, ".agents", "workflows", "review.md"), workflow("", "Review."));
    const found = commands(repo);
    assert.deepEqual(
      found.items.map((item) => item.name),
      ["review"],
    );
    assert.ok(
      found.diagnostics.some((item) => item.kind === "skipped" && item.subject === "deploy"),
      JSON.stringify(found.diagnostics),
    );
  });

  test("AG-57: the rendered command is the body, with typed text after a blank line, read from the file when invoked (oracle: Antigravity workflows docs, 'invoke workflows in the agent using a slash command with the format `/workflow-name`')", () => {
    const repo = env.makeRepo("workflow-render");
    const path = join(repo, ".agents", "workflows", "fix.md");
    env.write(path, workflow("", "Fix the bug."));
    const fix = named(commands(repo).items, "fix");
    assert.equal(fix.render?.("  issue 42  ", context), "Fix the bug.\n\nissue 42");
    assert.equal(fix.render?.("", context), "Fix the bug.");
    env.write(path, workflow("", "Edited."));
    assert.equal(fix.render?.("", context), "Edited.");
  });
});
