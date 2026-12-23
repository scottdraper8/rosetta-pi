import assert from "node:assert/strict";
import { cpSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { after, before, test } from "node:test";
import { createEditTool, createWriteTool } from "@earendil-works/pi-coding-agent";
import { Ajv } from "ajv";
import type { Harness, PiToolCall, ToolView } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { loadHarness } from "../support/harness.ts";
import { repoRoot } from "../support/source.ts";

const SCENARIOS = join(repoRoot, "tests/fixtures/upstream/codex/apply-patch");
const env = createTestEnv();
after(() => env.dispose());
let codex: Harness;
const ajv = new Ajv({ strict: false });

before(async () => {
  codex = await loadHarness("codex");
});

function tree(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files[relative(root, path)] = readFileSync(path, "utf8");
  }
  return files;
}

let staged = 0;
function stage(scenario: string): string {
  staged += 1;
  const dir = join(env.root, "scenarios", `${staged}-${scenario}`);
  cpSync(join(SCENARIOS, scenario, "input"), dir, { recursive: true });
  return dir;
}

function viewOf(call: PiToolCall, cwd: string): ToolView {
  const views = codex.hooks.toolViews(call, {
    cwd,
    homeDir: env.home,
    platform: process.platform,
    resolvePath: (raw) => (isAbsolute(raw) ? raw : resolve(cwd, raw)),
  });
  assert.equal(views.length, 1, "one apply_patch view per Pi edit or write call");
  const [view] = views;
  assert.ok(view);
  assert.equal(view.name, "apply_patch");
  return view;
}

const call = (name: string, input: Record<string, unknown>): PiToolCall => ({
  name,
  callId: "call-1",
  parentCallId: undefined,
  input,
  mcp: undefined,
  pathExisted: undefined,
});

/** A current Pi call on the scenario's first file whose own change differs from the patch. */
function currentCall(scenario: string): PiToolCall {
  const patch = readFileSync(join(SCENARIOS, scenario, "patch.txt"), "utf8");
  const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/m.exec(patch);
  assert.ok(header?.[2], `${scenario}: patch names a file`);
  return header[1] === "Add"
    ? call("write", { path: header[2], content: "placeholder\n" })
    : call("edit", { path: header[2], edits: [{ oldText: "placeholder", newText: "other" }] });
}

const APPLIED = [
  "003_multiple_chunks",
  "011_add_overwrites_existing_file",
  "019_unicode_simple",
  "021_update_file_deletion_only",
  "022_update_file_end_of_file_marker",
];

for (const scenario of APPLIED) {
  test(`CX-16 CX-14: apply_patch scenario ${scenario} maps back to a Pi call that turns input/ into expected/ (oracle: codex-rs/apply-patch scenario fixtures)`, async () => {
    const dir = stage(scenario);
    const current = currentCall(scenario);
    const view = viewOf(current, dir);
    assert.match(String(view.input.command), /^\*\*\* Begin Patch\n/);
    const patch = readFileSync(join(SCENARIOS, scenario, "patch.txt"), "utf8");
    const mapped = view.mapBack({ command: patch }, current.input);
    assert.ok(mapped.ok, mapped.ok ? "" : mapped.reason);
    const tool = current.name === "write" ? createWriteTool(dir) : createEditTool(dir);
    const valid = ajv.validate(tool.parameters, mapped.input);
    assert.ok(valid, `mapped input fits Pi's ${current.name} schema: ${ajv.errorsText()}`);
    await tool.execute("call-1", mapped.input as never);
    assert.deepEqual(tree(dir), tree(join(SCENARIOS, scenario, "expected")));
  });
}

const REFUSED = ["002_multiple_operations", "004_move_to_new_directory", "020_delete_file_success"];

for (const scenario of REFUSED) {
  test(`CX-16: apply_patch scenario ${scenario} (delete, move or several files) is refused because one Pi call cannot express it (oracle: codex-rs/apply-patch scenario fixtures)`, () => {
    const dir = stage(scenario);
    const current = currentCall(scenario);
    const patch = readFileSync(join(SCENARIOS, scenario, "patch.txt"), "utf8");
    const mapped = viewOf(current, dir).mapBack({ command: patch }, current.input);
    assert.equal(mapped.ok, false);
  });
}

test("CX-16 X-32@codex: an apply_patch rewrite without a string command is refused (oracle: apply_patch.rs:380 with_updated_hook_input; hooks docs, updatedInput must include a string command)", () => {
  const dir = stage("003_multiple_chunks");
  const current = currentCall("003_multiple_chunks");
  const view = viewOf(current, dir);
  for (const updated of [{}, { command: 42 }, "*** Begin Patch\n*** End Patch\n", null]) {
    assert.equal(view.mapBack(updated, current.input).ok, false, JSON.stringify(updated));
  }
});

test("CX-14: the apply_patch view answers to the Write and Edit matcher aliases (oracle: core/src/tools/hook_names.rs:34)", () => {
  const view = viewOf(currentCall("003_multiple_chunks"), stage("003_multiple_chunks"));
  assert.deepEqual([...view.matchNames].sort(), ["Edit", "Write", "apply_patch"]);
  assert.equal(view.matchNames[0], "apply_patch");
});
