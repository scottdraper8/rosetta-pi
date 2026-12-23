import { claude } from "./claude/index.js";
import { codex } from "./codex/index.js";
import type { Harness } from "./types.js";

export const harnesses: readonly Harness[] = [claude, codex];
