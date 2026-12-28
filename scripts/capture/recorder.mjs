import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.CAPTURE_DIR;
const mark = process.argv[2];
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const stdin = Buffer.concat(chunks).toString("utf8");
let named;
try {
  named = JSON.parse(stdin).hook_event_name;
} catch {}
const event = process.env.GROK_HOOK_EVENT ?? named ?? "unknown";
const table = JSON.parse(readFileSync(join(dir, "replies.json"), "utf8"));
const key = mark && table[`${mark}/${event}`] ? `${mark}/${event}` : event;
const countFile = join(dir, `count-${key.replace("/", "-")}`);
const index = existsSync(countFile) ? Number(readFileSync(countFile, "utf8")) : 0;
writeFileSync(countFile, String(index + 1));
const replies = table[key] ?? [];
const reply = replies[Math.min(index, replies.length - 1)] ?? {};
const plumbing = new Set(["CAPTURE_DIR", "CAPTURE_ENV", "_"]);
const whole = process.env.CAPTURE_ENV === "all";
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) =>
      (whole && !plumbing.has(name) && !name.startsWith("__CF_")) ||
      name.startsWith("GROK_HOOK_") ||
      name === "GROK_SESSION_ID" ||
      name === "GROK_WORKSPACE_ROOT" ||
      (name.startsWith("CLAUDE") && !/TOKEN|SECRET|KEY|PASSWORD|CREDENTIAL/.test(name)) ||
      name.startsWith("CAPTURE_HANDLER_") ||
      name.startsWith("CAPTURE_PLANTED_"),
  ),
);
appendFileSync(
  join(dir, "records.jsonl"),
  `${JSON.stringify({ event, index, ...(mark ? { mark } : {}), cwd: process.cwd(), env, stdin, reply })}\n`,
);
if (reply.envFile && process.env.CLAUDE_ENV_FILE)
  appendFileSync(process.env.CLAUDE_ENV_FILE, reply.envFile);
if (reply.stderr) process.stderr.write(reply.stderr);
if (reply.stdout !== undefined)
  process.stdout.write(
    typeof reply.stdout === "string" ? reply.stdout : JSON.stringify(reply.stdout),
  );
process.exit(reply.exit ?? 0);
