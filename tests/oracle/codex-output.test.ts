import assert from "node:assert/strict";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { after, before, test } from "node:test";
import type {
  EventData,
  Harness,
  HookHandler,
  HookOutcome,
  PiToolCall,
  ToolView,
} from "../../src/harnesses/types.ts";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv } from "../support/env.ts";
import {
  binding,
  discoveryContext,
  eventData,
  execResult,
  loadHarness,
} from "../support/harness.ts";
import { codexSchema } from "../support/schemas.ts";

const env = createTestEnv();
after(() => env.dispose());

let codex: Harness;
const handlers = new Map<string, HookHandler>();
const bashCall: PiToolCall = {
  name: "bash",
  callId: "call-1",
  parentCallId: undefined,
  input: { command: "echo hi" },
  mcp: undefined,
  pathExisted: undefined,
};
let bashView: ToolView;

before(async () => {
  codex = await loadHarness("codex");
  writeCodexUserHooks(env, {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: "/bin/true pre" }] }],
    PostToolUse: [{ matcher: "Bash", hooks: [{ command: "/bin/true post" }] }],
    PreCompact: [{ hooks: [{ command: "/bin/true compact" }] }],
    Stop: [{ hooks: [{ command: "/bin/true stop" }] }],
  });
  for (const handler of codex.hooks.discover(discoveryContext(env)).handlers) {
    handlers.set(handler.nativeEvent, handler);
  }
  const views = codex.hooks.toolViews(bashCall, {
    cwd: env.repo,
    homeDir: env.home,
    platform: process.platform,
    resolvePath: (raw) =>
      isAbsolute(raw) ? raw : resolve(env.repo, raw.replace(/^@/, "").replace(/^~/, homedir())),
  });
  assert.ok(views[0], "precondition: a Codex view of bash");
  bashView = views[0];
});

const DATA: Record<string, () => EventData> = {
  PreToolUse: () => eventData(env, { moment: "tool_call", tool: { call: bashCall } }),
  PostToolUse: () =>
    eventData(env, {
      moment: "tool_result",
      tool: {
        call: bashCall,
        result: { text: "hi", isError: false, details: undefined, durationMs: 3 },
      },
    }),
  PreCompact: () =>
    eventData(env, {
      moment: "compact_before",
      compaction: {
        reason: "manual",
        customInstructions: undefined,
        summary: undefined,
        willRetry: false,
      },
    }),
  Stop: () =>
    eventData(env, {
      moment: "settle",
      settle: { outcome: "completed", lastAssistantText: "done", error: undefined },
      stop: { active: false, count: 0 },
    }),
};

function parse(event: string, result: Parameters<typeof execResult>[0]): HookOutcome {
  const handler = handlers.get(event);
  assert.ok(handler, `precondition: a trusted Codex ${event} handler was discovered`);
  const view = event === "PreToolUse" || event === "PostToolUse" ? bashView : undefined;
  return codex.hooks.parse(
    handler,
    binding(codex, event),
    (DATA[event] as () => EventData)(),
    view,
    execResult(result),
  );
}

const pre = (o: unknown) => JSON.stringify(o);
const hso = (fields: Record<string, unknown>) =>
  pre({ hookSpecificOutput: { hookEventName: "PreToolUse", ...fields } });

const SCHEMA_REJECTED: [string, string][] = [
  ["PreToolUse", pre({ decision: "deny", reason: "no" })],
  ["PreToolUse", pre({ unknownKey: true })],
  ["PreToolUse", hso({ permissionDecision: "allow", updatedToolOutput: "x" })],
  [
    "PostToolUse",
    pre({ hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: "x" } }),
  ],
  ["PreCompact", pre({ decision: "block", reason: "not now" })],
  ["Stop", pre({ decision: "continue" })],
];

test("CX-19 X-33@codex: every output Codex's own schema rejects is a hook failure with no effect (oracle: openai/codex@def35dcf *.command.output.schema.json, deny_unknown_fields)", () => {
  for (const [event, stdout] of SCHEMA_REJECTED) {
    const validate = codexSchema(event, "output");
    assert.equal(validate(JSON.parse(stdout)), false, `precondition: schema rejects ${stdout}`);
    const outcome = parse(event, { stdout });
    assert.ok(outcome.failure, `${event} ${stdout} is a failure`);
    assert.equal(outcome.block, undefined, `${event} ${stdout} does not block`);
    assert.equal(outcome.replaceOutput, undefined);
    assert.equal(outcome.continueWith, undefined);
  }
});

test("X-33@codex: stdout that starts with [ or is broken { JSON is a failure, not context (oracle: codex-rs/hooks/src/engine/output_parser.rs:363)", () => {
  for (const stdout of ["[1, 2]", "{not json"]) {
    const outcome = parse("PreToolUse", { stdout });
    assert.ok(outcome.failure, stdout);
    assert.deepEqual(outcome.context, []);
  }
});

test("CX-19: schema-valid PreToolUse outputs Codex refuses are failures: ask, approve, continue false, deny without reason, updatedInput without allow (oracle: codex-rs/hooks/src/engine/output_parser.rs:372-500)", () => {
  const refused = [
    hso({ permissionDecision: "ask", permissionDecisionReason: "confirm" }),
    pre({ decision: "approve" }),
    pre({ continue: false, stopReason: "stop" }),
    hso({ permissionDecision: "deny" }),
    hso({ updatedInput: { command: "echo rewritten" } }),
    hso({ permissionDecision: "allow" }),
  ];
  for (const stdout of refused) {
    assert.ok(
      codexSchema("PreToolUse", "output")(JSON.parse(stdout)),
      `precondition: valid ${stdout}`,
    );
    const outcome = parse("PreToolUse", { stdout });
    assert.ok(outcome.failure, stdout);
    assert.equal(outcome.ask, undefined, stdout);
    assert.equal(outcome.block, undefined, stdout);
    assert.equal(outcome.updatedInput, undefined, stdout);
    assert.equal(outcome.halt, undefined, stdout);
  }
});

test("CX-19: deny with a reason and the legacy block decision block; allow with updatedInput rewrites (oracle: codex-rs/hooks/src/engine/output_parser.rs:144-172)", () => {
  assert.equal(
    parse("PreToolUse", {
      stdout: hso({ permissionDecision: "deny", permissionDecisionReason: "nope" }),
    }).block,
    "nope",
  );
  assert.equal(
    parse("PreToolUse", { stdout: pre({ decision: "block", reason: "nope" }) }).block,
    "nope",
  );
  const rewrite = parse("PreToolUse", {
    stdout: hso({ permissionDecision: "allow", updatedInput: { command: "echo rewritten" } }),
  });
  assert.equal(rewrite.failure, undefined);
  assert.deepEqual(rewrite.updatedInput, { command: "echo rewritten" });
});

test("CX-33 CX-19: exit 2 blocks PreToolUse only with non-empty stderr; otherwise it is a failure (oracle: codex-rs/hooks/src/events/pre_tool_use.rs:285-298)", () => {
  const silent = parse("PreToolUse", { exitCode: 2, stderr: "  \n" });
  assert.ok(silent.failure);
  assert.equal(silent.block, undefined);
  assert.equal(parse("PreToolUse", { exitCode: 2, stderr: "reason\n" }).block?.trim(), "reason");
});

test("CX-30 CX-19: PreCompact exit 2 is a failure and only continue false stops compaction (oracle: codex-rs/hooks/src/events/compact.rs:292-318)", () => {
  const exit2 = parse("PreCompact", { exitCode: 2, stderr: "no" });
  assert.ok(exit2.failure);
  assert.equal(exit2.block, undefined);
  const stop = parse("PreCompact", { stdout: pre({ continue: false, stopReason: "busy" }) });
  assert.equal(stop.failure, undefined);
  assert.ok(stop.block !== undefined || stop.halt !== undefined);
});

test("CX-19 CX-33: a Stop block needs a non-empty reason; exit 2 continues only with stderr (oracle: codex-rs/hooks/src/engine/output_parser.rs:313-335, events/stop.rs:348)", () => {
  const noReason = parse("Stop", { stdout: pre({ decision: "block" }) });
  assert.ok(noReason.failure);
  assert.equal(noReason.continueWith, undefined);
  assert.equal(
    parse("Stop", { stdout: pre({ decision: "block", reason: "go on" }) }).continueWith,
    "go on",
  );
  const silent = parse("Stop", { exitCode: 2, stderr: "" });
  assert.ok(silent.failure);
  assert.equal(silent.continueWith, undefined);
});
