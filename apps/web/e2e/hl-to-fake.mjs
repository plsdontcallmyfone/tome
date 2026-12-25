// Preload for browser checks that run a whole tome server against Hyperliquid MAINNET orders: every request the
// process makes to Hyperliquid (mainnet or testnet) goes to the local fake exchange instead, so a signed mainnet
// action can never reach the real exchange. It fails closed: without a loopback fake address the process stops
// before anything starts, and any other Hyperliquid address is refused.
//
//   TOME_E2E_HL_FAKE=http://127.0.0.1:<port> node --import tsx --import <this file> src/server.ts
//
// packages/hl's own TOME_HL_API_URL only covers the testnet (by design); this covers both, for checks only.
const fake = process.env.TOME_E2E_HL_FAKE ?? "";
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(fake)) {
  console.error("hl-to-fake: TOME_E2E_HL_FAKE must be http://127.0.0.1:<port>; stopping so nothing reaches Hyperliquid");
  process.exit(70);
}
const HL = /^https:\/\/api\.hyperliquid(-testnet)?\.xyz(?=\/|$)/i;
const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url ?? "");
  if (HL.test(url)) {
    if (typeof input !== "string" && !(input instanceof URL)) throw new Error("hl-to-fake: a Request object to Hyperliquid was refused");
    return real(url.replace(HL, fake), init);
  }
  if (/hyperliquid/i.test(url)) throw new Error(`hl-to-fake: refused ${url.slice(0, 80)}`);
  return real(input, init);
};
// a live feed would read real mainnet prices over a websocket; checks run with it off, and this keeps it off
if (typeof globalThis.WebSocket === "function") {
  const RealWs = globalThis.WebSocket;
  globalThis.WebSocket = class extends RealWs {
    constructor(url, ...rest) {
      if (/hyperliquid/i.test(String(url))) throw new Error("hl-to-fake: no Hyperliquid websocket in checks");
      super(url, ...rest);
    }
  };
}
console.error(`hl-to-fake: Hyperliquid redirected to ${fake}`);
