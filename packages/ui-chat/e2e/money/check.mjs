// node packages/ui-chat/e2e/money/check.mjs [screenshot dir]   (port 12231; CHROMIUM_PATH and PLAYWRIGHT_FROM optional)
// Headless check of the Deposit and Withdraw sheets with the REAL vault and withdraw.ts in the page.
// Every venue call is intercepted (nothing reaches a real network); the API is a local stub on 12231.
import http from "node:http";
import fs from "node:fs";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import os from "node:os";
const HERE = new URL(".", import.meta.url).pathname;
const W = new URL("../../../../", import.meta.url).pathname.replace(/\/$/, "");
const req = createRequire(W + "/packages/vault/package.json");
const { secp256k1 } = req("@noble/curves/secp256k1");
const { ed25519 } = req("@noble/curves/ed25519");
const { base58 } = req("@scure/base");
const { keccak_256 } = req("@noble/hashes/sha3");
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? os.homedir() + "/cadre-web/package.json")("playwright");
const OUT = process.argv[2] ?? fs.mkdtempSync(os.tmpdir() + "/money-check-");
const BUILD = fs.mkdtempSync(os.tmpdir() + "/money-build-");
execFileSync("bash", [HERE + "build.sh", BUILD], { stdio: "inherit" });
console.log("screenshots in", OUT);

// public test key of the Hyperliquid SDK; Solana seed of 32 ones. Neither holds anything.
const evm = "0x0123456789012345678901234567890123456789012345678901234567890123";
const pub = secp256k1.getPublicKey(Buffer.from(evm.slice(2), "hex"), false);
const evmAddr = "0x" + Buffer.from(keccak_256(pub.subarray(1)).subarray(12)).toString("hex");
const seed = new Uint8Array(32).fill(1);
const solPub = ed25519.getPublicKey(seed);
const sol = base58.encode(new Uint8Array([...seed, ...solPub]));
const solAddr = base58.encode(solPub);
const KEYS = { evm, sol, evmAddr, solAddr };

let total = 412.37;
const tradeMode = () => ({
  mode: "live", reason: null, venues: {}, totalUsd: total, at: new Date().toISOString(),
  balances: [
    { venue: "hyperliquid", network: "mainnet", name: "Hyperliquid", address: evmAddr, usd: 250.5, error: null, lines: [{ label: "Perps account", amount: 250.5, unit: "USD", usd: 250.5 }, { label: "Spot USDC", amount: 0, unit: "USDC", usd: 0 }] },
    { venue: "evm", network: "arbitrum", name: "Arbitrum", address: evmAddr, usd: 120.42, error: null, lines: [{ label: "ETH", amount: 0.004, unit: "ETH", usd: 14 }, { label: "USDC", amount: 106.42, unit: "USDC", usd: 106.42 }] },
    { venue: "solana", network: "mainnet", name: "Solana", address: solAddr, usd: total - 370.92, error: null, lines: [{ label: "SOL", amount: 0.2, unit: "SOL", usd: 30 }, { label: "USDC", amount: 11.45, unit: "USDC", usd: 11.45 }] },
  ],
});
const walletConfig = {
  hyperliquid: { exchangeUrl: "https://api.hyperliquid.xyz/exchange", infoUrl: "https://api.hyperliquid.xyz/info", bridge2: "0x2Df1c51E09aECF9cacB7bc98cB1742757f163dF7", minDepositUsdc: 5, withdrawFeeUsd: 1, signatureChainId: "0xa4b1", explorer: "https://app.hyperliquid.xyz/explorer" },
  evm: {
    arbitrum: { chainId: 42161, rpc: "https://arb1.arbitrum.io/rpc", usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", explorer: "https://arbiscan.io", name: "Arbitrum" },
    base: { chainId: 8453, rpc: "https://mainnet.base.org", usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", explorer: "https://basescan.org", name: "Base" },
    ethereum: { chainId: 1, rpc: "https://ethereum-rpc.publicnode.com", usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", explorer: "https://etherscan.io", name: "Ethereum" },
  },
  solana: { rpc: "https://api.mainnet-beta.solana.com", usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", explorer: "https://solscan.io" },
};
const apiHits = [];
const server = http.createServer((q, r) => {
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, x-tome-user, authorization" };
  if (q.method === "OPTIONS") { r.writeHead(204, cors); return r.end(); }
  let body = ""; q.on("data", (c) => (body += c)); q.on("end", () => {
    if (q.url.startsWith("/api/")) apiHits.push({ url: q.url, body });
    const send = (code, type, data) => { r.writeHead(code, { "content-type": type, ...cors }); r.end(data); };
    if (q.url.startsWith("/api/trade-mode")) return send(200, "application/json", JSON.stringify(tradeMode()));
    if (q.url === "/api/wallet-config") return send(200, "application/json", JSON.stringify(walletConfig));
    if (q.url === "/") return send(200, "text/html", `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>@font-face { font-family: "bdoGrotesk"; src: url("/fonts/bdo-grotesk.woff2") format("woff2"); font-weight: 300 900; }</style></head><body><div id="root"></div><script>window.__KEYS=${JSON.stringify(KEYS)}</script><script type="module" src="/app.js"></script></body></html>`);
    if (q.url === "/app.js") return send(200, "text/javascript", fs.readFileSync(BUILD + "/app.js"));
    if (q.url === "/app.css") return send(200, "text/css", fs.readFileSync(BUILD + "/app.css"));
    if (q.url === "/fonts/bdo-grotesk.woff2") return send(200, "font/woff2", fs.readFileSync(W + "/apps/web/public/fonts/bdo-grotesk.woff2"));
    send(404, "text/plain", "no");
  });
});
await new Promise((ok) => server.listen(12231, "127.0.0.1", ok));

const venue = []; // every call to a venue, intercepted
const rpcAnswer = (url, m, params) => {
  if (url.includes("arbitrum")) {
    if (m === "eth_call") return params[0].data.startsWith("0x313ce567") ? "0x6" : "0x" + (106_420_000n).toString(16);
    return { eth_getBalance: "0x" + (4n * 10n ** 15n).toString(16), eth_getTransactionCount: "0x5", eth_getBlockByNumber: { baseFeePerGas: "0x989680" }, eth_maxPriorityFeePerGas: "0x0", eth_estimateGas: "0x11170", eth_sendRawTransaction: "0x" + "ab".repeat(32) }[m];
  }
  if (url.includes("solana")) {
    if (m === "getAccountInfo") return params[0] === walletConfig.solana.usdcMint ? { value: { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { parsed: { info: { decimals: 6 } } } } } : { value: null };
    return { getBalance: { value: 200_000_000 }, getLatestBlockhash: { value: { blockhash: "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi", lastValidBlockHeight: 1 } }, getTokenAccountBalance: { value: { amount: "11450000", decimals: 6, uiAmountString: "11.45" } }, getMinimumBalanceForRentExemption: params[0] === 165 ? 2039280 : 890880, getFeeForMessage: { value: 5000 }, sendTransaction: "5".repeat(60) }[m];
  }
};
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(String(e)));
await page.route(/hyperliquid\.xyz|arbitrum\.io|base\.org|publicnode\.com|solana\.com/, async (route) => {
  const rq = route.request(); const url = rq.url(); const body = rq.postData() ? JSON.parse(rq.postData()) : null;
  venue.push({ url, body });
  if (url.endsWith("/info")) return route.fulfill({ json: { withdrawable: "250.5", marginSummary: {} } });
  if (url.endsWith("/exchange")) return route.fulfill({ json: { status: "ok", response: { type: "default" } } });
  const result = rpcAnswer(url, body.method, body.params);
  if (result === undefined) return route.fulfill({ json: { jsonrpc: "2.0", id: 1, error: { message: "unstubbed " + body.method } } });
  route.fulfill({ json: { jsonrpc: "2.0", id: 1, result } });
});
await page.goto("http://127.0.0.1:12231/");
await page.waitForFunction(() => window.__ready === true);
const results = [];
const check = (name, ok) => { results.push([name, ok]); console.log(ok ? "ok  " : "FAIL", name); };

// Deposit
await page.click("#open-dep");
await page.waitForSelector(".mny-total [data-total]");
await page.waitForFunction(() => document.querySelectorAll(".mny-qr img").length === 2);
await page.screenshot({ path: OUT + "/deposit.png" });
const dep = await page.textContent(".mny");
check("deposit shows both addresses", dep.includes(evmAddr) && dep.includes(solAddr));
check("deposit shows the networks note", dep.includes("Send USDC or ETH on any of these networks") && dep.includes("Send USDC or SOL"));
check("deposit offers the Hyperliquid move from Arbitrum USDC", dep.includes("Move $106.42 to Hyperliquid for trading"));
total = 437.37;
await page.waitForSelector(".mny-total .mny-ok", { timeout: 15000 });
check("a rise in the total shows a line", (await page.textContent(".mny-total .mny-ok")).includes("$25.00 arrived"));
// move to Hyperliquid
await page.click(".mny-move .btn.primary");
await page.fill(".mny-move input[aria-label='Amount in USDC']", "4");
check("below the bridge minimum is flagged", await page.isVisible(".mny-move .mny-sub.bad"));
await page.fill(".mny-move input[aria-label='Amount in USDC']", "50");
await page.fill(".mny-move input[type=password]", "correct horse battery");
await page.screenshot({ path: OUT + "/deposit-move.png" });
await page.click(".mny-move button[type=submit]");
await page.waitForSelector(".mny-move .mny-ok");
const raw = venue.find((v) => v.body?.method === "eth_sendRawTransaction");
check("bridge move sent a raw tx to the Arbitrum RPC", Boolean(raw) && raw.url.includes("arb1.arbitrum.io"));
await page.screenshot({ path: OUT + "/deposit-moved.png" });
await page.keyboard.press("Escape");

// Withdraw: Hyperliquid
await page.click("#open-wd");
await page.waitForSelector(".mny-src-r");
await page.screenshot({ path: OUT + "/withdraw-form.png" });
check("destination starts empty", (await page.inputValue("input[name=withdraw-destination]")) === "");
await page.fill("input[name=withdraw-destination]", "0x5E9ee1089755c3435139848e47e6635505d5a13a");
check("bad checksum refused", (await page.textContent(".mny-form")).includes("checksum"));
await page.fill("input[name=withdraw-destination]", "0x5e9ee1089755c3435139848e47e6635505d5a13a");
await page.fill("input[aria-label='Amount in USDC']", "999");
check("over balance flagged", (await page.textContent(".mny-form")).includes("This wallet shows"));
await page.click(".mny-amt .btn");
await page.waitForFunction(() => document.querySelector("input[aria-label='Amount in USDC']").value === "250.5");
check("Max reads Hyperliquid withdrawable", true);
await page.fill("input[aria-label='Amount in USDC']", "100");
await page.screenshot({ path: OUT + "/withdraw-filled.png" });
await page.click("button[type=submit]");
await page.waitForSelector(".mny-dl");
const rv = await page.textContent(".mny-dl");
check("review shows the fee and You receive", rv.includes("1 USDC") && rv.includes("You receive") && rv.includes("99 USDC"));
await page.screenshot({ path: OUT + "/withdraw-review.png" });
await page.fill("input[type=password]", "wrong password here");
await page.click("button[type=submit]");
await page.waitForSelector(".mny-err");
check("wrong password refused, nothing sent", !venue.some((v) => v.url.endsWith("/exchange")));
await page.fill("input[type=password]", "correct horse battery");
await page.click("button[type=submit]");
await page.waitForSelector(".mny-ok");
await page.screenshot({ path: OUT + "/withdraw-done.png" });
const ex = venue.filter((v) => v.url.endsWith("/exchange"));
check("signed withdraw3 went to Hyperliquid's exchange", ex.length === 1 && ex[0].body.action.type === "withdraw3" && ex[0].body.action.destination === "0x5e9ee1089755c3435139848e47e6635505d5a13a");
check("no withdrawal payload reached tome's API", apiHits.every((h) => !/withdraw3|signature|sendRawTransaction|txBase64/.test(h.body)) && apiHits.every((h) => /^\/api\/(trade-mode|wallet-config)/.test(h.url)));
await page.click(".mny-row-end .btn.primary");

// Withdraw: Solana USDC to a new wallet (rent shown)
await page.click("#open-wd");
await page.waitForSelector(".mny-src-r");
const rows = await page.$$(".mny-src-r");
for (const r of rows) if ((await r.textContent()).includes("Solana") && (await r.textContent()).includes("USDC")) { await r.click(); break; }
await page.fill("input[name=withdraw-destination]", "0x5e9ee1089755c3435139848e47e6635505d5a13a");
check("EVM address refused on Solana", (await page.textContent(".mny-form")).includes("EVM address"));
await page.fill("input[name=withdraw-destination]", "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1");
await page.fill("input[aria-label='Amount in USDC']", "10");
await page.click("button[type=submit]");
await page.waitForSelector(".mny-dl");
const sv = await page.textContent(".mny-dl");
check("Solana review shows fee and rent", sv.includes("0.000005 SOL") && sv.includes("0.00203928 SOL"));
await page.screenshot({ path: OUT + "/withdraw-sol-review.png" });
await page.setViewportSize({ width: 380, height: 760 });
await page.screenshot({ path: OUT + "/withdraw-sol-narrow.png" });

check("no console errors", errors.length === 0);
if (errors.length) console.log(errors);
await browser.close(); server.close();
const failed = results.filter(([, ok]) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
