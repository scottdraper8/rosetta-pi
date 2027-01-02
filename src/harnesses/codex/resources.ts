import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asRecord, isDirectory } from "../../shared.js";
import { scanPolicy, skillRoots } from "../common/skills.js";
import type {
  CommandFile,
  Discovery,
  DiscoveryContext,
  RuleSource,
  Scope,
  SkillRoot,
} from "../types.js";
import {
  type ConfigLayer,
  type ConfigStack,
  codexHome,
  configStack,
  diagnostic,
  mergedConfig,
} from "./config.js";
import { DECLINED, HOME, PROMPTS, RULES, SKILLS } from "./profile.js";

const SCAN = scanPolicy({
  maxDepth: SKILLS.maxDepth,
  descendPastSkill: true,
  skipHidden: true,
  skipNames: [],
  followSymlinks: true,
  versionedPackages: false,
});

const SYSTEM_SCAN = scanPolicy({
  maxDepth: SKILLS.systemMaxDepth,
  descendPastSkill: false,
  skipHidden: true,
  skipNames: [],
  followSymlinks: false,
  versionedPackages: false,
});

const SCOPE: Readonly<Record<ConfigLayer["kind"], Scope>> = {
  system: "managed",
  user: "user",
  project: "project",
};

export function codexRules(ctx: DiscoveryContext): Discovery<RuleSource> {
  const home = codexHome(ctx);
  if (!home.usable)
    return {
      items: [],
      diagnostics: [
        diagnostic("invalid", home.path, HOME.variable, `Codex would not start: ${home.problem}`),
      ],
    };
  for (const name of RULES.globalFiles) {
    const path = join(home.path, name);
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    const body = text.trim();
    if (!body) continue;
    return {
      items: [
        {
          harness: "codex",
          path,
          scope: "user",
          kind: "context",
          name,
          description: undefined,
          trigger: { kind: "always" },
          body,
        },
      ],
      diagnostics: [],
    };
  }
  return { items: [], diagnostics: [] };
}

function bundledSkills(stack: ConfigStack): boolean {
  const table = asRecord(mergedConfig(stack)[SKILLS.configTable]);
  return asRecord(table?.[SKILLS.bundledKey])?.[SKILLS.enabledKey] !== false;
}

/** Project skills load whatever the project's Codex trust level; only config and hooks wait for trust. */
export function codexSkills(ctx: DiscoveryContext): Discovery<SkillRoot> {
  const stack = configStack(ctx);
  const seen = new Set<string>();
  const bundled = bundledSkills(stack);
  const items = [...stack.layers].reverse().flatMap((layer) => {
    const skills = join(layer.folder, SKILLS.dir);
    const roots = skillRoots("codex", SCOPE[layer.kind], [skills], SCAN, seen);
    if (layer.kind !== "user" || !bundled) return roots;
    const system = join(skills, SKILLS.systemDir);
    return [...roots, ...skillRoots("codex", "user", [system], SYSTEM_SCAN, seen, true)];
  });
  return {
    items,
    diagnostics: [
      ...stack.diagnostics.filter((item) => item.kind !== "untrusted"),
      diagnostic("unsupported", undefined, "plugins", DECLINED.plugins),
    ],
  };
}

/** Codex rust-v0.180.0 loads no custom prompts, so there are no commands to import. */
export function codexCommands(ctx: DiscoveryContext): Discovery<CommandFile> {
  const home = codexHome(ctx);
  const prompts = join(home.path, PROMPTS.dir);
  return {
    items: [],
    diagnostics:
      home.usable && isDirectory(prompts)
        ? [diagnostic("skipped", prompts, undefined, DECLINED.prompts)]
        : [],
  };
}
