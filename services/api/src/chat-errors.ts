// A failed chat turn, told two ways: one plain sentence for the user (never the provider, its billing or
// its keys), and, when the fault is on tome's side, an alert to the admins through the notification path.
import { q } from "@tome/db";

export type Notify = (userId: string, event: Record<string, unknown>) => void;

export const MODEL_UNAVAILABLE = "tome's model is unavailable right now. Try again in a moment.";
export const MODEL_BUSY = "The model is busy right now. Try again in a minute.";
export const TURN_FAILED = "Something went wrong while answering. Try again.";

type Kind = "billing" | "auth" | "busy" | "other";

export function classify(message: string): Kind {
  if (/\b402\b|billing_error|payment_required|more credits|insufficient.{0,12}credits|key limit exceeded|limit_usd/i.test(message)) return "billing";
  if (/\b401\b|\b403\b|authentication_error|permission_error|invalid.{0,10}key/i.test(message)) return "auth";
  if (/\b429\b|\b529\b|rate.?limit|overloaded/i.test(message)) return "busy";
  return "other";
}

const OPERATOR: Record<"billing" | "auth", { title: string; body: string }> = {
  billing: { title: "Chat model out of credits", body: "A chat turn failed with a billing error from the model provider (402, or the key's spend limit was reached). Add credits or raise the key's limit on OpenRouter; users see that the model is unavailable." },
  auth: { title: "Chat model key refused", body: "A chat turn failed because the model provider refused tome's key. Check the key in providers.env; users see that the model is unavailable." },
};

/** One alert per kind per window, so a run of failed turns does not flood the admins. */
const ALERT_EVERY_MS = 15 * 60_000;
const lastAlert = new Map<string, number>();

/** Tell every admin (bell, Telegram, events stream). Without an admin it goes to the log only. */
export async function alertAdmins(notify: Notify | undefined, key: string, title: string, body: string, now = Date.now()): Promise<number> {
  const prev = lastAlert.get(key);
  if (prev !== undefined && now - prev < ALERT_EVERY_MS) return 0;
  lastAlert.set(key, now);
  console.error(`[ops] ${title}: ${body}`);
  if (!notify) return 0;
  const admins = await q<{ id: string }>("select id from users where is_admin");
  for (const a of admins) notify(a.id, { type: "ops_alert", title, detail: body });
  return admins.length;
}

/** The user's sentence for a failed turn; the full error goes to the log only. */
export function chatError(e: unknown, notify?: Notify): string {
  const m = String((e as Error)?.message ?? e);
  console.error(`[chat] ${m.slice(0, 2000)}`);
  const kind = classify(m);
  if (kind === "billing" || kind === "auth") {
    const o = OPERATOR[kind];
    void alertAdmins(notify, `chat:${kind}`, o.title, o.body).catch((err) => console.error(`[ops] alert failed: ${(err as Error).message}`));
    return MODEL_UNAVAILABLE;
  }
  if (kind === "busy") return MODEL_BUSY;
  // a short error of tome's own (no such chat, a limit) is already a sentence; anything long or technical is not
  const plain = m.length <= 160 && /^[^{}<>\[\]\n]+$/.test(m) && !/https?:|stack|ECONN|status code|openrouter|anthropic|api[_ ]?key|\bat \w+ \(/i.test(m);
  return plain ? `${m[0]!.toUpperCase()}${m.slice(1)}` : TURN_FAILED;
}

/** Tests only: forget when each alert last went out. */
export function resetAlerts() { lastAlert.clear(); }
