import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { repoRoot } from "../support/source.ts";
import { type Expectation, type Mutant, mutants, wrappedHarnesses } from "./mutants.ts";

/**
 * Sensitivity probes (docs/testing.md): applies one mutant at a time to a temporary copy of `src/`,
 * runs the named tests against the copy, and requires each named test to fail by assertion.
 * A mutant that cannot be applied, a run that times out or crashes, and a named test that fails
 * for another reason (a hook or import error) make the probe invalid, never killed. Each probe
 * first runs the same tests on an unmutated copy: a named test that does not pass there makes the
 * probe invalid too, because its failure under the mutant would show nothing.
 */

type Verdict = "killed" | "survived" | "invalid";

interface Report {
  mutant: string;
  verdict: Verdict;
  detail: string;
}

interface TestResult {
  file: string;
  title: string;
  ok: boolean;
  failureType: string | undefined;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { timeout: { type: "string", default: "300000" } },
});
const timeoutMs = Number(values.timeout);

/** A disposable copy of `src/` that resolves packages from the repository's node_modules. */
function copySource(): { root: string; src: string } {
  const root = mkdtempSync(join(tmpdir(), "rosetta-mutant-"));
  cpSync(join(repoRoot, "src"), join(root, "src"), { recursive: true });
  cpSync(join(repoRoot, "package.json"), join(root, "package.json"));
  symlinkSync(join(repoRoot, "node_modules"), join(root, "node_modules"), "dir");
  return { root, src: join(root, "src") };
}

function occurrences(text: string, find: string): number {
  if (find === "") return 0;
  return text.split(find).length - 1;
}

/** Applies the mutant to the copy; returns why it could not be applied, if so. */
function apply(mutant: Mutant, src: string): string | undefined {
  const change = mutant.change;
  if (change.kind === "needle") {
    const file = join(src, change.file);
    if (!existsSync(file)) return `src/${change.file} does not exist`;
    const text = readFileSync(file, "utf8");
    const count = occurrences(text, change.find);
    if (count !== 1) return `needle matches ${count} times in src/${change.file}, not once`;
    writeFileSync(
      file,
      text.replace(change.find, () => change.replace),
    );
    return undefined;
  }
  const mutantsUrl = new URL("./mutants.ts", import.meta.url).href;
  for (const id of wrappedHarnesses(mutant)) {
    const dir = join(src, "harnesses", id);
    const index = join(dir, "index.ts");
    if (!existsSync(index)) return `src/harnesses/${id}/index.ts does not exist`;
    renameSync(index, join(dir, "index.unmutated.ts"));
    writeFileSync(
      index,
      [
        `import { ${id} as unmutated } from "./index.unmutated.ts";`,
        `import { wrapHarness } from ${JSON.stringify(mutantsUrl)};`,
        `export * from "./index.unmutated.ts";`,
        `export const ${id} = wrapHarness(${JSON.stringify(mutant.name)}, unmutated);`,
        "",
      ].join("\n"),
    );
  }
  return undefined;
}

/** Runs each test file in its own process against a source copy. */
async function runTests(
  files: readonly string[],
  src: string,
): Promise<{ results: TestResult[]; problem: string | undefined }> {
  const results: TestResult[] = [];
  for (const file of files) {
    const run = await runFile(file, src);
    if (run.problem) return { results, problem: `${file}: ${run.problem}` };
    results.push(...run.results);
  }
  return { results, problem: undefined };
}

/** Runs one test file against a source copy and reads per-test results from TAP. */
function runFile(
  file: string,
  src: string,
): Promise<{ results: TestResult[]; problem: string | undefined }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--test", "--test-reporter=tap", file], {
      cwd: repoRoot,
      env: { ...process.env, ROSETTA_SOURCE_ROOT: src },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      err += chunk.toString();
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ results: [], problem: `could not start node: ${error.message}` });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const results = parseTap(out, file);
      let problem: string | undefined;
      if (timedOut) problem = `timed out after ${timeoutMs} ms`;
      else if (signal) problem = `test process ended by ${signal}`;
      else if (results.length === 0) {
        problem = `no test results (exit ${code}): ${err.trim().split("\n").slice(-3).join(" ")}`;
      }
      resolve({ results, problem });
    });
  });
}

function parseTap(tap: string, file: string): TestResult[] {
  const results: TestResult[] = [];
  let current: TestResult | undefined;
  for (const line of tap.split("\n")) {
    const point = /^\s*(not ok|ok) \d+ - (.*?)(?: # (?:SKIP|TODO).*)?$/.exec(line);
    if (point) {
      current = {
        file,
        title: (point[2] ?? "").replace(/\\#/g, "#").replace(/\\\\/g, "\\"),
        ok: point[1] === "ok",
        failureType: undefined,
      };
      results.push(current);
      continue;
    }
    const type = /^\s*failureType: '?([A-Za-z]+)'?/.exec(line);
    if (type && current && !current.ok && current.failureType === undefined) {
      current.failureType = type[1];
    }
  }
  return results;
}

const find = (results: TestResult[], expectation: Expectation) =>
  results.filter((r) => r.file === expectation.file && r.title.startsWith(expectation.title));

async function probe(mutant: Mutant): Promise<Report> {
  const files = [...new Set(mutant.mustFail.map((e) => e.file))];
  const baseline = copySource();
  const mutated = copySource();
  try {
    const before = await runTests(files, baseline.src);
    if (before.problem)
      return { mutant: mutant.name, verdict: "invalid", detail: `baseline: ${before.problem}` };
    for (const expectation of mutant.mustFail) {
      const found = find(before.results, expectation);
      if (found.length !== 1) {
        return {
          mutant: mutant.name,
          verdict: "invalid",
          detail: `baseline: ${found.length} tests titled "${expectation.title}…" in ${expectation.file}`,
        };
      }
      if (!found[0]?.ok) {
        return {
          mutant: mutant.name,
          verdict: "invalid",
          detail: `baseline: "${expectation.title}…" does not pass unmutated`,
        };
      }
    }
    const problem = apply(mutant, mutated.src);
    if (problem)
      return { mutant: mutant.name, verdict: "invalid", detail: `not applied: ${problem}` };
    const after = await runTests(files, mutated.src);
    if (after.problem) return { mutant: mutant.name, verdict: "invalid", detail: after.problem };
    const survivors: string[] = [];
    for (const expectation of mutant.mustFail) {
      const [result] = find(after.results, expectation);
      if (!result) {
        return {
          mutant: mutant.name,
          verdict: "invalid",
          detail: `"${expectation.title}…" did not run`,
        };
      }
      if (result.ok) survivors.push(expectation.title);
      else if (result.failureType !== "testCodeFailure") {
        return {
          mutant: mutant.name,
          verdict: "invalid",
          detail: `"${expectation.title}…" failed with ${result.failureType ?? "an unknown failure"}, not an assertion`,
        };
      }
    }
    return survivors.length
      ? {
          mutant: mutant.name,
          verdict: "survived",
          detail: `still passing: ${survivors.join("; ")}`,
        }
      : {
          mutant: mutant.name,
          verdict: "killed",
          detail: `${mutant.mustFail.length} named test(s) failed`,
        };
  } finally {
    rmSync(baseline.root, { recursive: true, force: true });
    rmSync(mutated.root, { recursive: true, force: true });
  }
}

const selected = positionals.length ? mutants.filter((m) => positionals.includes(m.name)) : mutants;
const unknown = positionals.filter((name) => !mutants.some((m) => m.name === name));
if (unknown.length) {
  console.error(`unknown mutants: ${unknown.join(", ")}`);
  process.exit(2);
}

const reports: Report[] = [];
for (const mutant of selected) {
  const report = await probe(mutant);
  reports.push(report);
  console.log(
    `${report.verdict.padEnd(8)} ${mutant.name} (${mutant.claims.join(", ")}): ${report.detail}`,
  );
}

const count = (verdict: Verdict) => reports.filter((r) => r.verdict === verdict).length;
console.log(
  `\nkilled ${count("killed")}, survived ${count("survived")}, invalid ${count("invalid")}`,
);
process.exitCode = count("survived") > 0 ? 1 : count("invalid") > 0 ? 3 : 0;
