import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import type { Ledger } from "./check-evidence.ts";
import {
  check,
  type Deps,
  exitCode,
  type Fetch,
  type Fetched,
  httpFetcher,
  type Result,
  run,
  Unavailable,
  Unrecognized,
} from "./watch-upstream.ts";

// Oracle: the exit-code contract in docs/maintenance.md. 0 only when every artifact is unchanged;
// 1 when an identity or local pin differs; 2 for access failures, unfamiliar responses or an invalid
// ledger, and 2 dominates 1.

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const blob = (char: string): string => char.repeat(40);
const reviewedAt = "2026-12-21T00:00:00Z";
const reviewNote = "Synthetic reviewed identity for the watch tests.";
const docsBody = "# Hooks\n\nHooks run in parallel.\n";
const npmIntegrity = `sha512-${"A".repeat(86)}==`;

function ledger(artifacts: Ledger["artifacts"]): Ledger {
  return {
    system: "codex",
    artifacts,
    claims: Object.keys(artifacts).map((name, index) => ({
      id: `CX-${index + 1}`,
      claim: "Synthetic claim.",
      status: "supported",
      evidence: [{ artifact: name, locator: "x", quote: "y" }],
      limits: "",
      verification: "ledger",
      reviewedAt,
    })),
  };
}

const gitArtifact = {
  kind: "git",
  repo: "owner/repo",
  revision: blob("a"),
  files: { "src/hooks.rs": blob("1"), "README.md": blob("2") },
  watch: { track: "branch", branch: "main" },
  reviewedAt,
  reviewNote,
} as const;

function json(value: unknown): Fetched {
  return {
    status: 200,
    contentType: "application/json; charset=utf-8",
    body: Buffer.from(JSON.stringify(value)),
  };
}

const captureArtifact = {
  kind: "capture",
  binary: "cli",
  captured: "2026-12-21",
  script: "scripts/capture/grok.ts",
  files: { "lifecycle.json": sha("capture") },
  reviewedAt,
  reviewNote,
} as const;

const installedArtifact = {
  kind: "installed",
  binary: "cli",
  root: "~/.grok/docs/user-guide",
  files: { "10-hooks.md": sha("guide") },
  reviewedAt,
  reviewNote,
} as const;

type Route = Fetched | Error | (() => Fetched);
function fake(routes: Record<string, Route>): Fetch & { calls: string[] } {
  const calls: string[] = [];
  const fetcher = async (url: string): Promise<Fetched> => {
    calls.push(url);
    const route = routes[url];
    if (route === undefined) throw new Unavailable(`${url}: HTTP 404`);
    if (route instanceof Error) throw route;
    return typeof route === "function" ? route() : route;
  };
  return Object.assign(fetcher, { calls });
}

function deps(fetcher: Fetch, pkg: unknown = {}): Deps {
  return { fetch: fetcher, readPackageJson: async () => pkg };
}

function gitRoutes(head: string, hooksBlob: string): Record<string, Route> {
  const api = "https://api.github.com/repos/owner/repo";
  return {
    [`${api}/git/ref/heads/main`]: json({ object: { type: "commit", sha: head } }),
    [`${api}/git/trees/${head}:src`]: json({
      truncated: false,
      tree: [{ path: "hooks.rs", type: "blob", sha: hooksBlob }],
    }),
    [`${api}/git/trees/${head}`]: json({
      truncated: false,
      tree: [
        { path: "README.md", type: "blob", sha: blob("2") },
        { path: "src", type: "tree", sha: blob("9") },
      ],
    }),
  };
}

function only(results: Result[]): Result {
  assert.equal(results.length, 1);
  const [result] = results;
  assert.ok(result);
  return result;
}

test("each artifact kind matching its reviewed identity is unchanged, exit 0", async () => {
  const fetcher = fake({
    ...gitRoutes(blob("a"), blob("1")),
    "https://registry.npmjs.org/pkg/latest": json({
      name: "pkg",
      version: "1.0.0",
      dist: { integrity: npmIntegrity, tarball: "https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz" },
    }),
    "https://docs.example.test/hooks.md": {
      status: 200,
      contentType: "text/markdown; charset=utf-8",
      body: Buffer.from("# Hooks  \r\n\r\nHooks run in parallel.\r\n\r\n\r\n"),
    },
    "https://x.ai/cli/stable": {
      status: 200,
      contentType: "text/plain",
      body: Buffer.from("1.2.3\n"),
    },
  });
  const results = await check(
    [
      ledger({
        repo: gitArtifact,
        pkg: {
          kind: "npm",
          package: "pkg",
          version: "1.0.0",
          integrity: npmIntegrity,
          files: { "index.js": sha("x") },
          reviewedAt,
          reviewNote,
        },
        page: {
          kind: "docs",
          url: "https://docs.example.test/hooks.md",
          retrieved: "2026-12-21",
          normalization: "markdown-v1",
          sha256: sha(docsBody),
          reviewedAt,
          reviewNote,
        },
        cli: {
          kind: "binary",
          name: "grok",
          version: "1.2.3",
          platform: "macos-aarch64",
          url: "https://x.ai/cli/grok-1.2.3-macos-aarch64",
          sha256: sha("binary"),
          watch: {
            versionUrl: "https://x.ai/cli/stable",
            pattern: "^([0-9]+\\.[0-9]+\\.[0-9]+)\\s*$",
          },
          reviewedAt,
          reviewNote,
        },
        pin: {
          kind: "local",
          package: "pkg",
          pin: ["devDependencies", "pkg"],
          artifact: "pkg",
          reviewedAt,
          reviewNote,
        },
        run: { ...captureArtifact, version: "1.2.3" },
        guide: { ...installedArtifact, version: "1.2.3" },
      }),
    ],
    deps(fetcher, { devDependencies: { pkg: "1.0.0" } }),
  );
  assert.deepEqual(
    results.map((r) => [r.artifact, r.outcome]),
    [
      ["cli", "unchanged"],
      ["guide", "unchanged"],
      ["page", "unchanged"],
      ["pin", "unchanged"],
      ["pkg", "unchanged"],
      ["repo", "unchanged"],
      ["run", "unchanged"],
    ],
  );
  assert.equal(exitCode(results), 0);
  assert.ok(
    !fetcher.calls.some((url) => url.includes("/git/trees/")),
    "an unmoved ref needs no blob reads",
  );
});

async function changedBlobScenario(checkFn: typeof check): Promise<void> {
  const fetcher = fake(gitRoutes(blob("b"), blob("3")));
  const result = only(await checkFn([ledger({ repo: gitArtifact })], deps(fetcher)));
  assert.equal(result.outcome, "review-required");
  assert.equal(exitCode([result]), 1);
  assert.match(result.detail, /src\/hooks\.rs/);
  assert.doesNotMatch(result.detail, /README\.md/);
  assert.deepEqual(result.claims, ["CX-1"]);
  assert.ok(
    result.links.includes(`https://github.com/owner/repo/compare/${blob("a")}...${blob("b")}`),
  );
}

test("a changed blob at the tracked ref requires review, exit 1", async () => {
  await changedBlobScenario(check);
});

test("sensitivity: the changed-blob test fails when a changed blob is reported unchanged", async () => {
  const blind: typeof check = async (ledgers, dependencies) =>
    (await check(ledgers, dependencies)).map((r) =>
      r.outcome === "review-required" ? { ...r, outcome: "unchanged" } : r,
    );
  await assert.rejects(changedBlobScenario(blind), assert.AssertionError);
});

test("a moved ref whose cited blobs are identical stays unchanged", async () => {
  const result = only(
    await check([ledger({ repo: gitArtifact })], deps(fake(gitRoutes(blob("b"), blob("1"))))),
  );
  assert.equal(result.outcome, "unchanged");
  assert.equal(exitCode([result]), 0);
});

test("a latest release that resolves through an annotated tag is compared at its commit", async () => {
  const api = "https://api.github.com/repos/owner/repo";
  const fetcher = fake({
    [`${api}/releases/latest`]: json({ draft: false, prerelease: false, tag_name: "v2.0.0" }),
    [`${api}/git/ref/tags/v2.0.0`]: json({ object: { type: "tag", sha: blob("c") } }),
    [`${api}/git/tags/${blob("c")}`]: json({ object: { type: "commit", sha: blob("d") } }),
    ...gitRoutes(blob("d"), blob("1")),
  });
  const artifact = {
    ...gitArtifact,
    tag: "v1.0.0",
    watch: { track: "latest-release", tagPattern: "^v\\d+\\.\\d+\\.\\d+$" },
  } as const;
  const result = only(await check([ledger({ repo: artifact })], deps(fetcher)));
  assert.equal(result.outcome, "unchanged");
  assert.equal(result.observed.commit, blob("d"));
  assert.equal(result.observed.tag, "v2.0.0");
});

test("a 404 and a timeout are check-unavailable, exit 2", async () => {
  for (const failure of [undefined, new Unavailable("request failed or timed out")]) {
    const routes = gitRoutes(blob("b"), blob("1"));
    const key = `https://api.github.com/repos/owner/repo/git/trees/${blob("b")}:src`;
    if (failure) routes[key] = failure;
    else delete routes[key];
    const result = only(await check([ledger({ repo: gitArtifact })], deps(fake(routes))));
    assert.equal(result.outcome, "check-unavailable");
    assert.equal(exitCode([result]), 2);
  }
});

test("the fetcher sends GET without redirects and maps statuses and timeouts to check-unavailable", async () => {
  const seen: RequestInit[] = [];
  const fetcher = httpFetcher({
    transport: async (_url, init) => {
      seen.push(init);
      return new Response("missing", { status: 404 });
    },
  });
  await assert.rejects(fetcher("https://x.ai/cli/stable", 1024), Unavailable);
  assert.equal(seen[0]?.method, "GET");
  assert.equal(seen[0]?.redirect, "error");
  const hung = httpFetcher({
    transport: (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
      ),
    signal: AbortSignal.timeout(20),
  });
  await assert.rejects(hung("https://x.ai/cli/stable", 1024), Unavailable);
});

test("truncated, oversized and off-allowlist responses are unrecognized", async () => {
  const respond = (body: string, headers: Record<string, string> = {}) =>
    httpFetcher({ transport: async () => new Response(body, { status: 200, headers }) });
  await assert.rejects(respond("x".repeat(2048))("https://x.ai/cli/stable", 1024), Unrecognized);
  await assert.rejects(
    respond("1.2.3", { "content-length": "99" })("https://x.ai/cli/stable", 1024),
    Unrecognized,
  );
  const fetched = await respond("1.2.3", { "content-type": "text/plain" })(
    "https://x.ai/cli/stable",
    1024,
  );
  assert.equal(Buffer.from(fetched.body).toString(), "1.2.3");
  await assert.rejects(respond("1.2.3")("https://evil.example/stable", 1024), Unrecognized);
  await assert.rejects(respond("1.2.3")("http://x.ai/cli/stable", 1024), Unrecognized);
});

test("unfamiliar responses are unknown, exit 2", async () => {
  const api = "https://api.github.com/repos/owner/repo";
  const docs = {
    kind: "docs",
    url: "https://docs.example.test/hooks.md",
    retrieved: "2026-12-21",
    normalization: "markdown-v1",
    sha256: sha(docsBody),
    reviewedAt,
    reviewNote,
  } as const;
  const cases: [Ledger["artifacts"][string], Record<string, Route>][] = [
    [gitArtifact, { [`${api}/git/ref/heads/main`]: json({ message: "Moved" }) }],
    [
      gitArtifact,
      {
        [`${api}/git/ref/heads/main`]: {
          status: 200,
          contentType: "text/html",
          body: Buffer.from("<html></html>"),
        },
      },
    ],
    [
      gitArtifact,
      {
        ...gitRoutes(blob("b"), blob("1")),
        [`${api}/git/trees/${blob("b")}:src`]: json({ truncated: true, tree: [] }),
      },
    ],
    [docs, { [docs.url]: { status: 200, contentType: "text/markdown", body: Buffer.from(" \n") } }],
    [docs, { [docs.url]: { status: 200, contentType: "text/html", body: Buffer.from(docsBody) } }],
    [
      {
        kind: "binary",
        name: "grok",
        version: "1.2.3",
        platform: "macos-aarch64",
        url: "https://x.ai/cli/grok",
        sha256: sha("binary"),
        watch: { versionUrl: "https://x.ai/cli/stable", pattern: "^([0-9]+\\.[0-9]+\\.[0-9]+)$" },
        reviewedAt,
        reviewNote,
      },
      {
        "https://x.ai/cli/stable": {
          status: 200,
          contentType: "text/plain",
          body: Buffer.from("<Error>NoSuchKey</Error>"),
        },
      },
    ],
  ];
  for (const [artifact, routes] of cases) {
    const result = only(await check([ledger({ a: artifact })], deps(fake(routes))));
    assert.equal(result.outcome, "unknown", result.detail);
    assert.equal(exitCode([result]), 2);
  }
});

function tarball(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, content] of Object.entries(files)) {
    const header = Buffer.alloc(512);
    header.write(`package/${name}`, 0, "utf8");
    header.write("0000644\0", 100);
    header.write(`${Buffer.byteLength(content).toString(8).padStart(11, "0")}\0`, 124);
    header.write("0", 156);
    header.write("ustar\0", 257);
    blocks.push(header);
    const data = Buffer.from(content);
    blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

test("a newer npm version is compared by cited file sha256", async () => {
  const artifact = {
    kind: "npm",
    package: "pkg",
    version: "1.0.0",
    integrity: npmIntegrity,
    files: { "dist/runner.js": sha("run()") },
    reviewedAt,
    reviewNote,
  } as const;
  const routesFor = (runner: string, integrityOverride?: string): Record<string, Route> => {
    const tgz = tarball({ "dist/runner.js": runner, "README.md": "readme" });
    const integrity =
      integrityOverride ?? `sha512-${createHash("sha512").update(tgz).digest("base64")}`;
    return {
      "https://registry.npmjs.org/pkg/latest": json({
        name: "pkg",
        version: "1.1.0",
        dist: { integrity, tarball: "https://registry.npmjs.org/pkg/-/pkg-1.1.0.tgz" },
      }),
      "https://registry.npmjs.org/pkg/-/pkg-1.1.0.tgz": {
        status: 200,
        contentType: "application/octet-stream",
        body: tgz,
      },
    };
  };
  const same = only(await check([ledger({ pkg: artifact })], deps(fake(routesFor("run()")))));
  assert.equal(same.outcome, "unchanged");
  const changed = only(
    await check([ledger({ pkg: artifact })], deps(fake(routesFor("run(appendUsage)")))),
  );
  assert.equal(changed.outcome, "review-required");
  assert.match(changed.detail, /dist\/runner\.js/);
  const forged = only(
    await check([ledger({ pkg: artifact })], deps(fake(routesFor("run()", npmIntegrity)))),
  );
  assert.equal(forged.outcome, "unknown");
});

test("a local pin that differs from the reviewed version requires review", async () => {
  const pkg = {
    kind: "npm",
    package: "pkg",
    version: "1.10.0",
    integrity: npmIntegrity,
    files: { "index.js": sha("x") },
    reviewedAt,
    reviewNote,
  } as const;
  const pin = {
    kind: "local",
    package: "pkg",
    pin: ["devDependencies", "pkg"],
    artifact: "pkg",
    reviewedAt,
    reviewNote,
  } as const;
  const results = await check(
    [ledger({ pin })].map((l) => ({ ...l, artifacts: { ...l.artifacts, pkg } })),
    deps(fake({}), { devDependencies: { pkg: "1.7.0" } }),
  );
  assert.equal(results.find((r) => r.artifact === "pin")?.outcome, "review-required");
  const missing = await check(
    [ledger({ pin })].map((l) => ({ ...l, artifacts: { ...l.artifacts, pkg } })),
    deps(fake({}), {}),
  );
  assert.equal(missing.find((r) => r.artifact === "pin")?.outcome, "unknown");
});

test("mixed review-required and check-unavailable results exit 2", async () => {
  const routes = gitRoutes(blob("b"), blob("3"));
  const results = await check(
    [
      ledger({
        repo: gitArtifact,
        cli: {
          kind: "binary",
          name: "grok",
          version: "1.2.3",
          platform: "macos-aarch64",
          url: "https://x.ai/cli/grok",
          sha256: sha("binary"),
          watch: { versionUrl: "https://x.ai/cli/stable", pattern: "^([0-9.]+)$" },
          reviewedAt,
          reviewNote,
        },
      }),
    ],
    deps(fake(routes)),
  );
  assert.deepEqual(results.map((r) => r.outcome).sort(), ["check-unavailable", "review-required"]);
  assert.equal(exitCode(results), 2);
  assert.equal(exitCode([]), 2);
});

test("a schema-invalid ledger is unknown, exit 2, and nothing is fetched", async () => {
  const root = mkdtempSync(join(tmpdir(), "watch-ledger-"));
  cpSync(join(repoRoot, "evidence"), join(root, "evidence"), { recursive: true });
  const codex = JSON.parse(readFileSync(join(root, "evidence", "codex.json"), "utf8"));
  codex.claims[0].status = "contradicted";
  writeFileSync(join(root, "evidence", "codex.json"), JSON.stringify(codex));
  const fetcher = fake({});
  const results = await run(root, deps(fetcher));
  assert.equal(only(results).outcome, "unknown");
  assert.equal(exitCode(results), 2);
  assert.deepEqual(fetcher.calls, []);
});

test("the watch has no acceptance or write mode", async () => {
  const evidence = ["claude", "codex", "grok", "antigravity", "pi"].map((system) =>
    readFileSync(join(repoRoot, "evidence", `${system}.json`)),
  );
  for (const option of ["--accept", "--write", "--update"]) {
    const outcome = await promisify(execFile)(
      process.execPath,
      [join(repoRoot, "scripts", "watch-upstream.ts"), option],
      { cwd: repoRoot },
    ).then(
      () => 0,
      (error: { code?: number }) => error.code,
    );
    assert.equal(outcome, 2, option);
  }
  ["claude", "codex", "grok", "antigravity", "pi"].forEach((system, index) => {
    assert.ok(
      readFileSync(join(repoRoot, "evidence", `${system}.json`)).equals(
        evidence[index] ?? Buffer.alloc(0),
      ),
    );
  });
  const source = readFileSync(join(repoRoot, "scripts", "watch-upstream.ts"), "utf8");
  assert.doesNotMatch(
    source,
    /\b(writeFile|writeFileSync|rename|renameSync|unlink|rmSync|copyFile|mkdir)\b/,
  );
  assert.deepEqual(
    [...source.matchAll(/appendFile\(([^,]+),/g)].map((m) => m[1]),
    ["process.env.GITHUB_STEP_SUMMARY"],
  );
});

test("a capture or installed file recorded from another version than its binary requires recording again, exit 1", async () => {
  const binary = {
    kind: "binary",
    name: "grok",
    version: "1.2.4",
    platform: "macos-aarch64",
    url: "https://x.ai/cli/grok-1.2.4-macos-aarch64",
    sha256: sha("binary"),
    watch: { versionUrl: "https://x.ai/cli/stable", pattern: "^([0-9]+\\.[0-9]+\\.[0-9]+)\\s*$" },
    reviewedAt,
    reviewNote,
  } as const;
  const fetcher = fake({
    "https://x.ai/cli/stable": {
      status: 200,
      contentType: "text/plain",
      body: Buffer.from("1.2.4\n"),
    },
  });
  const results = await check(
    [
      ledger({
        cli: binary,
        run: { ...captureArtifact, version: "1.2.3" },
        guide: { ...installedArtifact, version: "1.2.3" },
      }),
    ],
    deps(fetcher),
  );
  const bound = results.filter((r) => r.artifact !== "cli");
  assert.deepEqual(
    bound.map((r) => [r.artifact, r.outcome]),
    [
      ["guide", "review-required"],
      ["run", "review-required"],
    ],
  );
  for (const result of bound) assert.match(result.detail, /record it again/);
  assert.equal(exitCode(results), 1);
});
