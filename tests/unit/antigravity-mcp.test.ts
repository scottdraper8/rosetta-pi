import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

test("AG-11: mcp_config.json is read as HuJSON, so a BOM, comments and trailing commas are accepted and // inside a string is kept (oracle: agy 1.6.4 utils/mcp.standardizeJSON, hujson.Standardize; changelog, 1.6.2 entry)", async () => {
  const antigravity = await loadHarness("antigravity");
  env.write(
    join(env.home, ".gemini", "config", "mcp_config.json"),
    [
      "\uFEFF{",
      "  // servers for every project",
      '  "mcpServers": {',
      '    "remote": { "serverUrl": "https://example.test/mcp", },',
      "    /* a local one */",
      '    "local": { "command": "node", "args": ["server.js",], },',
      "  },",
      "}",
      "",
    ].join("\n"),
  );
  const found = antigravity.mcp(discoveryContext(env));
  assert.deepEqual(found.diagnostics, []);
  assert.deepEqual(
    found.items.map((item) => [item.scope, item.servers.map((server) => server.name)]),
    [["user", ["remote", "local"]]],
  );
});
