// Re-run the deterministic checks on the latest eval run's transcripts (no new model calls).
import { q, one, db } from "@tome/db";
import { untraced } from "./trace.ts";
const u = await one<{ id: string }>("select id from users where username like 'eval%' order by username desc limit 1");
const chats = await q<{ id: string }>("select id from chats where user_id = $1 order by created_at", [u!.id]);
let pass = 0;
for (const c of chats) {
  const msgs = await q<{ role: string; content: any[] }>("select role, content from messages where chat_id = $1 order by id", [c.id]);
  const prompt = msgs[0]!.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  const toolText = msgs.filter((x) => x.role === "tool").flatMap((x) => x.content.map((b: any) => (typeof b.content === "string" ? b.content : JSON.stringify(b.content)))).join("\n");
  const answer = msgs.filter((x) => x.role === "assistant").flatMap((x) => x.content.filter((b: any) => b.type === "text").map((b: any) => b.text)).join("\n");
  const inputs = JSON.stringify(msgs.filter((x) => x.role === "assistant").flatMap((x) => x.content.filter((b: any) => b.type === "tool_use").map((b: any) => b.input)));
  const bad = untraced(answer, `${prompt}\n${inputs}`, toolText);
  for (const f of bad) { const i = answer.indexOf(f); console.log("     ", JSON.stringify(answer.slice(Math.max(0, i - 90), i + 40))); }
  if (!bad.length) pass++;
  console.log(`${bad.length ? "FAIL" : "pass"}  ${prompt.slice(0, 50).padEnd(50)} ${bad.join(" | ")}`);
}
console.log(`${pass}/${chats.length} trace every figure`);
await db().end();
