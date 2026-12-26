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
import { antigravityHome, personalAgentsDir, projectLevels, workingDir } from "./paths.js";
import { CUSTOMIZATION, DECLINED, MCP, SKILLS } from "./profile.js";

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

/** Antigravity has no command files besides deprecated workflows, which are not imported. */
export function antigravityCommands(ctx: DiscoveryContext): Discovery<CommandFile> {
  const home = antigravityHome(ctx).path;
  const dirs = DECLINED.workflows.userDirs.map((dir) => join(home, dir));
  for (const level of projectLevels(workingDir(ctx)))
    for (const name of CUSTOMIZATION.dirs)
      dirs.push(join(level, name, DECLINED.workflows.projectDir));
  const diagnostics = dirs
    .filter(isDirectory)
    .map((dir) => diagnostic("unsupported", dir, "workflows", DECLINED.workflows.message));
  return { items: [], diagnostics };
}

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
