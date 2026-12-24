// Hyperliquid prediction markets (HIP-4 "outcome markets"), read side. Public info API only, no key.
//
// Protocol (Hyperliquid docs: hip-4-outcome-markets, asset-ids "Outcomes", exchange-endpoint; read 2026-11-29):
// - An outcome has two sides. encoding = 10 * outcome + side, side 0 = the first sideSpecs entry (Yes), 1 = No.
//   The book and info coin is "#<enc>", the balance coin "+<enc>", the order asset id 100_000_000 + enc.
// - Fully collateralized in USDC (spot): no leverage, no liquidation. Holdings are spot balances
//   (spotClearinghouseState.balances {coin: "+<enc>", total, entryNtl}). Yes and No books are merged:
//   buying Yes at p is selling No at 1 - p.
// - Settlement converts each Yes share to settleFraction USDC and each No share to 1 - settleFraction, on its own.
//   `settledOutcome {outcome}` answers {settleFraction, details, ...} or null.
// - Prices: at most 5 significant figures, strictly between 0 and 1. Share size decimals are NOT confirmed
//   (observed sizes are whole shares; one SDK hardcodes 5): callers pass them from config.
// - Descriptions are "key:value|key:value" (recurring markets: class, underlying, expiry, targetPrice, period;
//   deployer templates: many keys). Unknown keys are kept as they are; free text is kept as text.
import type { InfoClient } from "./client";

export const OUTCOME_ASSET_BASE = 100_000_000;
export type OutcomeSide = "yes" | "no";

export const sideIndex = (s: OutcomeSide): 0 | 1 => (s === "yes" ? 0 : 1);
export const sideOf = (i: number): OutcomeSide => (i === 0 ? "yes" : "no");
export const outcomeEnc = (outcome: number, side: OutcomeSide | 0 | 1) => 10 * outcome + (typeof side === "number" ? side : sideIndex(side));
/** The book and price coin of a side: "#<enc>". */
export const outcomeCoin = (outcome: number, side: OutcomeSide | 0 | 1) => `#${outcomeEnc(outcome, side)}`;
/** The spot balance coin of a side: "+<enc>". */
export const outcomeBalanceCoin = (outcome: number, side: OutcomeSide | 0 | 1) => `+${outcomeEnc(outcome, side)}`;
/** The order asset id of a side: 100_000_000 + enc. */
export const outcomeAssetId = (outcome: number, side: OutcomeSide | 0 | 1) => OUTCOME_ASSET_BASE + outcomeEnc(outcome, side);
/** tome's market form for a side: "outcome:<id>:<yes|no>". */
export const outcomeMarketId = (outcome: number, side: OutcomeSide) => `outcome:${outcome}:${side}`;

/** An encoding (or "#<enc>" / "+<enc>" coin, or an asset id) back to outcome and side. */
export function decodeOutcome(v: number | string): { outcome: number; side: OutcomeSide } | null {
  let n = typeof v === "number" ? v : /^[#+]\d+$/.test(v) ? Number(v.slice(1)) : NaN;
  if (!Number.isInteger(n) || n < 0) return null;
  if (n >= OUTCOME_ASSET_BASE) n -= OUTCOME_ASSET_BASE;
  const side = n % 10;
  if (side > 1) return null;
  return { outcome: Math.floor(n / 10), side: sideOf(side) };
}

/** "outcome:<id>:<yes|no>" to its parts, or null when it is not that form. */
export function parseOutcomeMarket(market: string): { outcome: number; side: OutcomeSide } | null {
  const m = /^outcome:(\d{1,9}):(yes|no)$/i.exec(market.trim());
  return m ? { outcome: Number(m[1]), side: m[2]!.toLowerCase() as OutcomeSide } : null;
}

/**
 * A description to its fields. "key:value|key:value" segments become fields (the value keeps any further
 * colons); a segment that does not start with a short key (free text, a sentence with a time in it) is text.
 */
export function parseDescription(desc: string | null | undefined): { fields: Record<string, string>; text: string | null } {
  const fields: Record<string, string> = {};
  const text: string[] = [];
  for (const seg of String(desc ?? "").split("|")) {
    const s = seg.trim();
    if (!s) continue;
    const m = /^([A-Za-z][A-Za-z0-9_]{0,39}):(.*)$/s.exec(s);
    if (m) fields[m[1]!] = m[2]!.trim();
    else text.push(s);
  }
  return { fields, text: text.length ? text.join(" ") : null };
}

/** "20261130-0300" (UTC, as Hyperliquid writes it) to a Date, or null. */
export function parseOutcomeTime(s: string | null | undefined): Date | null {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(String(s ?? "").trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The fields that say when a market ends, most specific first. Sports keep trading until their resolution deadline. */
const EXPIRY_KEYS = ["expiry", "time", "dateTime", "resolutionDeadline", "decisionDeadline", "listingDeadline", "scheduledDecision", "scheduledStart"];

export type OutcomeKind = "recurring" | "price" | "sports" | "question" | "other";

export interface OutcomeSideInfo {
  side: OutcomeSide; name: string; coin: string; balanceCoin: string; assetId: number; market: string;
}
export interface OutcomeMarket {
  id: number;
  /** the raw name ("Recurring", "template:binaryPrice2", a plain label) */
  name: string;
  /** a readable question */
  question: string;
  kind: OutcomeKind;
  /** the template id for deployer markets ("binaryPrice2"), null otherwise */
  template: string | null;
  sides: [OutcomeSideInfo, OutcomeSideInfo];
  fields: Record<string, string>;
  text: string | null;
  /** when the market ends (ISO), null when its description does not say */
  expiry: string | null;
  startsAt: string | null;
  questionId: number | null;
  questionName: string | null;
  /** settled as part of a multi-outcome question */
  settled: boolean;
  /** the deployer's venue tag, when there is one */
  venue: string | null;
}

const stripTemplate = (s: string) => s.replace(/^template:/, "");
/** "template:{shortNameA}" with the description's fields filled in. */
const fill = (s: string, f: Record<string, string>) => stripTemplate(s).replace(/\{(\w+)\}/g, (_, k) => f[k] ?? k);
const fmtTime = (iso: string | null) => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : null);

/** A readable question for an outcome, from its name, template and fields. */
export function outcomeQuestion(name: string, f: Record<string, string>, text: string | null, q: { name: string; fields?: Record<string, string>; text: string | null } | null, expiry: string | null): { question: string; kind: OutcomeKind } {
  const at = fmtTime(expiry);
  const tpl = name.startsWith("template:") ? stripTemplate(name).replace(/\d+$/, "") : null;
  const label = f.participant ?? f.person ?? f.candidate ?? (tpl ? templateLabel(tpl) : name);
  if (q) {
    const which = /fallback/i.test(name) ? "none of the listed (fallback)" : label ?? stripTemplate(name);
    return { question: `${questionTitle(q)}: ${which}?`, kind: "question" };
  }
  if (name === "Recurring" || f.class === "priceBinary") {
    const u = f.underlying ?? "the asset";
    return { question: `Will ${u} be above ${f.targetPrice ?? "the target"} at ${at ?? "expiry"}?${f.period ? ` (${f.period} market)` : ""}`, kind: "recurring" };
  }
  const asset = f.shortName ?? f.perp ?? f.underlying;
  if (tpl && /^(binaryPrice|binaryPriceExternal)$/.test(tpl)) return { question: `Will ${asset ?? "the price"} be above ${f.threshold ?? "the threshold"} at ${at ?? "expiry"}?`, kind: "price" };
  if (tpl && /^priceTouch$/.test(tpl)) return { question: `Will ${asset ?? "the price"} touch ${f.target ?? "the target"} before ${at ?? "expiry"}?`, kind: "price" };
  if (tpl && /^(scalarPrice|scalePrice)$/.test(tpl)) return { question: `${asset ?? "Price"} at ${at ?? "expiry"} on a scale from ${f.low ?? "?"} to ${f.high ?? "?"}`, kind: "price" };
  if (tpl && /^sportsContestWinner$/.test(tpl)) return { question: `${f.participantA ?? "A"} vs ${f.participantB ?? "B"}${f.competition ? ` (${f.competition})` : ""}: who wins?`, kind: "sports" };
  if (tpl && /^sportsSpread$/.test(tpl)) return { question: `${f.shortNameA ?? f.participantA ?? "A"} ${f.spread ?? ""} vs ${f.participantB ?? "B"}: covers the spread?`.replace(/\s+/g, " "), kind: "sports" };
  if (tpl && /^sportsTotal$/.test(tpl)) return { question: `${f.participantA ?? "A"} vs ${f.participantB ?? "B"}: total ${f.measure ?? ""} over ${f.line ?? "?"}?`.replace(/\s+/g, " "), kind: "sports" };
  if (tpl && /^sportsScalarMarket$/.test(tpl)) return { question: `${f.event ?? f.measure ?? "Result"}: over or under ${f.low ?? "?"}${f.high && f.high !== f.low ? ` to ${f.high}` : ""}?`, kind: "sports" };
  if (tpl && /^companyIpoFirstDayMarketCap$/.test(tpl)) return { question: `Will ${f.company ?? "the company"} close its first trading day above $${f.marketCapThresholdB ?? "?"}B market cap?`, kind: "other" };
  if (tpl && /^aiModelHeadToHead$/.test(tpl)) return { question: `${f.modelA ?? "A"} vs ${f.modelB ?? "B"}: which model wins?`, kind: "other" };
  if (f.question) return { question: f.question, kind: "other" };
  if (tpl && tpl.startsWith("sports")) return { question: `${label ?? stripTemplate(name)}${f.competition ? ` (${f.competition})` : ""}`, kind: "sports" };
  const extra = Object.entries(f).filter(([k]) => !EXPIRY_KEYS.includes(k)).map(([k, v]) => `${k} ${v}`).join(", ");
  // a plain name is the question; free text (resolution rules) stays in `text`
  return { question: [label ?? stripTemplate(name), extra || (label ? null : text)].filter(Boolean).join(": "), kind: "other" };
}

/** What a template outcome inside a question stands for, when it has no participant: "Draw", "No change", "Other". */
function templateLabel(tpl: string): string | null {
  const m = /(Draw|NoChange|Increase|Decrease|Other)$/.exec(tpl);
  if (!m) return null;
  return m[1] === "NoChange" ? "No change" : m[1]!;
}

/** A question's title: its own name, or for a template question one built from its fields. */
function questionTitle(q: { name: string; fields?: Record<string, string>; text: string | null }): string {
  if (!q.name.startsWith("template:")) return q.name;
  const f = q.fields ?? {};
  if (f.participantA && f.participantB) return `${f.participantA} vs ${f.participantB}${f.competition ? ` (${f.competition})` : ""}`;
  if (/TournamentWinner$/.test(q.name) && f.competition) return `${f.competition} winner${f.season ? ` ${f.season}` : ""}`;
  if (f.policyMeasure || f.institution) return `${f.institution ?? "Decision"} on ${f.policyMeasure ?? "the rate"}${f.decisionLabel ? ` (${f.decisionLabel})` : ""}`;
  return q.text ?? stripTemplate(q.name);
}

/** outcomeMeta (outcomes, questions, deployers, feeScale) to readable markets. Tolerant of fields it does not know. */
export function parseOutcomeMeta(meta: any): OutcomeMarket[] {
  const questions = new Map<number, { id: number; name: string; fields: Record<string, string>; text: string | null; settled: boolean }>();
  for (const q of meta?.questions ?? []) {
    const d = parseDescription(q?.description);
    const entry = (settled: boolean) => ({ id: Number(q.question), name: String(q.name ?? ""), fields: d.fields, text: d.text, settled });
    for (const id of q?.namedOutcomes ?? []) questions.set(Number(id), entry(false));
    for (const id of q?.settledNamedOutcomes ?? []) questions.set(Number(id), entry(true));
    if (q?.fallbackOutcome !== undefined && q?.fallbackOutcome !== null) questions.set(Number(q.fallbackOutcome), entry(false));
  }
  const out: OutcomeMarket[] = [];
  for (const o of meta?.outcomes ?? []) {
    const id = Number(o?.outcome);
    if (!Number.isInteger(id) || id < 0) continue;
    const name = String(o?.name ?? "");
    const d = parseDescription(o?.description);
    const q = questions.get(id) ?? null;
    // a question's own fields (its deadline) fill in what the outcome leaves out
    const fields = { ...(q?.fields ?? {}), ...d.fields };
    const key = EXPIRY_KEYS.find((k) => parseOutcomeTime(fields[k]));
    const expiry = key ? parseOutcomeTime(fields[key])!.toISOString() : null;
    const startsAt = parseOutcomeTime(fields.scheduledStart)?.toISOString() ?? null;
    const { question, kind } = outcomeQuestion(name, d.fields, d.text, q ? { name: q.name, fields: q.fields, text: q.text } : null, expiry);
    const specs: any[] = Array.isArray(o?.sideSpecs) ? o.sideSpecs : [];
    const side = (i: 0 | 1): OutcomeSideInfo => ({
      side: sideOf(i), name: specs[i]?.name ? fill(String(specs[i].name), fields) : i === 0 ? "Yes" : "No",
      coin: outcomeCoin(id, i), balanceCoin: outcomeBalanceCoin(id, i), assetId: outcomeAssetId(id, i), market: outcomeMarketId(id, sideOf(i)),
    });
    out.push({
      id, name, question, kind, template: name.startsWith("template:") ? stripTemplate(name) : null, sides: [side(0), side(1)],
      fields, text: d.text, expiry, startsAt, questionId: q?.id ?? null, questionName: q?.name ?? null, settled: Boolean(q?.settled),
      venue: typeof o?.venue === "string" ? o.venue : null,
    });
  }
  return out;
}

/** Still tradeable by what the list says: not settled as part of a question, and not past its end. Unknown end = kept. */
export function isOpenMarket(m: OutcomeMarket, now = Date.now()): boolean {
  if (m.settled) return false;
  return m.expiry === null || Date.parse(m.expiry) > now;
}

/** Markets whose question, side names or fields contain every word of the query (case does not matter). */
export function searchOutcomeMarkets(markets: OutcomeMarket[], query: string, o: { now?: number; includeClosed?: boolean } = {}): OutcomeMarket[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const now = o.now ?? Date.now();
  return markets.filter((m) => {
    if (!o.includeClosed && !isOpenMarket(m, now)) return false;
    if (!words.length) return true;
    const hay = [m.question, m.name, m.questionName ?? "", m.sides[0].name, m.sides[1].name, String(m.id), ...Object.values(m.fields)].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export interface OutcomeSidePrice { mid: number | null; mark: number | null; prevDayPx: number | null; dayNtlVlm: number | null }
export type OutcomePrices = Map<string, OutcomeSidePrice>;

const numOrNull = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Prices by "#<enc>" coin, from allMids and (optionally) spotMetaAndAssetCtxs[1]. */
export function outcomePricesFrom(mids: Record<string, string> | null | undefined, ctxs?: any[] | null): OutcomePrices {
  const out: OutcomePrices = new Map();
  const get = (coin: string) => out.get(coin) ?? (out.set(coin, { mid: null, mark: null, prevDayPx: null, dayNtlVlm: null }), out.get(coin)!);
  for (const [k, v] of Object.entries(mids ?? {})) if (k.startsWith("#")) get(k).mid = numOrNull(v);
  for (const c of ctxs ?? []) {
    const coin = String(c?.coin ?? "");
    if (!coin.startsWith("#")) continue;
    const p = get(coin);
    p.mark = numOrNull(c.markPx);
    p.mid ??= numOrNull(c.midPx);
    p.prevDayPx = numOrNull(c.prevDayPx);
    p.dayNtlVlm = numOrNull(c.dayNtlVlm);
  }
  return out;
}

export interface BookLevel { px: number; sz: number; n: number }
export interface OutcomeBook { coin: string; bids: BookLevel[]; asks: BookLevel[]; time: number | null }

const levels = (l: any[] | undefined): BookLevel[] => (l ?? []).map((x) => ({ px: Number(x.px), sz: Number(x.sz), n: Number(x.n ?? 0) })).filter((x) => Number.isFinite(x.px) && Number.isFinite(x.sz));

export interface OutcomeHolding { outcome: number; side: OutcomeSide; market: string; coin: string; shares: number; entryNtl: number | null }

/** Settlement: Yes pays settleFraction, No pays 1 - settleFraction. */
export const settlePriceFor = (side: OutcomeSide, settleFraction: number) => (side === "yes" ? settleFraction : 1 - settleFraction);

export async function loadOutcomeMarkets(info: InfoClient): Promise<OutcomeMarket[]> {
  return parseOutcomeMeta(await info.post({ type: "outcomeMeta" }));
}
/** Mids from allMids, with marks and day volume from spotMetaAndAssetCtxs when `withContexts`. */
export async function loadOutcomePrices(info: InfoClient, withContexts = true): Promise<OutcomePrices> {
  const [mids, ctx] = await Promise.all([info.allMids(), withContexts ? info.post({ type: "spotMetaAndAssetCtxs" }).catch(() => null) : Promise.resolve(null)]);
  return outcomePricesFrom(mids, Array.isArray(ctx) ? ctx[1] : null);
}
/** The mid of one side now (allMids "#<enc>"), or null. */
export async function outcomeSideMid(info: InfoClient, outcome: number, side: OutcomeSide): Promise<number | null> {
  return numOrNull((await info.allMids())?.[outcomeCoin(outcome, side)]);
}
export async function loadOutcomeBook(info: InfoClient, outcome: number, side: OutcomeSide): Promise<OutcomeBook> {
  const coin = outcomeCoin(outcome, side);
  const b = await info.post({ type: "l2Book", coin });
  return { coin, bids: levels(b?.levels?.[0]), asks: levels(b?.levels?.[1]), time: numOrNull(b?.time) };
}
/** A user's outcome shares (spot balances "+<enc>"). */
export async function loadOutcomeHoldings(info: InfoClient, user: string): Promise<OutcomeHolding[]> {
  const s = await info.spotClearinghouseState(user);
  const out: OutcomeHolding[] = [];
  for (const b of s?.balances ?? []) {
    const coin = String(b?.coin ?? "");
    if (!coin.startsWith("+")) continue;
    const d = decodeOutcome(coin);
    const shares = Number(b.total);
    if (!d || !(shares > 0)) continue;
    out.push({ outcome: d.outcome, side: d.side, market: outcomeMarketId(d.outcome, d.side), coin, shares, entryNtl: numOrNull(b.entryNtl) });
  }
  return out;
}
/** The settlement of an outcome, or null while it is open. */
export async function loadSettledOutcome(info: InfoClient, outcome: number): Promise<{ settleFraction: number; details: unknown } | null> {
  const r = await info.post({ type: "settledOutcome", outcome });
  if (!r || r.settleFraction === undefined || r.settleFraction === null) return null;
  const f = Number(r.settleFraction);
  return Number.isFinite(f) && f >= 0 && f <= 1 ? { settleFraction: f, details: r.details ?? null } : null;
}

// ------------------------------------------------------------------------------- order math

/** Outcome prices: at most 5 significant figures, strictly inside (0, 1). */
export const OUTCOME_MIN_PX = 0.00001;
export const OUTCOME_MAX_PX = 0.99999;
export function roundOutcomePrice(px: number): number {
  if (!Number.isFinite(px)) throw new Error("no price");
  const r = Number(px.toPrecision(5));
  return Math.min(OUTCOME_MAX_PX, Math.max(OUTCOME_MIN_PX, r));
}
/** An IOC limit `slipBps` past the mid (buy above, sell below), rounded and kept inside (0, 1). */
export function outcomeIocPrice(mid: number, isBuy: boolean, slipBps: number): number {
  return roundOutcomePrice(mid * (isBuy ? 1 + slipBps / 10_000 : 1 - slipBps / 10_000));
}
/** Shares `usd` buys at `px`, rounded DOWN to `szDecimals` (so the cost never exceeds `usd`). */
export function outcomeShares(usd: number, px: number, szDecimals = 0): number {
  if (!(px > 0)) return 0;
  const f = 10 ** szDecimals;
  // a tiny epsilon so 10 / 0.5 is 20 and not 19.999999
  return Math.floor((usd / px) * f + 1e-9) / f;
}
/** Round a share count DOWN to `szDecimals`. */
export const floorShares = (n: number, szDecimals = 0) => Math.floor(n * 10 ** szDecimals + 1e-9) / 10 ** szDecimals;
