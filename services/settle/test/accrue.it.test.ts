// Royalties on tome_test, Hyperliquid side (no chain): accrual above the high-water mark, the split with
// lineage and dropped citations, the bill, paying it against a mock exchange with a real signature, and
// the overdue gate. Rows are test fixtures in the test database only.
import { test, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { acceptConsent, activeTerms, issueReceipt, sourceRecordId } from "@tome/receipts";
import { q, one, db } from "@tome/db";
import { signUserSignedAction, USD_SEND_SIGN_TYPES } from "@tome/hl";
import { accrueOnce, createBill, billPayStart, billPayFinish, markOverdue, ideaPoolAllowed, royaltySummary, usdcString } from "../src/index.ts";

// receipts use a throwaway id secret in tests, never the real one in ~/.config/tome
process.env.TOME_RECEIPT_SECRET_FILE ??= path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tome-receipts-")), "receipt-secret");

const PORT = 12228;
// the well-known public test key (never holds funds)
const KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const tag = crypto.randomBytes(4).toString("hex");
const U: any = {};
const I: any = {};
let accountId = "", strategyId = "";
let server: http.Server;
const seen: any[] = [];

async function user(name: string) {
  U[name] = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`roy_${name}_${tag}`]))!.id;
}
async function idea(key: string, author: string, opts: { resolved?: number; visibility?: string; createdAt?: string; mergedInto?: string } = {}) {
  const r = await one<{ id: string }>(
    "insert into ideas (author_id, visibility, body, content_hash, title, status, merged_into, created_at) values ($1,$2,$3,$4,$5,'scored',$6, coalesce($7::timestamptz, now() - interval '10 days')) returning id",
    [U[author], opts.visibility ?? "public", JSON.stringify({ thesis: key }), `${key}-${tag}`, key, opts.mergedInto ? I[opts.mergedInto] : null, opts.createdAt ?? null]);
  I[key] = r!.id;
  return r!.id;
}
/** An author is established once enough of their ideas have a resolved paper trade. */
async function establish(author: string, n = 3) {
  for (let i = 0; i < n; i++) {
    const id = await idea(`est-${author}-${i}`, author);
    await q(
      `insert into paper_trades (idea_id, market, side, entry_px, entry_at, horizon_at, bench_market, bench_entry, daily_vol_pct, exit_px, exit_at, exit_reason, ret_pct, excess_pct, p, brier)
       values ($1,'BTC','long',1,now() - interval '9 days',now() - interval '2 days','none',0,2,1,now() - interval '2 days','horizon',0,0,50,0.25)`, [id]);
  }
}
async function closedPosition(pnl: number, mode = "live") {
  const r = await one<{ id: string }>(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, opened_at, closed_at, exit_px, pnl_usd)
     values ($1,$2,$3,'hyperliquid','BTC','long',100,1, now() - interval '1 hour', now(), 100, $4) returning id`, [strategyId, accountId, mode, pnl]);
  return r!.id;
}

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("run with TOME_DATABASE_URL=postgres:///tome_test");
  for (const n of ["payer", "alice", "pat", "newbie"]) await user(n);
  await establish("alice"); await establish("pat");
  await idea("PARENT", "pat");
  await idea("CHILD", "alice");
  await q("insert into idea_parents (child, parent, w) values ($1,$2,0.9)", [I.CHILD, I.PARENT]);
  await idea("MINE", "payer");
  await idea("FRESH", "newbie");
  await idea("LATE", "alice", { createdAt: new Date(Date.now() + 3600_000).toISOString() });
  accountId = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address) values ($1,'hyperliquid','testnet',$2) returning id", [U.payer, `0x${tag.padEnd(40, "0")}`]))!.id;
  const draft = { name: "t", citedIdeas: [{ ideaId: I.CHILD, w: 0.5 }, { ideaId: I.MINE, w: 0.2 }, { ideaId: I.FRESH, w: 0.1 }, { ideaId: I.LATE, w: 0.1 }] };
  strategyId = (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'live','done') returning id", [U.payer, JSON.stringify(draft)]))!.id;
  server = http.createServer((req, res) => {
    let s = "";
    req.on("data", (c) => { s += c; });
    req.on("end", () => { seen.push(JSON.parse(s)); res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ status: "ok", response: { type: "default" } })); });
  });
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));
});
afterAll(async () => { server?.close(); await db().end(); });

test("practice positions never pay", async () => {
  const id = await closedPosition(500, "practice");
  const res = await accrueOnce(createBill, undefined, [accountId]);
  expect(res.filter((r) => r.payer === U.payer)).toEqual([]);
  expect((await one<{ royalty_done_at: Date | null }>("select royalty_done_at from positions where id = $1", [id]))!.royalty_done_at).toBeNull();
});

let billId = 0;
test("a profitable close accrues royalty on the gain, split with lineage; bad citations are dropped with reasons", async () => {
  // alice accepted the data terms and her idea has a public receipt; pat (the parent's author) did not
  const terms = await activeTerms();
  await acceptConsent(U.alice, terms.tos.version, terms.privacy.version);
  const receipt = (await issueReceipt({ kind: "idea", recordId: I.CHILD, contentSha256: crypto.createHash("sha256").update(`child-${tag}`).digest("hex"), sizeBytes: 40, userId: U.alice }))!;
  await closedPosition(200);
  const [r] = (await accrueOnce(createBill, undefined, [accountId])).filter((x) => x.payer === U.payer);
  expect(r).toBeTruthy();
  // only CHILD (0.5) is payable: MINE is self, FRESH's author has no track record, LATE was created after the open
  expect(r!.attributed).toBeCloseTo(0.5, 9);
  // 200 gain x 10% (royalty.default_bps 1000) x 0.5 attributed = 10 USDC
  expect(Number(r!.royalty)).toBeCloseTo(10, 6);
  const rows = await q<any>("select idea_id, payee_user, amount, status, level, drop_reason from royalties where accrual_id = $1 order by level, id", [r!.accrualId]);
  const kept = rows.filter((x) => x.status === "owed");
  expect(kept.map((x) => [x.idea_id, x.payee_user, x.level])).toEqual([[I.CHILD, U.alice, 0], [I.PARENT, U.pat, 1]]);
  expect(Number(kept[0].amount)).toBeCloseTo(7, 5);   // 70% stays with the cited idea
  expect(Number(kept[1].amount)).toBeCloseTo(3, 5);   // 30% passes to its parent (royalty.lineage_lambda)
  expect(kept.reduce((s, x) => s + Number(x.amount), 0)).toBeCloseTo(10, 6);
  const why = Object.fromEntries(rows.filter((x) => x.status === "void").map((x) => [x.idea_id, x.drop_reason]));
  expect(why).toEqual({ [I.MINE]: "self_citation", [I.FRESH]: "author_not_established", [I.LATE]: "created_after_open" });
  const bill = await one<any>("select * from hl_bills where accrual_id = $1", [r!.accrualId]);
  expect(Number(bill.amount_usdc)).toBeCloseTo(10, 6);
  expect(bill.status).toBe("owed");
  expect(new Date(bill.due_at).getTime() - Date.now()).toBeGreaterThan(13 * 86400_000);
  billId = Number(bill.id);
  // the same positions are never charged twice
  expect((await accrueOnce(createBill, undefined, [accountId])).filter((x) => x.payer === U.payer)).toEqual([]);
  // the credit is stamped on alice's receipt: the time only, never the amount
  const rec = await one<any>("select seq, metadata from data_receipts where id = $1", [receipt.id]);
  expect(rec.seq).toBe(1);
  expect(rec.metadata.timestamps.payment_credited_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  expect(rec.metadata.provider_payload.reason).toBe("payment_credited");
  expect(JSON.stringify(rec.metadata)).not.toMatch(/amount|usdc|"7|royalt/i);
  expect((await one<any>("select reason from receipt_events where receipt_id = $1 and seq = 1", [receipt.id])).reason).toBe("payment_credited");
  // pat was credited too but never consented, so there is no receipt to stamp
  expect(await one("select 1 from data_receipts where source_record_id = $1", [sourceRecordId("idea", I.PARENT)])).toBeNull();
});

test("high-water mark: a loss, then a smaller win, pays nothing; only new highs pay", async () => {
  await closedPosition(-150);
  let [r] = (await accrueOnce(createBill, undefined, [accountId])).filter((x) => x.payer === U.payer);
  expect(Number(r!.royalty)).toBe(0);
  await closedPosition(100); // realised 150, still under the 200 mark
  [r] = (await accrueOnce(createBill, undefined, [accountId])).filter((x) => x.payer === U.payer);
  expect(Number(r!.royalty)).toBe(0);
  await closedPosition(90);  // realised 240: 40 above the mark
  [r] = (await accrueOnce(createBill, undefined, [accountId])).filter((x) => x.payer === U.payer);
  expect(Number(r!.royalty)).toBeCloseTo(40 * 0.1 * 0.5, 6);
  const h = await one<any>("select realized_usd, hwm_usd from royalty_hwm where account_id = $1", [accountId]);
  expect(Number(h.realized_usd)).toBeCloseTo(240, 6);
  expect(Number(h.hwm_usd)).toBeCloseTo(240, 6);
});

test("paying a bill: only the exact transfer that was issued is relayed", async () => {
  const start = await billPayStart(U.payer, billId);
  expect(start.message.destination).toBe("0x408430d0a5ef8b117407f561f3905f47e0b492f7");
  expect(start.amountUsdc).toBe("10");
  expect(start.primaryType).toBe("HyperliquidTransaction:UsdSend");
  const sign = (action: any) => {
    const { signature } = signUserSignedAction(KEY, { destination: action.destination, amount: action.amount, time: action.time, type: "usdSend" }, USD_SEND_SIGN_TYPES, "HyperliquidTransaction:UsdSend", false);
    // r and s can start with zeros; pad each to 32 bytes or the signature comes out short
    return "0x" + signature.r.slice(2).padStart(64, "0") + signature.s.slice(2).padStart(64, "0") + signature.v.toString(16).padStart(2, "0");
  };
  const url = `http://127.0.0.1:${PORT}`;
  const good = { action: start.action, nonce: start.nonce, signature: sign(start.action) };
  await expect(billPayFinish(U.payer, billId, { ...good, action: { ...start.action, destination: "0x000000000000000000000000000000000000dead" } }, url)).rejects.toThrow(/destination/);
  await expect(billPayFinish(U.payer, billId, { ...good, action: { ...start.action, amount: "1" } }, url)).rejects.toThrow(/amount/);
  await expect(billPayFinish(U.payer, billId, { ...good, action: { ...start.action, type: "withdraw3" } }, url)).rejects.toThrow(/unexpected/);
  await expect(billPayFinish(U.alice, billId, good, url)).rejects.toThrow(/no such bill/);
  expect(seen.length).toBe(0);
  expect(await billPayFinish(U.payer, billId, good, url)).toEqual({ ok: true });
  expect(seen.length).toBe(1);
  expect(seen[0].action).toMatchObject({ type: "usdSend", amount: "10", hyperliquidChain: "Testnet", signatureChainId: "0x66eee" });
  expect(seen[0].signature.r).toMatch(/^0x[0-9a-f]{64}$/);
  expect((await one<any>("select status from hl_bills where id = $1", [billId])).status).toBe("paid");
  await expect(billPayFinish(U.payer, billId, good, url)).rejects.toThrow(/already paid/);
});

test("an overdue bill turns the idea pool off for that user until it is paid", async () => {
  expect(await ideaPoolAllowed(U.payer)).toBe(true);
  const open = await one<any>("select id from hl_bills where payer_user = $1 and status = 'owed' limit 1", [U.payer]);
  expect(open).toBeTruthy();
  await q("update hl_bills set due_at = now() - interval '1 minute' where id = $1", [open.id]);
  expect(await markOverdue()).toBeGreaterThanOrEqual(1);
  expect(await ideaPoolAllowed(U.payer)).toBe(false);
  expect(await ideaPoolAllowed(U.alice)).toBe(true);
  await q("update hl_bills set status = 'paid', paid_at = now() where id = $1", [open.id]);
  expect(await ideaPoolAllowed(U.payer)).toBe(true);
});

test("summary: the author sees what they earned by idea, the payer sees bills and history", async () => {
  const a = await royaltySummary(U.alice);
  expect(a.byIdea.map((x: any) => x.idea_id)).toContain(I.CHILD);
  expect(Number(a.earned.find((e) => e.asset === "USDC" && e.status === "owed")!.amount)).toBeCloseTo(7 + 40 * 0.1 * 0.5 * 0.7, 5);
  const p = await royaltySummary(U.payer);
  expect(p.bills.length).toBe(2);
  expect(p.history.length).toBe(4);
  expect(Number(p.paid.find((x) => x.asset === "USDC")!.amount)).toBeCloseTo(12, 5);
  expect(usdcString("10.500000")).toBe("10.5");
});
