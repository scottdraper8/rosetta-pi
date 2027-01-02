import type { Harness } from "../types.js";
import { claudeAgents } from "./agents.js";
import { claudeGoals } from "./goals.js";
import { claudeHooks } from "./hooks.js";
import { claudeConsent, claudeRules } from "./memory.js";
import { claudeOnAccessInventory, claudeRulesOnAccess, claudeSkillsOnAccess } from "./nested.js";
import { target } from "./profile.js";
import { claudeCommands, claudeSkills } from "./resources.js";
import { claudeHome } from "./settings.js";

export const claude: Harness & { target: typeof target } = {
  id: "claude",
  label: "Claude Code",
  target,
  home: claudeHome,
  rules: claudeRules,
  rulesOnAccess: claudeRulesOnAccess,
  skillsOnAccess: claudeSkillsOnAccess,
  inventoryOnAccess: claudeOnAccessInventory,
  skills: claudeSkills,
  commands: claudeCommands,
  agents: claudeAgents,
  hooks: claudeHooks,
  goals: claudeGoals,
  consent: claudeConsent,
};
