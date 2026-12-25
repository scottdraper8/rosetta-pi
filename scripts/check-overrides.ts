/**
 * Probes each pnpm override for staleness: in a temporary copy of the manifests and lockfile it
 * removes that one override, relocks without running scripts, and fails when the affected version
 * no longer resolves, since the override then protects nothing. Needs the npm registry.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { overrideRecords, workspaceOverrides } from "./overrides.ts";

const root = process.cwd();
const failures: string[] = [];
const overrides = workspaceOverrides(readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"));

for (const record of overrideRecords(root)) {
  if (!overrides.has(record.selector)) continue;
  const dir = mkdtempSync(join(tmpdir(), "rosetta-override-probe-"));
  try {
    for (const file of ["package.json", "pnpm-lock.yaml"])
      copyFileSync(join(root, file), join(dir, file));
    const workspace = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== `${record.selector}: ${record.target}`)
      .join("\n");
    writeFileSync(join(dir, "pnpm-workspace.yaml"), workspace);
    execFileSync("pnpm", ["install", "--lockfile-only", "--ignore-scripts"], {
      cwd: dir,
      stdio: ["ignore", "ignore", "pipe"],
    });
    const lock = readFileSync(join(dir, "pnpm-lock.yaml"), "utf8");
    if (lock.includes(`\n  ${record.affected}:`))
      console.log(`${record.selector}: still needed (${record.affected} resolves without it)`);
    else
      failures.push(
        `Security override is stale: ${record.selector} (${record.affected} no longer resolves without it)`,
      );
  } catch (error) {
    failures.push(`${record.selector}: the probe could not relock: ${String(error)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  process.exit(1);
}
console.log("Override checks passed.");
