import assert from "node:assert/strict";
import { test } from "node:test";
import { importSource } from "../support/source.ts";

const { execHook } = await importSource<typeof import("../../src/hooks/exec.ts")>("hooks/exec.ts");

test("AG-34 X-13@codex: a timeout beyond Node's timer range does not cut the hook short (oracle: AG-34 accepts any int32 seconds, X-13@codex timeout in seconds; Node runs an overflowing setTimeout after 1 ms)", async () => {
  const result = await execHook(
    { kind: "exec", file: "/bin/sh", args: ["-c", "sleep 0.2; printf done"] },
    {
      cwd: process.cwd(),
      env: process.env,
      stdin: "",
      timeoutMs: 3_000_000_000,
      outputLimitBytes: 1024,
      signal: undefined,
    },
  );
  assert.equal(result.timedOut, false);
  assert.equal(result.stdout, "done");
  assert.equal(result.exitCode, 0);
});
