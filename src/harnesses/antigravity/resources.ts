import { readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { scanSkills } from "../../scan.js";
import { asRecord, isDirectory, isFile, readText, realOrResolved } from "../../shared.js";
import { readFrontmatter } from "../common/frontmatter.js";
import { scanPolicy, skillRoots } from "../common/skills.js";
import type {
  CommandFile,
  Diagnostic,
  Discovery,
  DiscoveryContext,
  ScanPolicy,
  Scope,
  SkillRoot,
} from "../types.js";
import { antigravityHome, personalAgentsDir, projectLevels, workingDir } from "./paths.js";
import { CUSTOMIZATION, SKILLS, WORKFLOWS } from "./profile.js";

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  subject: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "antigravity", kind, path, subject, message };
}

export const SCAN: ScanPolicy = scanPolicy({
  maxDepth: 1,
  descendPastSkill: false,
  skipHidden: true,
  skipNames: [],
  followSymlinks: true,
  versionedPackages: true,
});

export function antigravitySkills(ctx: DiscoveryContext): Discovery<SkillRoot> {
  const home = antigravityHome(ctx).path;
  const seen = new Set<string>();
  const items = [
    ...skillRoots(
      "antigravity",
      "user",
      SKILLS.userBeforeProject.map((dir) => join(home, dir)),
      SCAN,
      seen,
    ),
  ];
  const personal = personalAgentsDir(ctx);
  items.push(
    ...skillRoots(
      "antigravity",
      "project",
      personal === undefined ? [] : [join(personal, SKILLS.projectDir)],
      SCAN,
      seen,
    ),
  );
  items.push(
    ...skillRoots(
      "antigravity",
      "project",
      projectLevels(workingDir(ctx))
        .reverse()
        .flatMap((dir) => CUSTOMIZATION.dirs.map((name) => join(dir, name, SKILLS.projectDir))),
      SCAN,
      seen,
    ),
  );
  items.push(
    ...skillRoots(
      "antigravity",
      "user",
      [
        ...SKILLS.userAfterProject.map((dir) => join(home, dir)),
        join(ctx.homeDir, SKILLS.crossTool),
      ],
      SCAN,
      seen,
    ),
  );
  return { items, diagnostics: [] };
}

interface Workflow {
  name: string | undefined;
  description: string | undefined;
  disableSlash: boolean;
  body: string;
}

function scalar(value: unknown): string | undefined | Error {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return new Error("is not a single value");
}

export function parseYamlBlock(
  ctx: Pick<DiscoveryContext, "parse">,
  text: string,
): Record<string, unknown> | string {
  const read = (source: string) => {
    const parsed = ctx.parse.yaml(source);
    if (!parsed.ok) return parsed.error;
    if (parsed.value === null || parsed.value === undefined) return {};
    return asRecord(parsed.value) ?? "the frontmatter is not a mapping";
  };
  const first = read(text);
  if (typeof first !== "string") return first;
  const quoted = text.replace(
    WORKFLOWS.descriptionLine,
    (_whole, lead: string, value: string) => `${lead}${JSON.stringify(value.trim())}`,
  );
  return quoted === text ? first : read(quoted);
}

export function parseWorkflow(
  ctx: Pick<DiscoveryContext, "parse">,
  text: string,
): Workflow | string {
  const parts = text.split(WORKFLOWS.separator);
  if (parts.length < 3) return "it has no frontmatter between two --- lines";
  const data = parseYamlBlock(ctx, (parts[1] ?? "").trim());
  if (typeof data === "string") return `its frontmatter does not parse: ${data}`;
  const name = scalar(data[WORKFLOWS.nameKey]);
  const description = scalar(data[WORKFLOWS.descriptionKey]);
  if (name instanceof Error) return `its ${WORKFLOWS.nameKey} ${name.message}`;
  if (description instanceof Error) return `its ${WORKFLOWS.descriptionKey} ${description.message}`;
  return {
    name: name || undefined,
    description: description || undefined,
    disableSlash: data[WORKFLOWS.disableSlashKey] === true,
    body: parts.slice(2).join(WORKFLOWS.separator).trim(),
  };
}

function workflowRenderer(path: string, ctx: DiscoveryContext): NonNullable<CommandFile["render"]> {
  return (args) => {
    const text = readText(path);
    if (text === undefined) throw new Error(`${path} can no longer be read`);
    const workflow = parseWorkflow(ctx, text);
    if (typeof workflow === "string") throw new Error(`${path}: ${workflow}`);
    const extra = args.trim();
    return extra ? `${workflow.body}${WORKFLOWS.argumentSeparator}${extra}` : workflow.body;
  };
}

function skillName(root: SkillRoot, file: string, ctx: DiscoveryContext): string {
  const front = readFrontmatter(ctx.parse, readText(file) ?? "");
  const declared = scalar(front.data?.[WORKFLOWS.nameKey]);
  if (typeof declared === "string" && declared) return declared;
  const folder = dirname(file);
  return basename(dirname(folder) === root.path ? folder : dirname(folder));
}

function workflowDirs(ctx: DiscoveryContext): Array<{ scope: Scope; path: string }> {
  const personal = personalAgentsDir(ctx);
  return [
    ...(personal === undefined ? [] : [join(personal, WORKFLOWS.projectDir)]).map((path) => ({
      scope: "project" as const,
      path,
    })),
    ...projectLevels(workingDir(ctx))
      .reverse()
      .flatMap((dir) => CUSTOMIZATION.dirs.map((name) => join(dir, name, WORKFLOWS.projectDir)))
      .map((path) => ({ scope: "project" as const, path })),
    { scope: "user", path: join(antigravityHome(ctx).path, WORKFLOWS.userDir) },
  ];
}

function entries(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

export function antigravityCommands(ctx: DiscoveryContext): Discovery<CommandFile> {
  const skills = new Set<string>();
  for (const root of antigravitySkills(ctx).items)
    for (const file of scanSkills(root.path, root.scan)) skills.add(skillName(root, file, ctx));
  const items: CommandFile[] = [];
  const diagnostics: Diagnostic[] = [];
  const seen = new Set<string>();
  for (const dir of workflowDirs(ctx)) {
    if (!isDirectory(dir.path)) continue;
    const real = realOrResolved(dir.path);
    if (seen.has(real)) continue;
    seen.add(real);
    for (const entry of entries(dir.path)) {
      const path = join(dir.path, entry);
      if (isFile(join(path, WORKFLOWS.pythonManifest))) {
        diagnostics.push(diagnostic("unsupported", path, entry, WORKFLOWS.pythonMessage));
        continue;
      }
      if (!entry.endsWith(WORKFLOWS.extension) || !isFile(path)) continue;
      const workflow = parseWorkflow(ctx, readText(path) ?? "");
      if (typeof workflow === "string") {
        diagnostics.push(diagnostic("invalid", path, entry, `workflow not loaded: ${workflow}`));
        continue;
      }
      const name = workflow.name ?? entry.slice(0, -WORKFLOWS.extension.length);
      const skip = (message: string) =>
        diagnostics.push(diagnostic("skipped", path, name, message));
      if (workflow.disableSlash) skip(`${WORKFLOWS.disableSlashKey} is true`);
      else if (skills.has(name)) skip(`the Antigravity skill ${name} takes precedence`);
      else
        items.push({
          harness: "antigravity",
          path,
          scope: dir.scope,
          name,
          description: workflow.description,
          render: workflowRenderer(path, ctx),
        });
    }
  }
  return { items, diagnostics };
}
