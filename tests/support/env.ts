import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Variables any harness or Pi reads to move its home; tests set their own values or none. */
const HOME_VARIABLES = [
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_PROJECT_DIR",
  "CLAUDE_CODE_STOP_HOOK_BLOCK_CAP",
  "CODEX_HOME",
  "CODEX_SQLITE_HOME",
  "GROK_HOME",
  "GROK_FOLDER_TRUST",
  "GEMINI_HOME",
  "ANTIGRAVITY_GEMINI_DIR",
  "PI_CODING_AGENT_DIR",
  "XDG_CONFIG_HOME",
];

export interface TestEnv {
  /** Real path of the temporary root; every other path is inside it. */
  root: string;
  home: string;
  agentDir: string;
  codexHome: string;
  grokHome: string;
  /** A real `git init` repository. */
  repo: string;
  /** Creates another `git init` repository under the root. */
  makeRepo(name: string): string;
  /** Writes a file (creating parent directories) and returns its path. */
  write(path: string, content: string, mode?: number): string;
  dispose(): void;
}

/**
 * A temporary HOME with Pi's agent dir, CODEX_HOME and GROK_HOME inside it, and a git repository.
 * Mutates process.env, so use one environment per test file (node --test runs each file in its own
 * process).
 */
export function createTestEnv(): TestEnv {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rosetta-test-")));
  const home = join(root, "home");
  const agentDir = join(home, ".pi", "agent");
  const codexHome = join(home, ".codex");
  const grokHome = join(home, ".grok");
  const repo = join(root, "repo");
  for (const dir of [home, agentDir, codexHome, grokHome, repo])
    mkdirSync(dir, { recursive: true });

  for (const name of HOME_VARIABLES) delete process.env[name];
  // Inside a git hook GIT_DIR names the checkout running the tests; `git init` would rewrite it.
  for (const name of Object.keys(process.env))
    if (name.startsWith("GIT_")) delete process.env[name];
  process.env.HOME = home;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.CODEX_HOME = codexHome;
  process.env.GROK_HOME = grokHome;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CONFIG_GLOBAL = join(home, ".gitconfig");
  execFileSync("git", ["init", "--quiet", repo], { stdio: "ignore" });

  return {
    root,
    home,
    agentDir,
    codexHome,
    grokHome,
    repo,
    makeRepo(name) {
      const dir = join(root, name);
      mkdirSync(dir, { recursive: true });
      execFileSync("git", ["init", "--quiet", dir], { stdio: "ignore" });
      return dir;
    },
    write(path, content, mode) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
      if (mode !== undefined) chmodSync(path, mode);
      return path;
    },
    dispose() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
