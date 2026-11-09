// Telegram delivery. Off until a bot token exists in ~/.config/tome/telegram.env (TELEGRAM_BOT_TOKEN=...,
// from @BotFather); until then status says it is not set up. The token is read from the file and never
// logged. A user links their chat with a one-time code: tome shows the code, the user sends
// "/start <code>" to the bot, and the poller binds that chat to the user.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { q, one, config } from "@tome/db";

const envFile = () => process.env.TOME_TELEGRAM_ENV ?? path.join(os.homedir(), ".config/tome/telegram.env");
const apiBase = () => (process.env.TOME_TELEGRAM_API ?? "https://api.telegram.org").replace(/\/$/, "");

let tokenCache: { at: number; token: string | null } | null = null;
function token(): string | null {
  if (tokenCache && Date.now() - tokenCache.at < 30_000) return tokenCache.token;
  let t: string | null = null;
  try {
    const m = fs.readFileSync(envFile(), "utf8").match(/^\s*(?:export\s+)?TELEGRAM_BOT_TOKEN\s*=\s*["']?([^"'\s]+)/m);
    t = m?.[1] ?? null;
  } catch { /* no file: Telegram is not set up */ }
  tokenCache = { at: Date.now(), token: t };
  return t;
}
/** Forget the cached token (tests, or right after the owner adds the file). */
export function resetTelegram() { tokenCache = null; bot = null; offset = 0; }

export const telegramConfigured = () => token() !== null;

async function call<T = any>(method: string, params: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
  const t = token();
  if (!t) throw new Error("Telegram is not set up");
  const res = await fetch(`${apiBase()}/bot${t}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const out = (await res.json()) as { ok: boolean; result?: T; description?: string };
  // the error never includes the request URL, which holds the token
  if (!out.ok) throw new Error(`Telegram ${method}: ${out.description ?? res.status}`);
  return out.result as T;
}

let bot: { username: string } | null = null;
async function botInfo(): Promise<{ username: string } | null> {
  if (bot) return bot;
  try { bot = { username: (await call<{ username: string }>("getMe")).username }; } catch { bot = null; }
  return bot;
}

export interface TelegramStatus { configured: boolean; linked: boolean; name: string | null; bot: string | null; muted: string[]; why?: string }

export async function telegramStatus(userId: string): Promise<TelegramStatus> {
  const s = await one<any>("select telegram_chat_id, telegram_name, muted from notify_settings where user_id = $1", [userId]);
  const muted: string[] = s?.muted ?? [];
  if (!telegramConfigured()) return { configured: false, linked: false, name: null, bot: null, muted, why: "Telegram is not set up on this tome server yet." };
  const b = await botInfo();
  return { configured: true, linked: Boolean(s?.telegram_chat_id), name: s?.telegram_name ?? null, bot: b?.username ?? null, muted };
}

/** A fresh one-time code for linking this user's Telegram chat. */
export async function telegramLink(userId: string): Promise<{ code: string; expiresAt: string; bot: string | null; url: string | null; say: string }> {
  if (!telegramConfigured()) throw new Error("Telegram is not set up on this tome server yet.");
  const ttl = Number(await config("notify.telegram_link_ttl_secs"));
  const code = crypto.randomBytes(5).toString("hex");
  const expires = new Date(Date.now() + ttl * 1000);
  await q(
    `insert into notify_settings (user_id, link_code, link_expires) values ($1,$2,$3)
     on conflict (user_id) do update set link_code = $2, link_expires = $3, updated_at = now()`,
    [userId, code, expires],
  );
  const b = await botInfo();
  return {
    code, expiresAt: expires.toISOString(), bot: b?.username ?? null,
    url: b ? `https://t.me/${b.username}?start=${code}` : null,
    say: b ? `Open @${b.username} in Telegram and send: /start ${code}` : `Send this to the tome bot in Telegram: /start ${code}`,
  };
}

export async function telegramUnlink(userId: string): Promise<void> {
  await q("update notify_settings set telegram_chat_id = null, telegram_name = null, telegram_linked_at = null, link_code = null, link_expires = null, updated_at = now() where user_id = $1", [userId]);
}

/** Send one notification to the user's linked chat. Returns why not when it was not sent. */
export async function telegramSend(userId: string, n: { kind: string; title: string; body: string }): Promise<{ sent: boolean; why?: string }> {
  if (!telegramConfigured()) return { sent: false, why: "not set up" };
  const s = await one<any>("select telegram_chat_id, muted from notify_settings where user_id = $1", [userId]);
  if (!s?.telegram_chat_id) return { sent: false, why: "not linked" };
  if ((s.muted ?? []).includes(n.kind)) return { sent: false, why: "muted" };
  const text = `${n.title}\n${n.body}`.trim().slice(0, 4000);
  try {
    await call("sendMessage", { chat_id: s.telegram_chat_id, text, disable_web_page_preview: true });
    return { sent: true };
  } catch (e) {
    return { sent: false, why: (e as Error).message };
  }
}

let offset = 0;
/** Read new messages to the bot once and bind any valid "/start <code>". Returns how many chats were linked. */
export async function telegramPollOnce(waitSecs = 0): Promise<number> {
  const updates = await call<any[]>("getUpdates", { offset, timeout: waitSecs, allowed_updates: ["message"] }, (waitSecs + 10) * 1000);
  let linked = 0;
  for (const u of updates) {
    offset = Math.max(offset, Number(u.update_id) + 1);
    const msg = u.message;
    const chatId = msg?.chat?.id;
    const m = typeof msg?.text === "string" ? msg.text.trim().match(/^\/start(?:@\w+)?\s+([0-9a-f]{10})$/i) : null;
    if (chatId === undefined) continue;
    if (!m) {
      if (/^\/start/.test(msg?.text ?? "")) await call("sendMessage", { chat_id: chatId, text: "To link this chat, open tome, go to Settings, press Link Telegram and send the code shown there." }).catch(() => {});
      continue;
    }
    const name = msg.from?.username ? `@${msg.from.username}` : (msg.from?.first_name ?? null);
    const row = await one<{ user_id: string }>(
      `update notify_settings set telegram_chat_id = $2, telegram_name = $3, telegram_linked_at = now(), link_code = null, link_expires = null, updated_at = now()
        where link_code = $1 and link_expires > now() returning user_id`,
      [m[1].toLowerCase(), String(chatId), name],
    );
    if (row) { linked++; await call("sendMessage", { chat_id: chatId, text: "Linked. tome will send your trade, limit and coach notices here. Mute kinds or unlink in tome's settings." }).catch(() => {}); }
    else await call("sendMessage", { chat_id: chatId, text: "That code is not valid any more. Press Link Telegram in tome for a new one." }).catch(() => {});
  }
  return linked;
}

/** Keep reading the bot's messages while a token exists. Returns a stop function. */
export function startTelegram(log: (s: string) => void = (s) => console.log(`[telegram] ${s}`)): () => void {
  let stop = false;
  let said = "";
  const say = (s: string) => { if (s !== said) { said = s; log(s); } };
  (async () => {
    while (!stop) {
      if (!telegramConfigured()) { say("not set up (no bot token file); notices stay in the app"); await new Promise((r) => setTimeout(r, 60_000)); continue; }
      try {
        const n = await telegramPollOnce(25);
        say("bot connected");
        if (n > 0) log(`linked ${n} chat${n === 1 ? "" : "s"}`);
      } catch (e) {
        say(`poll failed: ${(e as Error).message}`);
        await new Promise((r) => setTimeout(r, 10_000));
      }
    }
  })();
  return () => { stop = true; };
}
