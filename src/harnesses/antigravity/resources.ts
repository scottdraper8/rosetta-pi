import { join } from "node:path";
import { isDirectory } from "../../shared.js";
import { scanPolicy, skillRoots } from "../common/skills.js";
import type {
  CommandFile,
  Diagnostic,
  Discovery,
  DiscoveryContext,
  ScanPolicy,
  SkillRoot,
} from "../types.js";
import { antigravityHome, personalAgentsDir, projectLevels, workingDir } from "./paths.js";
import { CUSTOMIZATION, DECLINED, SKILLS } from "./profile.js";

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
