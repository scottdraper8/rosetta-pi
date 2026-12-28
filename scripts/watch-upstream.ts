import { createHash } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  type Artifact,
  type BinaryArtifact,
  type CaptureArtifact,
  type DocsArtifact,
  type GitArtifact,
  type InstalledArtifact,
  type Ledger,
  type LocalArtifact,
  loadLedgers,
  type NpmArtifact,
} from "./check-evidence.ts";

export const allowedHosts = new Set([
  "api.github.com",
  "registry.npmjs.org",
  "code.claude.com",
  "learn.chatgpt.com",
  "antigravity.google",
  "docs.grok.com",
  "x.ai",
  "antigravity-cli-auto-updater-974169037036.us-central1.run.app",
]);
export const responseLimit = 512 * 1024;
export const tarballLimit = 32 * 1024 * 1024;
const requestTimeoutMs = 10_000;
const runTimeoutMs = 120_000;
const concurrency = 3;

export type Outcome = "unchanged" | "review-required" | "check-unavailable" | "unknown";
export interface Result {
  system: string;
  artifact: string;
  kind: string;
  outcome: Outcome;
  detail: string;
  observed: Record<string, string>;
  claims: string[];
  links: string[];
}
export interface Fetched {
  status: number;
  contentType: string;
  body: Uint8Array;
}
export type Fetch = (url: string, maxBytes: number) => Promise<Fetched>;
export interface Deps {
  fetch: Fetch;
  readPackageJson: () => Promise<unknown>;
}

export class Unavailable extends Error {}
export class Unrecognized extends Error {}

type Transport = (url: string, init: RequestInit) => Promise<Response>;

export function httpFetcher(
  options: { transport?: Transport; token?: string; signal?: AbortSignal } = {},
): Fetch {
  const transport: Transport = options.transport ?? ((url, init) => fetch(url, init));
  const run = options.signal ?? AbortSignal.timeout(runTimeoutMs);
  return async (url, maxBytes) => {
    let host: string;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") throw new Error("not https");
      host = parsed.hostname;
    } catch {
      throw new Unrecognized(`not an https URL: ${url}`);
    }
    if (!allowedHosts.has(host)) throw new Unrecognized(`host ${host} is not on the allowlist`);
    const headers: Record<string, string> = { "User-Agent": "rosetta-pi-upstream-watch" };
    if (host === "api.github.com") {
      headers.Accept = "application/vnd.github+json";
      headers["X-GitHub-Api-Version"] = "2022-11-28";
      if (options.token) headers.Authorization = `Bearer ${options.token}`;
    }
    const signal = AbortSignal.any([run, AbortSignal.timeout(requestTimeoutMs)]);
    let response: Response;
    try {
      response = await transport(url, { method: "GET", headers, redirect: "error", signal });
    } catch {
      throw new Unavailable(`${url}: request failed or timed out`);
    }
    if (response.status < 200 || response.status > 299) {
      await response.body?.cancel().catch(() => {});
      throw new Unavailable(`${url}: HTTP ${response.status}`);
    }
    const encoding = response.headers.get("content-encoding");
    const declared =
      encoding === null || encoding === "identity" ? response.headers.get("content-length") : null;
    if (declared !== null && Number(declared) > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new Unrecognized(`${url}: response of ${declared} bytes exceeds ${maxBytes}`);
    }
    if (!response.body) throw new Unrecognized(`${url}: empty response`);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Unrecognized(`${url}: response exceeds ${maxBytes} bytes`);
        }
        chunks.push(part.value);
      }
    } catch (error) {
      if (error instanceof Unrecognized) throw error;
      throw new Unavailable(`${url}: body read failed or timed out`);
    }
    if (declared !== null && Number(declared) !== size)
      throw new Unrecognized(`${url}: received ${size} of ${declared} bytes`);
    return {
      status: response.status,
      contentType: response.headers.get("content-type") ?? "",
      body: Buffer.concat(chunks),
    };
  };
}

function tableCell(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Unrecognized(`${what} is not an object`);
  return value as Record<string, unknown>;
}

function string(value: unknown, what: string, pattern?: RegExp): string {
  if (typeof value !== "string" || value.length === 0 || (pattern && !pattern.test(value)))
    throw new Unrecognized(`${what} is missing or malformed`);
  return value;
}

function utf8(body: Uint8Array, what: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    throw new Unrecognized(`${what} is not UTF-8`);
  }
}

async function getJson(fetcher: Fetch, url: string): Promise<Record<string, unknown>> {
  const response = await fetcher(url, responseLimit);
  if (!/^application\/(?:[\w.+-]+\+)?json\b/.test(response.contentType))
    throw new Unrecognized(`${url}: content type ${response.contentType || "missing"}`);
  try {
    return record(JSON.parse(utf8(response.body, url)), url);
  } catch (error) {
    if (error instanceof Unrecognized) throw error;
    throw new Unrecognized(`${url}: malformed JSON`);
  }
}

const sha1 = /^[0-9a-f]{40}$/;
const semver = /^\d+\.\d+\.\d+$/;

export function sha256(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function normalizeMarkdown(text: string): string {
  const lines = text
    .replace(/^﻿/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""));
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return `${lines.join("\n")}\n`;
}

export function untar(archive: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const text = (from: number, length: number): string => {
    const raw = Buffer.from(archive.subarray(from, from + length)).toString("utf8");
    const end = raw.indexOf("\0");
    return end < 0 ? raw : raw.slice(0, end);
  };
  let offset = 0;
  let longName: string | undefined;
  while (offset + 512 <= archive.length) {
    if (archive.subarray(offset, offset + 512).every((byte) => byte === 0)) break;
    const sizeField = text(offset + 124, 12).trim();
    if (!/^[0-7]+$/.test(sizeField)) throw new Unrecognized("tarball header is malformed");
    const size = Number.parseInt(sizeField, 8);
    const type = String.fromCharCode(archive[offset + 156] ?? 0);
    const prefix = text(offset + 257, 6).startsWith("ustar") ? text(offset + 345, 155) : "";
    const name = longName ?? (prefix ? `${prefix}/${text(offset, 100)}` : text(offset, 100));
    const start = offset + 512;
    if (start + size > archive.length) throw new Unrecognized("tarball is truncated");
    const data = archive.subarray(start, start + size);
    longName = undefined;
    if (type === "x") {
      const path = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(Buffer.from(data).toString("utf8"));
      longName = path?.[1];
    } else if (type === "L") {
      longName = Buffer.from(data).toString("utf8").replace(/\0+$/, "");
    } else if (type === "0" || type === "\0") {
      const slash = name.indexOf("/");
      files.set(slash < 0 ? name : name.slice(slash + 1), data);
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  return files;
}

interface Observation {
  outcome: "unchanged" | "review-required";
  detail: string;
  observed: Record<string, string>;
  links: string[];
}

async function observeGit(artifact: GitArtifact, fetcher: Fetch): Promise<Observation> {
  const base = `https://api.github.com/repos/${artifact.repo}`;
  const observed: Record<string, string> = {};
  let ref: Record<string, unknown>;
  if (artifact.watch.track === "latest-release") {
    const release = await getJson(fetcher, `${base}/releases/latest`);
    if (release.draft !== false || release.prerelease !== false)
      throw new Unrecognized(`${artifact.repo}: latest release is a draft or prerelease`);
    const tag = string(release.tag_name, "release tag_name");
    if (!new RegExp(artifact.watch.tagPattern).test(tag))
      throw new Unrecognized(
        `${artifact.repo}: latest release ${tag} does not match the tag pattern`,
      );
    observed.tag = tag;
    ref = record(
      (await getJson(fetcher, `${base}/git/ref/tags/${encodeURIComponent(tag)}`)).object,
      "tag ref",
    );
    if (ref.type === "tag")
      ref = record(
        (await getJson(fetcher, `${base}/git/tags/${string(ref.sha, "tag sha", sha1)}`)).object,
        "annotated tag",
      );
  } else {
    ref = record(
      (await getJson(fetcher, `${base}/git/ref/heads/${artifact.watch.branch}`)).object,
      "branch ref",
    );
  }
  if (ref.type !== "commit") throw new Unrecognized(`${artifact.repo}: ref does not name a commit`);
  const commit = string(ref.sha, "commit sha", sha1);
  observed.commit = commit;
  const links = [`https://github.com/${artifact.repo}/compare/${artifact.revision}...${commit}`];
  if (observed.tag) links.push(`https://github.com/${artifact.repo}/releases/tag/${observed.tag}`);
  if (commit === artifact.revision && observed.tag === artifact.tag)
    return {
      outcome: "unchanged",
      detail: "Tracked ref is the reviewed revision.",
      observed,
      links,
    };
  const byDir = new Map<string, string[]>();
  for (const path of Object.keys(artifact.files)) {
    const slash = path.lastIndexOf("/");
    const dir = slash < 0 ? "" : path.slice(0, slash);
    byDir.set(dir, [...(byDir.get(dir) ?? []), path]);
  }
  const changed: string[] = [];
  for (const [dir, paths] of byDir) {
    const treeish = dir ? `${commit}:${dir.split("/").map(encodeURIComponent).join("/")}` : commit;
    const tree = await getJson(fetcher, `${base}/git/trees/${treeish}`);
    if (tree.truncated !== false || !Array.isArray(tree.tree))
      throw new Unrecognized(
        `${artifact.repo}: tree listing for ${dir || "/"} is truncated or malformed`,
      );
    const entries = new Map<string, Record<string, unknown>>();
    for (const item of tree.tree) {
      const entry = record(item, "tree entry");
      entries.set(string(entry.path, "tree entry path"), entry);
    }
    for (const path of paths) {
      const entry = entries.get(dir ? path.slice(dir.length + 1) : path);
      const sha = entry === undefined ? "missing" : string(entry.sha, "tree entry sha", sha1);
      observed[path] =
        entry?.type === "blob" || entry === undefined ? sha : `${String(entry.type)}`;
      if (observed[path] !== artifact.files[path]) changed.push(path);
    }
  }
  for (const path of Object.keys(artifact.files))
    links.push(`https://github.com/${artifact.repo}/blob/${commit}/${path}`);
  return changed.length === 0
    ? {
        outcome: "unchanged",
        detail: `Tracked ref moved to ${commit}; every cited file has the reviewed blob.`,
        observed,
        links,
      }
    : {
        outcome: "review-required",
        detail: `Cited files changed or missing at ${commit}: ${changed.join(", ")}.`,
        observed,
        links,
      };
}

async function observeNpm(artifact: NpmArtifact, fetcher: Fetch): Promise<Observation> {
  const latest = await getJson(fetcher, `https://registry.npmjs.org/${artifact.package}/latest`);
  if (latest.name !== artifact.package)
    throw new Unrecognized(`registry returned ${String(latest.name)} for ${artifact.package}`);
  const version = string(latest.version, "latest version", semver);
  const dist = record(latest.dist, "dist");
  const integrity = string(dist.integrity, "dist.integrity", /^sha512-[A-Za-z0-9+/]{86}==$/);
  const observed: Record<string, string> = { version, integrity };
  const links = [`https://www.npmjs.com/package/${artifact.package}/v/${version}?activeTab=code`];
  if (version === artifact.version) {
    return integrity === artifact.integrity
      ? { outcome: "unchanged", detail: "Latest is the reviewed version.", observed, links }
      : {
          outcome: "review-required",
          detail: "Latest is the reviewed version number with a different integrity.",
          observed,
          links,
        };
  }
  const tarball = string(dist.tarball, "dist.tarball", /^https:\/\/registry\.npmjs\.org\//);
  const response = await fetcher(tarball, tarballLimit);
  const digest = `sha512-${createHash("sha512").update(response.body).digest("base64")}`;
  if (digest !== integrity) throw new Unrecognized(`${tarball}: integrity does not match`);
  let files: Map<string, Uint8Array>;
  try {
    files = untar(gunzipSync(response.body, { maxOutputLength: 256 * 1024 * 1024 }));
  } catch (error) {
    if (error instanceof Unrecognized) throw error;
    throw new Unrecognized(`${tarball}: not a readable gzip tarball`);
  }
  const changed: string[] = [];
  for (const [path, reviewed] of Object.entries(artifact.files)) {
    const data = files.get(path);
    observed[path] = data === undefined ? "missing" : sha256(data);
    if (observed[path] !== reviewed) changed.push(path);
  }
  return changed.length === 0
    ? {
        outcome: "unchanged",
        detail: `Latest is ${version}; every cited file has the reviewed sha256.`,
        observed,
        links,
      }
    : {
        outcome: "review-required",
        detail: `Latest is ${version}; cited files changed or missing: ${changed.join(", ")}.`,
        observed,
        links,
      };
}

async function observeDocs(artifact: DocsArtifact, fetcher: Fetch): Promise<Observation> {
  const response = await fetcher(artifact.url, responseLimit);
  if (!/^text\/(?:markdown|plain)\b/.test(response.contentType))
    throw new Unrecognized(`${artifact.url}: content type ${response.contentType || "missing"}`);
  const body = normalizeMarkdown(utf8(response.body, artifact.url));
  if (body.trim().length === 0) throw new Unrecognized(`${artifact.url}: empty body`);
  const digest = sha256(body);
  return {
    outcome: digest === artifact.sha256 ? "unchanged" : "review-required",
    detail:
      digest === artifact.sha256
        ? "Normalized body is the reviewed one."
        : "Normalized body differs from the reviewed one.",
    observed: { sha256: digest },
    links: [artifact.url],
  };
}

async function observeBinary(artifact: BinaryArtifact, fetcher: Fetch): Promise<Observation> {
  const response = await fetcher(artifact.watch.versionUrl, responseLimit);
  const text = utf8(response.body, artifact.watch.versionUrl);
  const versions = new Set(
    [...text.matchAll(new RegExp(artifact.watch.pattern, "gm"))].map((match) => match[1] ?? ""),
  );
  const [version] = [...versions];
  if (versions.size !== 1 || version === undefined || !semver.test(version))
    throw new Unrecognized(`${artifact.watch.versionUrl}: no single version matches the pattern`);
  return {
    outcome: version === artifact.version ? "unchanged" : "review-required",
    detail:
      version === artifact.version
        ? "Vendor version pointer names the reviewed version."
        : `Vendor version pointer names ${version}.`,
    observed: { version },
    links: [artifact.watch.versionUrl],
  };
}

async function observeLocal(
  artifact: LocalArtifact,
  ledger: Ledger,
  deps: Deps,
): Promise<Observation> {
  let value: unknown = await deps.readPackageJson();
  for (const key of artifact.pin) value = record(value, `package.json at ${key}`)[key];
  const pin = string(value, `package.json ${artifact.pin.join(".")}`);
  const target = ledger.artifacts[artifact.artifact];
  if (target?.kind !== "npm") throw new Unrecognized(`${artifact.artifact} is not an npm artifact`);
  return {
    outcome: pin === target.version ? "unchanged" : "review-required",
    detail:
      pin === target.version
        ? `Local pin is the reviewed ${target.version}.`
        : `Local pin ${pin} differs from the reviewed ${target.version}.`,
    observed: { pin },
    links: [],
  };
}

async function observeBound(
  artifact: CaptureArtifact | InstalledArtifact,
  ledger: Ledger,
): Promise<Observation> {
  const binary = ledger.artifacts[artifact.binary];
  if (binary?.kind !== "binary")
    throw new Unrecognized(`${artifact.binary} is not a binary artifact`);
  const same = binary.version === artifact.version;
  return {
    outcome: same ? "unchanged" : "review-required",
    detail: same
      ? `Recorded from the reviewed ${binary.name} ${binary.version}.`
      : `Recorded from ${artifact.version}; the reviewed ${binary.name} is ${binary.version}, so record it again.`,
    observed: { version: artifact.version },
    links: [],
  };
}

function observe(artifact: Artifact, ledger: Ledger, deps: Deps): Promise<Observation> {
  switch (artifact.kind) {
    case "git":
      return observeGit(artifact, deps.fetch);
    case "npm":
      return observeNpm(artifact, deps.fetch);
    case "docs":
      return observeDocs(artifact, deps.fetch);
    case "binary":
      return observeBinary(artifact, deps.fetch);
    case "local":
      return observeLocal(artifact, ledger, deps);
    case "capture":
    case "installed":
      return observeBound(artifact, ledger);
  }
}

export async function check(ledgers: readonly Ledger[], deps: Deps): Promise<Result[]> {
  const jobs = ledgers.flatMap((ledger) =>
    Object.entries(ledger.artifacts).map(([name, artifact]) => ({ ledger, name, artifact })),
  );
  const results: Result[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const job = jobs[next++];
      if (!job) return;
      const { ledger, name, artifact } = job;
      const claims = ledger.claims
        .filter((claim) => claim.evidence.some((item) => item.artifact === name))
        .map((claim) => claim.id);
      const result: Result = {
        system: ledger.system,
        artifact: name,
        kind: artifact.kind,
        outcome: "unknown",
        detail: "",
        observed: {},
        claims,
        links: [],
      };
      try {
        Object.assign(result, await observe(artifact, ledger, deps));
      } catch (error) {
        result.outcome = error instanceof Unavailable ? "check-unavailable" : "unknown";
        result.detail =
          error instanceof Unavailable || error instanceof Unrecognized
            ? error.message
            : `unexpected failure: ${String(error)}`;
      }
      results.push(result);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results.sort(
    (a, b) => a.system.localeCompare(b.system) || a.artifact.localeCompare(b.artifact),
  );
}

export function exitCode(results: readonly Pick<Result, "outcome">[]): 0 | 1 | 2 {
  if (results.length === 0) return 2;
  if (results.some((r) => r.outcome === "unknown" || r.outcome === "check-unavailable")) return 2;
  return results.every((r) => r.outcome === "unchanged") ? 0 : 1;
}

export async function run(root: string, deps: Deps): Promise<Result[]> {
  const { ledgers, failures } = loadLedgers(root);
  if (failures.length > 0)
    return [
      {
        system: "ledger",
        artifact: "evidence",
        kind: "ledger",
        outcome: "unknown",
        detail: `The ledger is invalid: ${failures.slice(0, 5).join("; ")}`,
        observed: {},
        claims: [],
        links: [],
      },
    ];
  return check(ledgers, deps);
}

export function summary(results: readonly Result[], code: number): string {
  const lines = [
    "# Upstream watch",
    "",
    `Exit code ${code}. Unchanged means the reviewed identity still matches; it does not prove compatibility.`,
    "",
    "| System | Artifact | Outcome | Detail |",
    "| --- | --- | --- | --- |",
    ...results.map(
      (r) => `| ${r.system} | ${r.artifact} | ${r.outcome} | ${tableCell(r.detail)} |`,
    ),
  ];
  for (const r of results.filter((item) => item.outcome !== "unchanged")) {
    lines.push("", `## ${r.system}/${r.artifact}: ${r.outcome}`, "", r.detail, "");
    if (r.claims.length > 0) lines.push(`Claims to re-check: ${r.claims.join(", ")}`, "");
    for (const link of r.links) lines.push(`- ${link}`);
  }
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  if (process.argv.length > 2) {
    console.error(
      "Usage: node scripts/watch-upstream.ts (no options: the watch only observes; review edits the ledger by hand)",
    );
    process.exitCode = 2;
    return;
  }
  const root = process.cwd();
  const token = process.env.GITHUB_TOKEN;
  const deps: Deps = {
    fetch: httpFetcher(token ? { token } : {}),
    readPackageJson: async () => JSON.parse(await readFile(join(root, "package.json"), "utf8")),
  };
  const results = await run(root, deps);
  const code = exitCode(results);
  console.log(
    JSON.stringify({ checkedAt: new Date().toISOString(), exitCode: code, results }, null, 2),
  );
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary(results, code));
  process.exitCode = code;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) void main();
