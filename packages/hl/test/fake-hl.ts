// A local fake of Hyperliquid's testnet API, for checks that run whole servers (the API, the web app, the
// extension) and must not reach the real exchange. Point a server at it with TOME_HL_API_URL=http://127.0.0.1:<port>
// (packages/hl/src/client.ts baseUrlFor; loopback only, never mainnet).
//
// It answers the info reads tome uses (meta for the main dex and HIP-3 dexes, perpDexs, allMids, activeAssetData,
// frontendOpenOrders, clearinghouseState, spotClearinghouseState, spotMetaAndAssetCtxs (outcome contexts), outcomeMeta,
// l2Book, userFills, settledOutcome,
// extraAgents, maxBuilderFee) and fills every order sent to /exchange at its limit price (perps and outcome sides),
// recording each body so a check can read exactly what the server relayed. It checks nothing about signatures:
// that is the server's job (verifySubmission) and is tested there.
//
//   import { startFakeHl } from "@tome/hl/fake";
//   const fake = await startFakeHl({ port: 12240 });  ...  fake.posts, fake.state  ...  await fake.close();
//
// Standalone: `npx tsx packages/hl/test/fake-hl.ts 12240`.
import { createServer, type Server } from "node:http";
import { recoverL1Signer } from "../src/signing";

export interface FakeOutcome { outcome: number; name: string; description: string; yes: number }
export interface FakeState {
  /** main dex perps: name -> mid */
  mids: Record<string, number>;
  /** main dex universe */
  universe: { name: string; szDecimals: number; maxLeverage: number }[];
  /** HIP-3 dexes by name (index = position in perpDexs, main dex is index 0 / null) */
  dexes: { name: string; universe: { name: string; szDecimals: number; maxLeverage: number }[]; mids: Record<string, number> }[];
  /** outcome markets; side 0 = Yes at `yes`, side 1 = No at 1 - yes */
  outcomes: FakeOutcome[];
  /** leverage reported by activeAssetData */
  leverage: { type: "cross" | "isolated"; value: number };
  /** open orders reported by frontendOpenOrders */
  openOrders: any[];
  /** spot balances by user (lower-case address): coin -> amount (outcome sides as "+<enc>") */
  spot: Record<string, Record<string, { total: number; entryNtl: number }>>;
  /** fills by user, newest last (userFills) */
  fills: Record<string, any[]>;
  /** settled outcomes: outcome id -> settleFraction */
  settled: Record<number, number>;
  /** when set, /exchange answers this instead of filling (to test refusals) */
  reject: string | null;
  /** API wallet (lower-case) -> the account it trades for; an order signed by a listed agent lands on that account */
  agents?: Record<string, string>;
  /** outcome contexts reported by spotMetaAndAssetCtxs: coin "#<enc>" -> day volume in USDC (default 0) */
  outcomeVolume?: Record<string, number>;
}

export interface FakeHl {
  url: string;
  port: number;
  /** every body posted to /exchange, in order */
  posts: any[];
  state: FakeState;
  close(): Promise<void>;
}

export const outcomeEncoding = (outcome: number, side: 0 | 1) => 10 * outcome + side;
export const outcomeAsset = (outcome: number, side: 0 | 1) => 100_000_000 + outcomeEncoding(outcome, side);

export function defaultState(): FakeState {
  return {
    mids: { BTC: 60000, ETH: 3000, SOL: 150, HYPE: 30 },
    universe: [
      { name: "BTC", szDecimals: 5, maxLeverage: 40 },
      { name: "ETH", szDecimals: 4, maxLeverage: 25 },
      { name: "SOL", szDecimals: 2, maxLeverage: 20 },
      { name: "HYPE", szDecimals: 2, maxLeverage: 10 },
    ],
    dexes: [{ name: "xyz", universe: [{ name: "xyz:NVDA", szDecimals: 3, maxLeverage: 10 }, { name: "xyz:TSLA", szDecimals: 3, maxLeverage: 10 }], mids: { "xyz:NVDA": 180, "xyz:TSLA": 400 } }],
    outcomes: [
      { outcome: 9001, name: "Recurring", description: "class:priceBinary|underlying:BTC|expiry:20991231-0600|targetPrice:60000|period:1d", yes: 0.62 },
      { outcome: 9002, name: "template:binary", description: "question:Will the test ceasefire hold through March?|expiry:20991231-0000", yes: 0.35 },
    ],
    leverage: { type: "cross", value: 2 },
    openOrders: [],
    spot: {},
    fills: {},
    settled: {},
    reject: null,
  };
}

/** Which market an order's asset id names, with its price now. */
function assetInfo(st: FakeState, a: number): { coin: string; mid: number; outcome?: { id: number; side: 0 | 1 } } | null {
  if (a >= 100_000_000) {
    const enc = a - 100_000_000, id = Math.floor(enc / 10), side = (enc % 10) as 0 | 1;
    const o = st.outcomes.find((x) => x.outcome === id);
    return o ? { coin: `#${enc}`, mid: side === 0 ? o.yes : 1 - o.yes, outcome: { id, side } } : null;
  }
  if (a >= 100_000) {
    const dexIndex = Math.floor((a - 100_000) / 10_000), i = (a - 100_000) % 10_000;
    const d = st.dexes[dexIndex - 1];
    const u = d?.universe[i];
    return u ? { coin: u.name, mid: d!.mids[u.name] ?? 0 } : null;
  }
  const u = st.universe[a];
  return u ? { coin: u.name, mid: st.mids[u.name] ?? 0 } : null;
}

function allMids(st: FakeState, dex?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (dex) { for (const [k, v] of Object.entries(st.dexes.find((d) => d.name === dex)?.mids ?? {})) out[k] = String(v); return out; }
  for (const [k, v] of Object.entries(st.mids)) out[k] = String(v);
  for (const o of st.outcomes) { out[`#${outcomeEncoding(o.outcome, 0)}`] = String(o.yes); out[`#${outcomeEncoding(o.outcome, 1)}`] = String(+(1 - o.yes).toFixed(6)); }
  return out;
}

function book(px: number) {
  const lv = (p: number, n: number) => ({ px: String(+p.toPrecision(5)), sz: "1000", n });
  return { levels: [[lv(px * 0.995, 3), lv(px * 0.99, 2)], [lv(px * 1.005, 3), lv(px * 1.01, 2)]], time: Date.now() };
}

export async function startFakeHl(o: { port: number; state?: Partial<FakeState> }): Promise<FakeHl> {
  const state: FakeState = { ...defaultState(), ...(o.state ?? {}) };
  const posts: any[] = [];
  let oid = 9000;
  const server: Server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const send = (v: unknown, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
    let b: any = {};
    try { b = raw ? JSON.parse(raw) : {}; } catch { return send({ error: "bad json" }, 400); }
    if (req.url === "/exchange") {
      posts.push(b);
      if (state.reject) return send({ status: "err", response: state.reject });
      const act = b.action ?? {};
      if (act.type !== "order") return send({ status: "ok", response: { type: "default" } });
      // whose account: the vault address when given, else the signer of the action (or the account its API
      // wallet trades for), as on Hyperliquid; "fake-user" when the signature cannot be read
      let user = String(b.vaultAddress ?? "fake-user").toLowerCase();
      if (!b.vaultAddress) {
        try {
          const who = recoverL1Signer(act, null, Number(b.nonce), b.expiresAfter ?? null, false, b.signature);
          user = state.agents?.[who] ?? who;
        } catch { /* unsigned bodies (tests of the fake itself) stay on "fake-user" */ }
      }
      const statuses = (act.orders ?? []).map((w: any, i: number) => {
        // trigger children of a grouped order rest; the entry fills at its limit price
        if (i > 0 && w.t?.trigger) return "waitingForFill";
        const info = assetInfo(state, Number(w.a));
        if (!info) return { error: `unknown asset ${w.a}` };
        const px = Number(w.p), sz = Number(w.s);
        const id = ++oid;
        if (info.outcome) {
          const key = `+${outcomeEncoding(info.outcome.id, info.outcome.side)}`;
          const bal = (state.spot[user] ??= {});
          const cur = bal[key] ?? { total: 0, entryNtl: 0 };
          bal[key] = w.b ? { total: cur.total + sz, entryNtl: cur.entryNtl + sz * px } : { total: Math.max(0, cur.total - sz), entryNtl: Math.max(0, cur.entryNtl - sz * px) };
        }
        (state.fills[user] ??= []).push({ coin: info.coin, px: String(px), sz: String(sz), side: w.b ? "B" : "A", time: Date.now(), oid: id, tid: id, closedPnl: "0", dir: w.b ? "Buy" : "Sell", fee: "0", feeToken: "USDC", crossed: true, hash: "0x" + "0".repeat(64), startPosition: "0" });
        return { filled: { totalSz: String(sz), avgPx: String(px), oid: id } };
      });
      return send({ status: "ok", response: { type: "order", data: { statuses } } });
    }
    if (req.url !== "/info") return send({ error: `no route ${req.url}` }, 404);
    const user = String(b.user ?? "").toLowerCase();
    switch (b.type) {
      case "meta": {
        if (b.dex) return send({ universe: state.dexes.find((d) => d.name === b.dex)?.universe ?? [] });
        return send({ universe: state.universe });
      }
      case "perpDexs": return send([null, ...state.dexes.map((d) => ({ name: d.name, full_name: d.name, deployer: "0x" + "0".repeat(40) }))]);
      case "allMids": return send(allMids(state, b.dex));
      case "metaAndAssetCtxs": {
        // a HIP-3 dex ("xyz") answers its own universe and mids, like meta and allMids do
        const d = b.dex ? state.dexes.find((x) => x.name === b.dex) : null;
        const universe = b.dex ? d?.universe ?? [] : state.universe;
        const mids: Record<string, number> = b.dex ? d?.mids ?? {} : state.mids;
        return send([{ universe }, universe.map((u) => ({ markPx: String(mids[u.name]), midPx: String(mids[u.name]), oraclePx: String(mids[u.name]), funding: "0.00001", openInterest: "1000", dayNtlVlm: "1000000", prevDayPx: String(mids[u.name]) }))]);
      }
      case "activeAssetData": return send({ user: b.user, coin: b.coin, leverage: state.leverage, maxTradeSzs: ["1000000", "1000000"], availableToTrade: ["100000", "100000"] });
      case "frontendOpenOrders": return send(state.openOrders);
      case "clearinghouseState": return send({ marginSummary: { accountValue: "1000", totalNtlPos: "0", totalRawUsd: "1000", totalMarginUsed: "0" }, crossMarginSummary: { accountValue: "1000", totalNtlPos: "0", totalRawUsd: "1000", totalMarginUsed: "0" }, withdrawable: "1000", assetPositions: [], time: Date.now() });
      case "spotClearinghouseState": {
        const bal = state.spot[user] ?? {};
        return send({ balances: [{ coin: "USDC", token: 0, total: "1000", hold: "0", entryNtl: "0" }, ...Object.entries(bal).filter(([, v]) => v.total > 0).map(([coin, v]) => ({ coin, total: String(v.total), hold: "0", entryNtl: String(v.entryNtl) }))] });
      }
      case "spotMetaAndAssetCtxs": {
        const ctxs = state.outcomes.flatMap((x) => ([0, 1] as const).map((side) => {
          const coin = `#${outcomeEncoding(x.outcome, side)}`, px = String(side === 0 ? x.yes : +(1 - x.yes).toFixed(6));
          return { coin, markPx: px, midPx: px, prevDayPx: px, dayNtlVlm: String(state.outcomeVolume?.[coin] ?? 0), dayBaseVlm: "0", circulatingSupply: "0", totalSupply: "0" };
        }));
        return send([{ universe: [], tokens: [] }, ctxs]);
      }
      case "outcomeMeta": return send({ outcomes: state.outcomes.map((x) => ({ outcome: x.outcome, name: x.name, description: x.description, sideSpecs: [{ name: "template:Yes" }, { name: "template:No" }], quoteToken: "USDC" })), questions: [], deployers: [], feeScale: "1" });
      case "l2Book": {
        const coin = String(b.coin ?? "");
        const mids = allMids(state, coin.includes(":") ? coin.split(":")[0] : undefined);
        const px = Number(mids[coin]);
        return send(Number.isFinite(px) ? { coin, ...book(px) } : null);
      }
      case "settledOutcome": return send(b.outcome in state.settled ? { settleFraction: String(state.settled[b.outcome]), details: "fake" } : null);
      case "userFills": case "userFillsByTime": return send(state.fills[user] ?? []);
      case "extraAgents": return send([]);
      case "maxBuilderFee": return send(0);
      default: return send(null);
    }
  });
  await new Promise<void>((r, j) => server.listen(o.port, "127.0.0.1", () => r()).on("error", j));
  return { url: `http://127.0.0.1:${o.port}`, port: o.port, posts, state, close: () => new Promise<void>((r) => server.close(() => r())) };
}

// standalone
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] ?? 12240);
  const f = await startFakeHl({ port });
  console.log(`fake Hyperliquid testnet on ${f.url} (set TOME_HL_API_URL=${f.url})`);
}
