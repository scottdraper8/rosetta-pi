import { antigravity } from "./antigravity/index.js";
import { claude } from "./claude/index.js";
import { grok } from "./grok/index.js";
import type { Harness } from "./types.js";

export const harnesses: readonly Harness[] = [claude, grok, antigravity];
