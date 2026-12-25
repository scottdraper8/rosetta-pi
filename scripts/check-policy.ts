import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OVERRIDES_FILE, overrideRecords, workspaceOverrides } from "./overrides.ts";

const root = process.cwd();
const failures: string[] = [];
const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const fullSha = /^[0-9a-f]{40}$/;
const hostPackages = new Set([
  "@earendil-works/pi-ai",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-tui",
  "typebox",
]);

function read(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function checkPackage(): void {
  const pkg = JSON.parse(read("package.json")) as Record<string, unknown>;
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const entries = (pkg[field] ?? {}) as Record<string, string>;
    for (const [name, version] of Object.entries(entries)) {
      if (!exactVersion.test(version))
        failures.push(`package.json ${field}.${name} is not an exact version: ${version}`);
      if (field === "dependencies" && hostPackages.has(name))
        failures.push(`package.json dependencies.${name} must be a peer dependency`);
    }
  }
  const peers = (pkg.peerDependencies ?? {}) as Record<string, string>;
  for (const [name, range] of Object.entries(peers)) {
    if (!hostPackages.has(name))
      failures.push(`package.json peerDependencies.${name} is not provided by Pi`);
    if (range !== "*") failures.push(`package.json peerDependencies.${name} must be "*"`);
  }
  const manager = pkg.packageManager;
  if (typeof manager !== "string" || !/^pnpm@\d+\.\d+\.\d+$/.test(manager))
    failures.push("package.json packageManager must pin an exact pnpm version");
}

function checkWorkflows(): void {
  const dir = join(root, ".github", "workflows");
  if (!existsSync(dir)) return;
  for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
    const label = `.github/workflows/${file}`;
    const text = read(label);
    for (const match of text.matchAll(/^\s*(?:-\s+)?uses:\s*([^\s#]+)(.*)$/gm)) {
      const reference = match[1] ?? "";
      if (reference.startsWith("./")) continue;
      const sha = reference.split("@")[1] ?? "";
      if (!fullSha.test(sha)) failures.push(`${label} uses ${reference} without a full commit SHA`);
      if (!/#\s*v\d/.test(match[2] ?? ""))
        failures.push(`${label} uses ${reference} without a version comment`);
    }
    for (const install of text.matchAll(/pip install[^\n]*/g)) {
      if (!/--require-hashes/.test(install[0]))
        failures.push(`${label} installs Python packages without --require-hashes`);
    }
    if (/permissions:\s*(?:read-all|write-all)/.test(text))
      failures.push(`${label} grants blanket permissions`);
    if (!/^permissions:/m.test(text)) failures.push(`${label} has no top-level permissions block`);
    if (/pull_request_target/.test(text)) failures.push(`${label} uses pull_request_target`);
    if (/continue-on-error:\s*true/.test(text)) failures.push(`${label} lets a step fail silently`);
    for (const job of text.split(/^ {2}[A-Za-z0-9_-]+:\s*$/m).slice(1)) {
      const steps = job.split(/^\s{6}- /m).slice(1);
      if (steps.length === 0) continue;
      if (!/^\s{4}timeout-minutes:\s*\d+/m.test(job))
        failures.push(`${label} has a job without timeout-minutes`);
      if (!/uses:\s*step-security\/harden-runner@/.test(steps[0] ?? ""))
        failures.push(`${label} has a job whose first step is not harden-runner`);
      if (!/egress-policy:\s*block/.test(steps[0] ?? ""))
        failures.push(`${label} has a harden-runner step without egress-policy: block`);
    }
    for (const checkout of text.matchAll(
      /uses:\s*actions\/checkout@[^\n]*\n(?:\s+with:\n(?:\s{10,}[^\n]*\n)*)?/g,
    )) {
      if (!/persist-credentials:\s*false/.test(checkout[0]))
        failures.push(`${label} checks out with persisted credentials`);
    }
  }
}

function checkDependabot(): void {
  const path = ".github/dependabot.yml";
  if (!existsSync(join(root, path))) {
    failures.push(`${path} is missing`);
    return;
  }
  const updates = read(path)
    .split(/^\s*- package-ecosystem:/m)
    .slice(1);
  if (updates.length === 0) failures.push(`${path} lists no ecosystems`);
  const ecosystems = new Set<string>();
  for (const update of updates) {
    const ecosystem = /^\s*(\S+)/.exec(update)?.[1] ?? "";
    ecosystems.add(ecosystem);
    if (!/open-pull-requests-limit:\s*0\b/.test(update))
      failures.push(`${path} allows routine version pull requests`);
    if (ecosystem === "npm" && !/versioning-strategy:\s*increase\s*$/m.test(update))
      failures.push(
        `${path} npm updates must use versioning-strategy: increase to keep exact pins`,
      );
  }
  for (const required of ["npm", "github-actions", "pip"])
    if (!ecosystems.has(required)) failures.push(`${path} does not cover ${required}`);
}

function checkOverrides(): void {
  const overrides = workspaceOverrides(read("pnpm-workspace.yaml"));
  let records: ReturnType<typeof overrideRecords>;
  try {
    records = overrideRecords(root);
  } catch (error) {
    failures.push(`${OVERRIDES_FILE} cannot be read: ${String(error)}`);
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  const recorded = new Set<string>();
  for (const record of records) {
    const label = `${OVERRIDES_FILE} ${record.selector}`;
    recorded.add(record.selector);
    if (overrides.get(record.selector) !== record.target)
      failures.push(
        `${label} is not the pnpm-workspace.yaml override ${record.selector}: ${record.target}`,
      );
    if (!exactVersion.test(record.target)) failures.push(`${label} target is not an exact version`);
    if (!record.affected?.includes("@")) failures.push(`${label} names no affected version`);
    if (
      !record.advisories?.length ||
      !record.advisories.every((id) => /^GHSA(-[0-9a-z]{4}){3}$/.test(id))
    )
      failures.push(`${label} must cite GHSA advisories`);
    if ((record.reason ?? "").length < 40) failures.push(`${label} needs a reason`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(record.expires ?? "") || record.expires < today)
      failures.push(`${label} expired on ${record.expires}; re-review or remove it`);
  }
  for (const [selector] of overrides)
    if (!recorded.has(selector))
      failures.push(`pnpm-workspace.yaml override ${selector} has no record in ${OVERRIDES_FILE}`);
  const pkg = JSON.parse(read("package.json")) as Record<string, unknown>;
  if (pkg.pnpm !== undefined)
    failures.push("package.json must not carry pnpm settings; use pnpm-workspace.yaml");
}

function checkPreCommit(): void {
  const path = ".pre-commit-config.yaml";
  if (!existsSync(join(root, path))) {
    failures.push(`${path} is missing`);
    return;
  }
  const text = read(path);
  for (const match of text.matchAll(/^\s*-?\s*repo:\s*(\S+)\s*\n\s*rev:\s*(\S+)(.*)$/gm)) {
    if (!fullSha.test(match[2] ?? ""))
      failures.push(`${path} pins ${match[1]} to ${match[2]}, not a full commit SHA`);
    if (!/#\s*v?\d/.test(match[3] ?? ""))
      failures.push(`${path} pins ${match[1]} without a version comment`);
  }
}

function checkPiFloor(): void {
  const floor = /export const PI_FLOOR = "([^"]+)";/.exec(read("src/pi.ts"))?.[1];
  const ci = join(".github", "workflows", "ci.yml");
  const matrix = existsSync(join(root, ci))
    ? /^\s*pi:\s*\["([^"]+)"\]/m.exec(read(ci))?.[1]
    : undefined;
  if (!floor) failures.push("src/pi.ts does not declare PI_FLOOR");
  else if (matrix !== floor)
    failures.push(`${ci} pi-floor typechecks Pi ${matrix ?? "(none)"}, not PI_FLOOR ${floor}`);
}

checkPackage();
checkPiFloor();
checkOverrides();
checkWorkflows();
checkDependabot();
checkPreCommit();

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  process.exit(1);
}
console.log("Policy checks passed.");
