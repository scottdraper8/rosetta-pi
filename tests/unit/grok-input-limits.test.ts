import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type {
  ExecResult,
  Harness,
  HookHandler,
  PiToolCall,
  ToolView,
} from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { grokHookFile } from "../support/files.ts";
import {
  binding,
  discoveryContext,
  execResult,
  handlersByCommand,
  loadHarness,
  piCall,
  toolCallData,
  viewsOf,
} from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

const KIB = 1024;
const MARK = " [truncated]";
const big = "a".repeat(200 * KIB);

describe("Grok tool input limits", () => {
  let grok: Harness;
  let pre: HookHandler;
  let stop: HookHandler;
  before(async () => {
    grok = await loadHarness("grok");
    grokHookFile(env, "limits", {
      PreToolUse: [{ hooks: [{ command: "/bin/true pre" }] }],
      Stop: [{ hooks: [{ command: "/bin/true stop" }] }],
    });
    const handlers = handlersByCommand(grok, discoveryContext(env));
    pre = handlers.get("/bin/true pre") as HookHandler;
    stop = handlers.get("/bin/true stop") as HookHandler;
    assert.ok(pre && stop, "precondition: both handlers discovered");
  });

  const sent = (call: PiToolCall) => {
    const view = viewsOf(grok, env, call)[0] as ToolView;
    const payload = grok.hooks.payload(
      pre,
      binding(grok, "PreToolUse"),
      toolCallData(env, call),
      view,
    );
    return { view, payload, input: payload.toolInput as Record<string, unknown> };
  };

  const decide = (call: PiToolCall, result: Partial<ExecResult>) => {
    const view = viewsOf(grok, env, call)[0] as ToolView;
    return grok.hooks.parse(
      pre,
      binding(grok, "PreToolUse"),
      toolCallData(env, call),
      view,
      execResult(result),
    );
  };

  const rewrite = (call: PiToolCall, updatedInput: unknown) =>
    decide(call, {
      stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput } }),
    });

  const writeCall = piCall("write", { path: "notes.txt", content: big });

  test("GK-18: a Grok tool input whose JSON passes 128 KiB keeps every key, cuts its long strings to end in ' [truncated]' with toolInputTruncated true, and never cuts a string of 4 KiB or less, a top-level command or an MCP call's arguments (oracle: Grok 2.0.30 user guide, Input, 'A tool input whose JSON passes 128 KiB keeps every key.')", () => {
    const { input, payload } = sent(writeCall);
    assert.deepEqual(Object.keys(input).sort(), ["content", "file_path"]);
    assert.equal(input.file_path, "notes.txt");
    assert.ok(String(input.content).endsWith(MARK), "the long string ends in the mark");
    assert.ok(String(input.content).startsWith("a".repeat(4 * KIB)), "the cut keeps the start");
    assert.equal(payload.toolInputTruncated, true);
    assert.deepEqual(payload.tool_input, input, "the snake_case alias carries the same cut input");
    assert.ok(new TextEncoder().encode(JSON.stringify(input)).length <= 128 * KIB);

    const shell = sent(piCall("bash", { command: big }));
    assert.equal(shell.input.command, big, "a top-level command is never cut");
    assert.equal(shell.payload.toolInputTruncated, false);

    const mcp = sent({
      ...piCall("docs_search", { query: big }),
      mcp: { server: "docs", tool: "search" },
    });
    assert.equal(mcp.input.query, big, "an MCP call's arguments are never cut");
    assert.equal(mcp.payload.toolInputTruncated, false);

    const small = sent(piCall("write", { path: "a.txt", content: "b".repeat(4 * KIB) }));
    assert.equal(small.payload.toolInputTruncated, false, "control: a small input is sent whole");
  });

  test("X-32@grok GK-18: a cut string an updatedInput returns unchanged in its own place runs whole, one it edits, copies or moves while it still holds ' [truncated]' is refused, and one whose mark is dropped runs as written (oracle: Grok 2.0.30 user guide, Input, 'When `toolInputTruncated` is `true`, a cut string that `updatedInput` returns unchanged in its own place runs whole')", () => {
    const { input } = sent(writeCall);
    const cut = String(input.content);
    const kept = rewrite(writeCall, { ...input, file_path: "moved.txt" });
    assert.equal(kept.block, undefined);
    assert.deepEqual(kept.updatedInput, { file_path: "moved.txt", content: big });

    const edited = rewrite(writeCall, { ...input, content: `${cut}!` });
    assert.match(edited.block ?? "", /truncated/, "an edited cut string is refused");
    const moved = rewrite(writeCall, { file_path: cut, content: "x" });
    assert.match(moved.block ?? "", /truncated/, "a cut string moved to another field is refused");

    const dropped = cut.replace(MARK, "");
    const encoded = rewrite(writeCall, { ...input, content: dropped });
    assert.equal(encoded.block, undefined);
    assert.deepEqual(encoded.updatedInput, { file_path: "notes.txt", content: dropped });
  });

  test("X-32@grok X-20@grok: a non-object updatedInput fails the Grok hook, which lets the call through, instead of blocking it (oracle: Grok 2.0.30 user guide, Output (Blocking Hooks), 'a non-object fails the hook')", () => {
    const outcome = rewrite(piCall("bash", { command: "ls" }), "rm -rf /");
    assert.equal(outcome.block, undefined);
    assert.match(outcome.failure ?? "", /not an object/);
    assert.equal(outcome.updatedInput, undefined);
  });

  test("X-15@grok: a Grok reply cut at 8 MiB is still read when only white space followed, is past the limit when its first 8 MiB could begin a longer JSON document, and is plain text otherwise (oracle: Grok 2.0.30 user guide, Reading a Hook's Reply, 'When other text follows, it is past the limit only if its first 8 MiB could still begin a longer document.')", () => {
    const call = piCall("bash", { command: "ls" });
    const deny = JSON.stringify({ decision: "deny", reason: "read in full" });
    const blank = decide(call, { stdout: deny, stdoutTruncated: true, stdoutOverflowBlank: true });
    assert.equal(blank.block, "read in full");
    const followed = decide(call, {
      stdout: deny,
      stdoutTruncated: true,
      stdoutOverflowBlank: false,
    });
    assert.equal(followed.block, "hook reply was not read: longer than 8 MiB", "control");
    const broken = decide(call, {
      stdout: '{"decision": ]',
      stdoutTruncated: true,
      stdoutOverflowBlank: false,
    });
    assert.equal(broken.block, undefined, "JSON that cannot continue is read as invalid JSON");
    assert.match(broken.failure ?? "", /not valid JSON/);
    const open = decide(call, {
      stdout: '{"decision": "allow", "reason": "aaaa',
      stdoutTruncated: true,
      stdoutOverflowBlank: false,
    });
    assert.equal(open.block, "hook reply was not read: longer than 8 MiB");
    const plain = decide(call, {
      stdout: "x".repeat(64),
      stdoutTruncated: true,
      stdoutOverflowBlank: false,
    });
    assert.equal(plain.block, undefined, "plain text cut at the limit lets the exit code decide");
    assert.equal(plain.failure, undefined);
  });

  test("X-15@grok: a Grok reply building more than 524,288 values and keys is past the limit, which denies a PreToolUse call and fails a Stop hook (oracle: Grok 2.0.30 user guide, Reading a Hook's Reply, 'building at most 524,288 values and keys' and Past a limit)", () => {
    const call = piCall("bash", { command: "ls" });
    const huge = JSON.stringify({ decision: "allow", padding: new Array(600_000).fill(0) });
    const denied = decide(call, { stdout: huge });
    assert.equal(denied.block, "hook reply was not read: more than 524288 values and keys");
    const allowed = decide(call, { stdout: JSON.stringify({ decision: "allow", padding: [0] }) });
    assert.equal(allowed.block, undefined, "control: a small reply is read");
    const stopped = grok.hooks.parse(
      stop,
      binding(grok, "Stop"),
      toolCallData(env, call),
      undefined,
      execResult({
        stdout: JSON.stringify({ decision: "block", padding: new Array(600_000).fill(0) }),
      }),
    );
    assert.equal(stopped.continueWith, undefined);
    assert.match(stopped.failure ?? "", /524288/);
  });
});
