import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { EventData } from "../../src/harnesses/types.ts";
import { createTestEnv, json } from "../support/env.ts";
import {
  binding,
  discoveryContext,
  eventData,
  handlersByCommand,
  loadHarness,
} from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

test("X-30@claude CC-54: each provider error type and HTTP status selects the StopFailure error type whose name matches it, 529 selects server_error, and the rest are unknown (oracle: Claude hooks docs, StopFailure input, error row)", async () => {
  const claude = await loadHarness("claude");
  env.write(
    join(env.home, ".claude", "settings.json"),
    json({ hooks: { StopFailure: [{ hooks: [{ type: "command", command: "/bin/true f" }] }] } }),
  );
  const handler = handlersByCommand(claude, discoveryContext(env)).get("/bin/true f");
  assert.ok(handler, "precondition: the StopFailure handler was discovered");
  const failure = binding(claude, "StopFailure");
  const errorOf = (status: number | undefined, type: string | undefined) => {
    const data: EventData = eventData(env, {
      moment: "settle",
      settle: {
        outcome: "error",
        stopReason: "error",
        lastAssistantText: "",
        error: { message: "", status, source: "request", ...(type ? { type } : {}) },
      },
    });
    assert.equal(
      failure.when?.(data),
      true,
      `precondition: StopFailure fires for ${status} ${type}`,
    );
    return claude.hooks.payload(handler, failure, data, undefined).error;
  };
  const byType: Record<string, string> = {
    rate_limit_error: "rate_limit",
    overloaded_error: "server_error",
    api_error: "server_error",
    timeout_error: "server_error",
    authentication_error: "authentication_failed",
    billing_error: "billing_error",
    invalid_request_error: "invalid_request",
    request_too_large: "invalid_request",
    not_found_error: "unknown",
    permission_error: "unknown",
  };
  for (const [type, expected] of Object.entries(byType))
    assert.equal(errorOf(undefined, type), expected, type);
  const byStatus: Record<number, string> = {
    400: "invalid_request",
    401: "authentication_failed",
    402: "billing_error",
    403: "unknown",
    404: "unknown",
    413: "invalid_request",
    429: "rate_limit",
    500: "server_error",
    502: "server_error",
    503: "server_error",
    504: "server_error",
    529: "server_error",
  };
  for (const [status, expected] of Object.entries(byStatus))
    assert.equal(errorOf(Number(status), undefined), expected, status);
  assert.equal(
    errorOf(500, "rate_limit_error"),
    "rate_limit",
    "the body's type wins over the status",
  );
  assert.equal(errorOf(undefined, undefined), "unknown");
});
