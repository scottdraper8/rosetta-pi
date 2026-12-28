import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.CAPTURE_DIR;
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const stdin = Buffer.concat(chunks).toString("utf8");
const event = process.env.GROK_HOOK_EVENT ?? "unknown";
const countFile = join(dir, `count-${event}`);
const index = existsSync(countFile) ? Number(readFileSync(countFile, "utf8")) : 0;
writeFileSync(countFile, String(index + 1));
const replies = JSON.parse(readFileSync(join(dir, "replies.json"), "utf8"))[event] ?? [];
const reply = replies[Math.min(index, replies.length - 1)] ?? {};
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) =>
      name.startsWith("GROK_HOOK_") ||
      name === "GROK_SESSION_ID" ||
      name === "GROK_WORKSPACE_ROOT" ||
      name === "CLAUDE_PROJECT_DIR" ||
      name.startsWith("CAPTURE_HANDLER_"),
  ),
);
appendFileSync(
  join(dir, "records.jsonl"),
  `${JSON.stringify({ event, index, cwd: process.cwd(), env, stdin, reply })}\n`,
);
if (reply.stderr) process.stderr.write(reply.stderr);
if (reply.stdout !== undefined)
  process.stdout.write(
    typeof reply.stdout === "string" ? reply.stdout : JSON.stringify(reply.stdout),
  );
process.exit(reply.exit ?? 0);
