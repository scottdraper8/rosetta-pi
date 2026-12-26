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

  test("GK-32: updatedMCPToolOutput is ignored on a built-in tool on both PostToolUse and PostToolUseFailure, and replaces an MCP tool's output (oracle: Grok 1.0.116 user guide, PostToolUse Output, 'MCP-only alias for `updatedToolOutput`. Ignored on a built-in tool.')", () => {
    for (const event of EVENTS) {
      const mcp = replace(event, mcpCall, { updatedMCPToolOutput: "from mcp hook" });
      assert.equal(mcp.replaceOutput, "from mcp hook", `control: ${event} on an MCP tool`);
      const builtIn = replace(event, bashCall, { updatedMCPToolOutput: "from mcp hook" });
      assert.equal(builtIn.replaceOutput, undefined, `${event} on run_terminal_command`);
    }
  });

  test("GK-32: on PostToolUseFailure a built-in tool's updatedToolOutput that is neither a string nor a Grok ToolOutput is ignored and the run recorded failed (oracle: Grok 1.0.116 user guide, PostToolUse Output, a JSON string on any tool, otherwise grok's tagged ToolOutput on a built-in tool)", () => {
    const text = replace("PostToolUseFailure", bashCall, { updatedToolOutput: "redacted" });
    assert.equal(text.replaceOutput, "redacted", "control: a string replaces the output");
    const other = replace("PostToolUseFailure", bashCall, {
      updatedToolOutput: { redacted: true },
    });
    assert.equal(other.replaceOutput, undefined);
    assert.ok(other.failure !== undefined, "the run is recorded as failed");
  });
});
