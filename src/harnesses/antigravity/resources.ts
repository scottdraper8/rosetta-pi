import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asRecord, errorMessage, isDirectory, isFile, realOrResolved } from "../../shared.js";
import { scanPolicy, skillRoots } from "../common/skills.js";
import type {
  CommandFile,
  Diagnostic,
  Discovery,
  DiscoveryContext,
  McpListing,
  ScanPolicy,
  SkillRoot,
} from "../types.js";
import { antigravityHome, projectLevels } from "./paths.js";
import { CUSTOMIZATION, DECLINED, MCP, SKILLS } from "./profile.js";

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  subject: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "antigravity", kind, path, subject, message };
}

/** `skills/<name>/SKILL.md` one level deep, plus `<package>/<semver>/SKILL.md` resolved to one version. */
export const SCAN: ScanPolicy = scanPolicy({
  maxDepth: 1,
  descendPastSkill: false,
  skipHidden: true,
  skipNames: [],
  followSymlinks: true,
  versionedPackages: true,
});

/**
 * Roots in Antigravity's precedence: the CLI roots, the project's customization folders (cwd
 * outward), `~/.gemini/config/skills` and its legacy copy, then `~/.agents/skills`.
 */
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
  items.push(
    ...skillRoots(
      "antigravity",
      "project",
      projectLevels(ctx.cwd)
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

/** Antigravity has no command files besides deprecated workflows, which are not imported (D6). */
export function antigravityCommands(ctx: DiscoveryContext): Discovery<CommandFile> {
  const home = antigravityHome(ctx).path;
  const dirs = DECLINED.workflows.userDirs.map((dir) => join(home, dir));
  for (const level of projectLevels(ctx.cwd))
    for (const name of CUSTOMIZATION.dirs)
      dirs.push(join(level, name, DECLINED.workflows.projectDir));
  const diagnostics = dirs
    .filter(isDirectory)
    .map((dir) => diagnostic("unsupported", dir, "workflows", DECLINED.workflows.message));
  return { items: [], diagnostics };
}

/** HuJSON to JSON as hujson.Standardize does it: comments and trailing commas become spaces. */
function standardizeHuJson(text: string): string {
  const out = [...text];
  let comma = -1;
  let i = 0;
  while (i < out.length) {
    const c = out[i];
    if (c === '"') {
      for (i++; i < out.length && out[i] !== '"'; i++) if (out[i] === "\\") i++;
      i++;
      comma = -1;
    } else if (c === "/" && out[i + 1] === "/") {
      for (; i < out.length && out[i] !== "\n"; i++) out[i] = " ";
    } else if (c === "/" && out[i + 1] === "*") {
      const start = i;
      for (i += 2; i < out.length && !(out[i] === "*" && out[i + 1] === "/"); i++);
      if (i >= out.length) throw new SyntaxError("unterminated block comment");
      for (let j = start; j <= i + 1; j++) if (out[j] !== "\n") out[j] = " ";
      i += 2;
    } else {
      if (c === ",") comma = i;
      else if (c === "}" || c === "]") {
        if (comma >= 0) out[comma] = " ";
        comma = -1;
      } else if (!/\s/.test(c ?? "")) comma = -1;
      i++;
    }
  }
  return out.join("");
}

function listing(path: string, label: string, scope: McpListing["scope"]) {
  if (!isFile(path)) return undefined;
  try {
    const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
    const servers = asRecord(asRecord(JSON.parse(standardizeHuJson(text)))?.[MCP.serversKey]) ?? {};
    const item: McpListing = {
      harness: "antigravity",
      label,
      path,
      scope,
      servers: Object.keys(servers)
        .filter((name) => asRecord(servers[name]))
        .map((name) => ({ name, enabled: true })),
    };
    return { item };
  } catch (error) {
    return { error: diagnostic("invalid", path, undefined, errorMessage(error)) };
  }
}

/** `~/.gemini/config/mcp_config.json` and the workspace's `.agents/mcp_config.json`, as HuJSON. */
export function antigravityMcp(ctx: DiscoveryContext): Discovery<McpListing> {
  const home = antigravityHome(ctx).path;
  const files: Array<{ path: string; label: string; scope: McpListing["scope"] }> = [
    { path: join(home, MCP.userFile), label: "~/.gemini/config/mcp_config.json", scope: "user" },
  ];
  files.push({
    path: join(realOrResolved(ctx.cwd), MCP.projectFile),
    label: MCP.projectFile,
    scope: "project",
  });
  const items: McpListing[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const file of files) {
    const read = listing(file.path, file.label, file.scope);
    if (read?.item) items.push(read.item);
    if (read?.error) diagnostics.push(read.error);
  }
  return { items, diagnostics };
}
