import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Harness, PiToolCall, ToolView } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { loadHarness } from "../support/harness.ts";
import { repoRoot } from "../support/source.ts";

const fields = JSON.parse(
  readFileSync(join(repoRoot, "tests/fixtures/upstream/claude/tool-input-fields.json"), "utf8"),
) as { tools: Record<string, string[]>; absent: string[] };

const env = createTestEnv();
after(() => env.dispose());

const call = (name: string, input: Record<string, unknown>): PiToolCall => ({
  name,
  callId: "call-1",
  parentCallId: undefined,
  input,
  mcp: undefined,
  pathExisted: undefined,
});

describe("Claude tool views against Claude Code 2.1.353 tool input fields", () => {
  let claude: Harness;
  before(async () => {
    claude = await loadHarness("claude");
  });

  const views = (c: PiToolCall): readonly ToolView[] =>
    claude.hooks.toolViews(c, {
      cwd: env.repo,
      homeDir: env.home,
      platform: process.platform,
      resolvePath: (raw) => (isAbsolute(raw) ? raw : resolve(env.repo, raw)),
    });

  /** The single view of a call, checked against the quoted field list of its tool. */
  function only(c: PiToolCall, tool: string): ToolView {
    const found = views(c);
    assert.equal(found.length, 1, `one view of Pi ${c.name}`);
    const [view] = found;
    assert.ok(view);
    assert.equal(view.name, tool);
    const allowed = fields.tools[tool] ?? [];
    for (const key of Object.keys(view.input)) {
      assert.ok(allowed.includes(key), `${tool} has no input field ${key}`);
    }
    return view;
  }

  const CALLS: [PiToolCall, string][] = [
    [call("bash", { command: "echo hi", timeout: 5 }), "Bash"],
    [call("read", { path: "notes.txt", offset: 3, limit: 10 }), "Read"],
    [call("edit", { path: "a.ts", edits: [{ oldText: "x", newText: "y" }] }), "Edit"],
    [call("write", { path: "b.ts", content: "z" }), "Write"],
    [
      call("grep", {
        pattern: "TODO",
        path: "src",
        glob: "*.ts",
        ignoreCase: true,
        literal: true,
        context: 2,
        limit: 5,
      }),
      "Grep",
    ],
    [call("find", { pattern: "*.ts", path: "src" }), "Glob"],
    [call("ls", { path: "src" }), "Bash"],
  ];

  for (const [c, tool] of CALLS) {
    test(`CC-19 CC-21 CC-22 CC-23 CC-24 CC-25 CC-26: Pi ${c.name} becomes Claude ${tool} with only fields that tool has, and no MultiEdit or LS anywhere (oracle: sdk-tools.d.ts field lists as quoted in the ledger)`, () => {
      const view = only(c, tool);
      for (const name of view.matchNames) assert.ok(!fields.absent.includes(name), name);
    });
  }

  test("CC-21: the Bash view's timeout is in milliseconds (oracle: sdk-tools.d.ts BashInput, timeout in milliseconds; Pi bash timeout is in seconds)", () => {
    assert.equal(
      only(call("bash", { command: "sleep 1", timeout: 5 }), "Bash").input.timeout,
      5000,
    );
  });

  test("CC-22 CC-24: Read, Edit and Write file_path is absolute (oracle: Claude hooks docs, tool_input.file_path is always absolute)", () => {
    for (const [c, tool] of CALLS.slice(1, 4) as [PiToolCall, string][]) {
      const path = only(c, tool).input.file_path;
      assert.equal(path, resolve(env.repo, String(c.input.path)));
    }
  });

  test("CC-23: a Pi edit with two edits becomes two Edit views, and a mapped-back Edit patches only its own part (oracle: sdk-tools.d.ts FileEditInput has one old_string/new_string; no MultiEdit)", () => {
    const c = call("edit", {
      path: "a.ts",
      edits: [
        { oldText: "one", newText: "1" },
        { oldText: "two", newText: "2" },
      ],
    });
    const found = views(c);
    assert.deepEqual(
      found.map((v) => [v.name, v.part, v.input.old_string]),
      [
        ["Edit", 0, "one"],
        ["Edit", 1, "two"],
      ],
    );
    const second = found[1];
    assert.ok(second);
    const mapped = second.mapBack({ ...second.input, new_string: "II" }, c.input);
    assert.ok(mapped.ok, mapped.ok ? "" : mapped.reason);
    assert.deepEqual(mapped.input.edits, [
      { oldText: "one", newText: "1" },
      { oldText: "two", newText: "II" },
    ]);
    assert.equal(views(call("edit", { path: "a.ts", edits: [] })).length, 0);
  });

  test("CC-25: Grep context and limit map to context with output_mode content and head_limit (oracle: sdk-tools.d.ts GrepInput, context requires output_mode content; head_limit)", () => {
    const input = only(CALLS[4]?.[0] as PiToolCall, "Grep").input;
    assert.equal(input.context, 2);
    assert.equal(input.output_mode, "content");
    assert.equal(input.head_limit, 5);
    assert.equal(input["-i"], true);
  });

  test("CC-26: Pi ls becomes a Bash ls command (oracle: Claude tools reference, Claude lists directories with ls through Bash)", () => {
    assert.match(String(only(call("ls", { path: "src" }), "Bash").input.command), /^ls\b.*src/);
  });
});
