import { antigravity } from "./antigravity/index.js";
import { claude } from "./claude/index.js";
import { codex } from "./codex/index.js";
import { grok } from "./grok/index.js";
import type { Harness } from "./types.js";

export const harnesses: readonly Harness[] = [claude, codex, grok, antigravity];
