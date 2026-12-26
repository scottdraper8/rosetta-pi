import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { asRecord, isDirectory } from "../../shared.js";
import { scanPolicy, skillRoots } from "../common/skills.js";
import type {
  CommandFile,
  Diagnostic,
  Discovery,
  DiscoveryContext,
  McpListing,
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
import { DECLINED, HOME, MCP, PROMPTS, RULES, SKILLS } from "./profile.js";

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

function visible(ctx: DiscoveryContext): {
  stack: ConfigStack;
  layers: ConfigLayer[];
  diagnostics: Diagnostic[];
} {
  const stack = configStack(ctx);
  const layers = stack.layers.filter((layer) => layer.disabledReason === undefined);
  return { stack, layers, diagnostics: [...stack.diagnostics] };
}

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

export function codexSkills(ctx: DiscoveryContext): Discovery<SkillRoot> {
  const { stack, layers, diagnostics } = visible(ctx);
  const seen = new Set<string>();
  const bundled = bundledSkills(stack);
  const items = [...layers].reverse().flatMap((layer) => {
    const skills = join(layer.folder, SKILLS.dir);
    const roots = skillRoots("codex", SCOPE[layer.kind], [skills], SCAN, seen);
    if (layer.kind !== "user" || !bundled) return roots;
    const system = join(skills, SKILLS.systemDir);
    return [...roots, ...skillRoots("codex", "user", [system], SYSTEM_SCAN, seen)];
  });
  return {
    items,
    diagnostics: [
      ...diagnostics,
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

export function codexMcp(ctx: DiscoveryContext): Discovery<McpListing> {
  const { layers, diagnostics } = visible(ctx);
  const items: McpListing[] = [];
  for (const layer of layers) {
    const table = layer.config[MCP.serversKey];
    if (table === undefined) continue;
    const servers = asRecord(table);
    if (!servers) {
      diagnostics.push(
        diagnostic("invalid", layer.configPath, MCP.serversKey, `${MCP.serversKey} is not a table`),
      );
      continue;
    }
    items.push({
      harness: "codex",
      label: `${layer.kind === "project" ? `${basename(join(layer.folder, ".."))}/` : ""}${basename(layer.folder)}/${HOME.configFile} (${layer.kind})`,
      path: layer.configPath,
      scope: SCOPE[layer.kind],
      servers: Object.entries(servers)
        .filter(([, value]) => asRecord(value))
        .map(([name, value]) => ({ name, enabled: asRecord(value)?.[MCP.enabledKey] !== false })),
    });
  }
  return { items, diagnostics };
}
