// Hyperliquid royalties are billed: tome's trading key can trade but never transfer, so the user pays by
// signing a usdSend to tome's escrow address. A bill left unpaid past its due date turns the user's
// agents off the idea pool (ideaPoolAllowed) until it is paid.
// Paying the authors out of escrow in USDC is a later step; until then their shares stay recorded as owed.
import { z } from "zod";
import { q, one, config } from "@tome/db";
import { usdSendSpec, userSignedTypedData, ExchangeClient, baseUrlFor, type Network } from "@tome/hl";

/** Called inside the accrual's transaction: one bill per accrual that owes at least the minimum. */
export async function createBill(c: { query: (text: string, params?: any[]) => Promise<any> }, accrualId: number, amountUsdc: string): Promise<void> {
  const [min, days, dest] = await Promise.all([config<number>("royalty.hl_min_bill_usd"), config<number>("royalty.hl_bill_grace_days"), config<string>("royalty.hl_escrow_address")]);
  if (Number(amountUsdc) < Number(min)) return;
  await c.query(
    `insert into hl_bills (payer_user, account_id, accrual_id, network, amount_usdc, destination, due_at)
     select payer_user, account_id, id, network, $2, $3, now() + ($4 || ' days')::interval from royalty_accruals where id = $1`,
    [accrualId, amountUsdc, dest.toLowerCase(), String(days)]);
}

/** Hyperliquid wants a plain decimal string: no exponent, no trailing zeros. */
export function usdcString(amount: string | number): string {
  const s = Number(amount).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return s === "" ? "0" : s;
}

interface Bill { id: string; payer_user: string; network: Network; amount_usdc: string; destination: string; status: string; pay_time: string | null; due_at: Date }

/** The usdSend for the user's wallet to sign (EIP-712). The same `time` must come back with the signature. */
export async function billPayStart(userId: string, billId: number) {
  const b = await one<Bill>("select * from hl_bills where id = $1 and payer_user = $2", [billId, userId]);
  if (!b) throw new Error("no such bill");
  if (b.status === "paid") throw new Error("this bill is already paid");
  if (b.status === "void") throw new Error("this bill was cancelled");
  const time = Date.now();
  await q("update hl_bills set pay_time = $2 where id = $1", [billId, time]);
  const spec = usdSendSpec(b.destination, usdcString(b.amount_usdc), time);
  return {
    billId, network: b.network, amountUsdc: usdcString(b.amount_usdc), destination: b.destination, nonce: time,
    summary: [`Pay ${usdcString(b.amount_usdc)} USDC of royalties to idea authors`, `Sent from your Hyperliquid account to tome's escrow ${b.destination}`, "This is a transfer you sign yourself; tome's trading key cannot move funds"],
    ...userSignedTypedData(spec.action, spec.types, spec.primaryType, b.network === "mainnet"),
  };
}

const Signed = z.object({ action: z.record(z.unknown()), nonce: z.number().int(), signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/) });

function splitSig(hex: string) {
  const h = hex.slice(2);
  let v = parseInt(h.slice(128, 130), 16);
  if (v < 27) v += 27;
  return { r: "0x" + h.slice(0, 64), s: "0x" + h.slice(64, 128), v };
}

/** Relay the signed usdSend, but only exactly the transfer this bill issued. `exchangeUrl` is for tests. */
export async function billPayFinish(userId: string, billId: number, raw: unknown, exchangeUrl?: string) {
  const s = Signed.parse(raw);
  const b = await one<Bill>("select * from hl_bills where id = $1 and payer_user = $2", [billId, userId]);
  if (!b) throw new Error("no such bill");
  if (b.status === "paid") throw new Error("this bill is already paid");
  if (!b.pay_time) throw new Error("start the payment first");
  const a = s.action as Record<string, unknown>;
  if (a.type !== "usdSend") throw new Error("unexpected action");
  if (String(a.destination).toLowerCase() !== b.destination) throw new Error("destination does not match this bill");
  if (String(a.amount) !== usdcString(b.amount_usdc)) throw new Error("amount does not match this bill");
  if (Number(a.time) !== Number(b.pay_time) || s.nonce !== Number(b.pay_time)) throw new Error("this signature is for an older payment request; start again");
  const res = await ExchangeClient.relayUserSigned(exchangeUrl ?? baseUrlFor(b.network), a as any, s.nonce, splitSig(s.signature) as any);
  if ((res as any).status !== "ok") {
    await q("update hl_bills set response = $2 where id = $1", [billId, JSON.stringify(res)]);
    return { ok: false, response: res };
  }
  await q("update hl_bills set status = 'paid', paid_at = now(), response = $2 where id = $1", [billId, JSON.stringify(res)]);
  return { ok: true };
}

/** Bills past their due date become overdue. Returns how many changed. */
export async function markOverdue(): Promise<number> {
  return (await q("update hl_bills set status = 'overdue' where status = 'owed' and due_at < now() returning id")).length;
}

/** False while the user has an overdue royalty bill: their agents may not read the idea pool until it is paid. */
export async function ideaPoolAllowed(userId: string): Promise<boolean> {
  return !(await one("select 1 from hl_bills where payer_user = $1 and (status = 'overdue' or (status = 'owed' and due_at < now())) limit 1", [userId]));
}
