import type { Harness } from "../types.js";
import { antigravityAgents } from "./agents.js";
import { antigravityGoals } from "./goals.js";
import { antigravityHooks } from "./hooks.js";
import { antigravityHome } from "./paths.js";
import { target } from "./profile.js";
import { antigravityCommands, antigravitySkills } from "./resources.js";
import { antigravityRules } from "./rules.js";

export const antigravity: Harness & { target: typeof target } = {
  id: "antigravity",
  label: "Antigravity",
  target,
  home: antigravityHome,
  rules: antigravityRules,
  rulesOnAccess: () => ({ items: [], diagnostics: [] }),
  skills: antigravitySkills,
  commands: antigravityCommands,
  agents: antigravityAgents,
  hooks: antigravityHooks,
  goals: antigravityGoals,
};
