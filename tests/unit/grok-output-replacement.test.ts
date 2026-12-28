import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Harness, HookHandler, HookOutcome, PiToolCall } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { grokHookFile } from "../support/files.ts";
import {
  binding,
  discoveryContext,
  eventData,
  execResult,
  handlersByCommand,
  loadHarness,
  piCall,
  viewsOf,
} from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

const EVENTS = ["PostToolUse", "PostToolUseFailure"] as const;
type Event = (typeof EVENTS)[number];

const bashCall = piCall("bash", { command: "echo hi" });
const mcpCall: PiToolCall = {
  ...piCall("docs_search", { query: "hi" }),
  mcp: { server: "docs", tool: "search" },
};

describe("Grok output replacement", () => {
  let grok: Harness;
  let handlers: Map<string, HookHandler>;
  before(async () => {
    grok = await loadHarness("grok");
    grokHookFile(
      env,
      "replace",
      Object.fromEntries(
        EVENTS.map((event) => [event, [{ hooks: [{ command: `/bin/true ${event}` }] }]]),
      ),
    );
    handlers = handlersByCommand(grok, discoveryContext(env));
  });

  const replace = (event: Event, call: PiToolCall, output: Record<string, unknown>) => {
    const handler = handlers.get(`/bin/true ${event}`);
    assert.ok(handler, `precondition: ${event} handler discovered`);
    const failed = event === "PostToolUseFailure";
    const data = eventData(env, {
      moment: "tool_result",
      tool: { call, result: { text: "hi", isError: failed, details: undefined, durationMs: 3 } },
    });
    const view = viewsOf(grok, env, call)[0];
    const stdout = JSON.stringify({ hookSpecificOutput: { hookEventName: event, ...output } });
    return grok.hooks.parse(
      handler,
      binding(grok, event),
      data,
      view,
      execResult({ stdout }),
    ) as HookOutcome;
  };

  test("GK-32: updatedMCPToolOutput replaces an MCP tool's output and is ignored on a built-in tool (oracle: Grok 2.0.30 user guide, PostToolUse Output, 'MCP-only alias for `updatedToolOutput`. Ignored on a built-in tool.')", () => {
    const mcp = replace("PostToolUse", mcpCall, { updatedMCPToolOutput: "from mcp hook" });
    assert.equal(mcp.replaceOutput, "from mcp hook", "control: on an MCP tool");
    const builtIn = replace("PostToolUse", bashCall, { updatedMCPToolOutput: "from mcp hook" });
    assert.equal(builtIn.replaceOutput, undefined);
  });

  test("GK-32: a built-in tool's updatedToolOutput that is neither a string nor a Grok ToolOutput is ignored and the run recorded failed (oracle: Grok 2.0.30 user guide, PostToolUse Output, 'A structured replacement that is not a grok tool output is ignored and the original stands, but the hook's run is recorded `Failed` with the reason')", () => {
    const text = replace("PostToolUse", bashCall, { updatedToolOutput: "redacted" });
    assert.equal(text.replaceOutput, "redacted", "control: a string replaces the output");
    const other = replace("PostToolUse", bashCall, { updatedToolOutput: { redacted: true } });
    assert.equal(other.replaceOutput, undefined);
    assert.ok(other.failure !== undefined, "the run is recorded as failed");
  });

  test("GK-32: on PostToolUseFailure neither updatedToolOutput nor updatedMCPToolOutput replaces the error, on a built-in or an MCP tool (oracle: Grok 2.0.30 user guide, PostToolUse Output, When it fires, 'On the daemon route a `PostToolUseFailure` replacement is ignored, as in Claude Code 2.1.316, and the model reads the tool's own error.')", () => {
    const control = replace("PostToolUse", mcpCall, { updatedToolOutput: "replaced" });
    assert.equal(control.replaceOutput, "replaced", "control: PostToolUse replaces");
    for (const call of [bashCall, mcpCall])
      for (const key of ["updatedToolOutput", "updatedMCPToolOutput"]) {
        const outcome = replace("PostToolUseFailure", call, { [key]: "replaced" });
        assert.equal(outcome.replaceOutput, undefined, `${key} on ${call.name}`);
      }
  });
});
