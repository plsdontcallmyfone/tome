// The trade request card and the signer (docs/VAULT.md V2), rendered without a browser. A live request can
// only be approved from a device whose vault can sign it; the card says why not, in plain words, and keeps
// Approve off. Practice requests need no signer.
import { test, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SignerContext, TradeRequest, type TradeSigner } from "../src/cards";

const KEY = "0x12aa00000000000000000000000000000000beab";
const now = Date.now();
const request = (over: Record<string, unknown> = {}, order: Record<string, unknown> = {}) => ({
  id: "r1", source: "chat", kind: "open", status: "pending", plan: "ETH held its range low twice today.", urgent: false, awaitingSignature: false,
  keyAddress: KEY, createdAt: new Date(now - 5000).toISOString(), expiresAt: new Date(now + 100_000).toISOString(), serverNow: new Date(now).toISOString(),
  order: { venue: "hyperliquid", mode: "live", market: "ETH", side: "long", size_usd: 20, leverage: 2, notional_usd: 40, size: 0.016, account_label: "Test key (Hyperliquid 0x12aa...beab)", key_address: KEY, max_slippage_bps: 100, ...order },
  quote: { px: 2500 }, exits: { stop_pct: 10, target_pct: 20, stop_px: 2375, target_px: 2750, on_venue: true }, result: null, latencyMs: null, ...over,
});
const signer = (over: Partial<TradeSigner> = {}): TradeSigner => ({ ready: true, sign: async () => ({}), ...over });
const html = (t: any, s?: TradeSigner | null, viaContext = false) => viaContext
  ? renderToStaticMarkup(createElement(SignerContext.Provider, { value: s ?? null }, createElement(TradeRequest, { id: "r1", initial: t })))
  : renderToStaticMarkup(createElement(TradeRequest, { id: "r1", initial: t, ...(s === undefined ? {} : { signer: s }) }));
const approveDisabled = (h: string) => /<button class="btn primary" disabled="">/.test(h);

test("a live request with no signer on this device says so and cannot be approved here", () => {
  const h = html(request());
  expect(h).toContain("This device does not hold the key for 0x12..ab");
  expect(approveDisabled(h)).toBe(true);
  expect(h).toContain(">Reject<"); // saying no needs no key
});

test("a locked vault shows the host's reason; a vault without this key says which key is missing", () => {
  const locked = html(request(), signer({ ready: false, lockedReason: "Unlock your key vault to approve" }));
  expect(locked).toContain("Unlock your key vault to approve");
  expect(approveDisabled(locked)).toBe(true);
  expect(html(request(), signer({ ready: false }))).toContain("Unlock your key vault to approve");
  const other = html(request(), signer({ holds: () => false }));
  expect(other).toContain("This device does not hold the key for 0x12..ab");
  expect(approveDisabled(other)).toBe(true);
});

test("with a ready signer, from the prop or from SignerContext, a live request can be approved", () => {
  for (const h of [html(request(), signer({ holds: (a) => a === KEY })), html(request(), signer(), true)]) {
    expect(approveDisabled(h)).toBe(false);
    expect(h).toContain(">Approve<");
    expect(h).not.toContain("This device does not hold");
    expect(h).toContain("Approving also places the stop and target above on Hyperliquid, so they fire with this device off.");
  }
  // the context default is "no signer"
  expect(approveDisabled(html(request(), null, true))).toBe(true);
});

test("a practice request behaves as before: no signer needed", () => {
  const h = html(request({ keyAddress: null }, { mode: "practice", key_address: null }));
  expect(approveDisabled(h)).toBe(false);
  expect(h).toContain("Approving also approves the stop and target above. They act without asking again.");
  expect(h).not.toContain("device");
});

test("Solana says before approving that its exits need a device; an approved request nobody signed can be signed here", () => {
  const sol = html(request({}, { venue: "solana", market: "So11111111111111111111111111111111111111112" }), signer());
  expect(sol).toContain("Stops and targets on Solana only fire while a device holding this key is open.");
  const waiting = html(request({ status: "approved", awaitingSignature: true }), signer());
  expect(waiting).toContain("Needs a signature");
  expect(waiting).toContain(">Sign and send<");
  expect(approveDisabled(waiting)).toBe(false);
  expect(approveDisabled(html(request({ status: "approved", awaitingSignature: true })))).toBe(true);
  // a practice request being filled still shows Sending
  expect(html(request({ status: "approved", keyAddress: null }, { mode: "practice" }))).toContain(">Sending<");
  expect(html(request({ urgent: true, kind: "close" }), signer())).toContain("Needs your signature");
});
