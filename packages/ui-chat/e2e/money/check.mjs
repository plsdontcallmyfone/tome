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
const { parseTransaction, decodeFunctionData, parseAbi } = req("viem");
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
    { venue: "evm", network: "base", name: "Base", address: evmAddr, usd: 30, error: null, lines: [{ label: "ETH", amount: 0, unit: "ETH", usd: 0 }, { label: "USDC", amount: 30, unit: "USDC", usd: 30 }] },
    { venue: "solana", network: "mainnet", name: "Solana", address: solAddr, usd: total - 400.92, error: null, lines: [{ label: "SOL", amount: 0.2, unit: "SOL", usd: 30 }, { label: "USDC", amount: 11.45, unit: "USDC", usd: 11.45 }] },
  ],
});
const walletConfig = {
  hyperliquid: { exchangeUrl: "https://api.hyperliquid.xyz/exchange", infoUrl: "https://api.hyperliquid.xyz/info", bridge2: "0x2Df1c51E09aECF9cacB7bc98cB1742757f163dF7", minDepositUsdc: 5, withdrawFeeUsd: 1, signatureChainId: "0xa4b1", explorer: "https://app.hyperliquid.xyz/explorer", depositRoute: "cctp", activationFeeUsdc: 1 },
  evm: {
    arbitrum: { chainId: 42161, rpc: "https://arb1.arbitrum.io/rpc", usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", explorer: "https://arbiscan.io", name: "Arbitrum" },
    base: { chainId: 8453, rpc: "https://mainnet.base.org", usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", explorer: "https://basescan.org", name: "Base" },
    ethereum: { chainId: 1, rpc: "https://ethereum-rpc.publicnode.com", usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", explorer: "https://etherscan.io", name: "Ethereum" },
  },
  solana: { rpc: "https://api.mainnet-beta.solana.com", usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", explorer: "https://solscan.io" },
  // migration 0041 values (Circle CCTP V2 into HyperCore)
  cctp: {
    feeApi: "https://iris-api.circle.com/v2/burn/USDC/fees", finalityThreshold: 1000, feeBufferPct: 20, forwardFeeLevel: "high",
    hypercoreDomain: 19, forwarder: "0xb21D281DEdb17AE5B501F6AA8256fe38C4e45757", destinationDex: 0,
    chains: {
      arbitrum: { domain: 3, tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d", etaSecs: 8 },
      base: { domain: 6, tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d", etaSecs: 8 },
      ethereum: { domain: 0, tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d", etaSecs: 20 },
    },
  },
};
const TM = walletConfig.cctp.chains.arbitrum.tokenMessenger.toLowerCase();
const MINTER = "0xfd78ee919681417d192449715b2594ab58f5d002";
const CCTP_ABI = parseAbi(["function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)", "function approve(address spender, uint256 amount) returns (bool)", "function transfer(address to, uint256 amount) returns (bool)"]);
let allowance = 0n; // the Arbitrum USDC allowance to TokenMessengerV2; set by the stubbed approve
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
    if (m === "eth_call") {
      const d = params[0].data, to = params[0].to.toLowerCase();
      if (d.startsWith("0x313ce567")) return "0x6";
      if (d.startsWith("0xdd62ed3e")) return "0x" + allowance.toString(16);
      if (to === TM) return "0x" + MINTER.slice(2).padStart(64, "0"); // localMinter()
      if (to === MINTER) return "0x" + (10n ** 13n).toString(16); // burnLimitsPerMessage
      return "0x" + (106_420_000n).toString(16); // balanceOf
    }
    if (m === "eth_sendRawTransaction") {
      const tx = parseTransaction(params[0]);
      if (tx.to.toLowerCase() === walletConfig.evm.arbitrum.usdc.toLowerCase() && tx.data.startsWith("0x095ea7b3")) allowance = decodeFunctionData({ abi: CCTP_ABI, data: tx.data }).args[1];
      return "0x" + "ab".repeat(32);
    }
    const sentCount = venue.filter((v) => v.body?.method === "eth_sendRawTransaction" && v.url.includes("arbitrum")).length;
    return { eth_getBalance: "0x" + (4n * 10n ** 15n).toString(16), eth_getTransactionCount: "0x" + (5 + sentCount).toString(16), eth_getBlockByNumber: { baseFeePerGas: "0x989680" }, eth_maxPriorityFeePerGas: "0x0", eth_estimateGas: "0x11170", eth_getTransactionReceipt: { status: "0x1" } }[m];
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
await page.route(/hyperliquid\.xyz|arbitrum\.io|base\.org|publicnode\.com|solana\.com|circle\.com/, async (route) => {
  const rq = route.request(); const url = rq.url(); const body = rq.postData() ? JSON.parse(rq.postData()) : null;
  venue.push({ url, body });
  // Circle's Iris fee API, with the answer it gave for Arbitrum on 2026-12-27
  if (url.includes("iris-api.circle.com")) return route.fulfill({ json: [{ finalityThreshold: 1000, minimumFee: 0, forwardFee: { low: 200000, med: 200000, high: 200000 } }, { finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: 200000, med: 200000, high: 200000 } }] });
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
check("deposit offers Move to Hyperliquid for USDC on Arbitrum and on Base (CCTP)", dep.includes("Move $106.42 to Hyperliquid") && dep.includes("Move $30.00 to Hyperliquid") && (await page.$$(".mny-move")).length === 2);
total = 437.37;
await page.waitForSelector(".mny-total .mny-ok", { timeout: 15000 });
check("a rise in the total shows a line", (await page.textContent(".mny-total .mny-ok")).includes("$25.00 arrived"));
// move to Hyperliquid by CCTP from Arbitrum: fee and time from the quote, then approve, then burn
await page.click(".mny-move[data-move-chain=arbitrum] .btn.primary");
await page.fill(".mny-move input[aria-label='Amount in USDC']", "4");
check("no Bridge2 minimum on the CCTP route", !(await page.textContent(".mny-move")).includes("5 USDC or more"));
await page.fill(".mny-move input[aria-label='Amount in USDC']", "50");
await page.waitForSelector(".mny-move [data-move-quote]");
const mq = await page.textContent(".mny-move .mny-dl");
check("the sheet shows Circle's fee, what arrives and the time", mq.includes("0.2 USDC") && mq.includes("At least 49.8 USDC") && mq.includes("About 8 seconds"));
check("the first step is the approval", (await page.getAttribute(".mny-move [data-move-quote]", "data-move-quote")) === "approve");
await page.fill(".mny-move input[type=password]", "correct horse battery");
await page.screenshot({ path: OUT + "/deposit-move.png" });
await page.click(".mny-move button[type=submit]");
await page.waitForSelector(".mny-move .mny-ok");
const raws = venue.filter((v) => v.body?.method === "eth_sendRawTransaction").map((v) => ({ url: v.url, tx: parseTransaction(v.body.params[0]) }));
const [ap, burn] = raws;
check("approve first: USDC approve of exactly 50 to TokenMessengerV2, on Arbitrum", raws.length === 2 && ap.url.includes("arb1.arbitrum.io") && ap.tx.to.toLowerCase() === walletConfig.evm.arbitrum.usdc.toLowerCase() && decodeFunctionData({ abi: CCTP_ABI, data: ap.tx.data }).args[1] === 50_000_000n);
const bd = burn && decodeFunctionData({ abi: CCTP_ABI, data: burn.tx.data });
check("then the burn: depositForBurnWithHook to HyperEVM's forwarder, credited to this same address", Boolean(bd) && burn.tx.to.toLowerCase() === TM && bd.functionName === "depositForBurnWithHook" && bd.args[1] === 19 && bd.args[2].endsWith(walletConfig.cctp.forwarder.slice(2).toLowerCase()) && bd.args[4] === bd.args[2] && bd.args[7].slice(66, 106) === evmAddr.slice(2).toLowerCase() && burn.tx.nonce === ap.tx.nonce + 1);
check("done screen links both transactions", (await page.$$(".mny-move .mny-link")).length === 2);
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

// hl.deposit_route 'bridge2': the legacy transfer, Arbitrum only, with its minimum
walletConfig.hyperliquid.depositRoute = "bridge2";
await page.setViewportSize({ width: 1100, height: 900 });
await page.reload();
await page.waitForFunction(() => window.__ready === true);
await page.click("#open-dep");
await page.waitForSelector(".mny-move");
check("Bridge2 route offers the move from Arbitrum only", (await page.$$(".mny-move")).length === 1 && (await page.$(".mny-move[data-move-chain=arbitrum]")) !== null);
await page.click(".mny-move .btn.primary");
await page.fill(".mny-move input[aria-label='Amount in USDC']", "4");
check("below the Bridge2 minimum is flagged", await page.isVisible(".mny-move .mny-sub.bad"));
await page.fill(".mny-move input[aria-label='Amount in USDC']", "50");
await page.fill(".mny-move input[type=password]", "correct horse battery");
const before = venue.filter((v) => v.body?.method === "eth_sendRawTransaction").length;
await page.click(".mny-move button[type=submit]");
await page.waitForSelector(".mny-move .mny-ok");
const b2 = venue.filter((v) => v.body?.method === "eth_sendRawTransaction").slice(before).map((v) => parseTransaction(v.body.params[0]));
check("Bridge2 move is one USDC transfer to Bridge2", b2.length === 1 && decodeFunctionData({ abi: CCTP_ABI, data: b2[0].data }).functionName === "transfer" && decodeFunctionData({ abi: CCTP_ABI, data: b2[0].data }).args[0].toLowerCase() === walletConfig.hyperliquid.bridge2.toLowerCase());
check("no move or withdrawal payload reached tome's API", apiHits.every((h) => /^\/api\/(trade-mode|wallet-config)/.test(h.url) && !/sendRawTransaction|signature/.test(h.body)));

check("no console errors", errors.length === 0);
if (errors.length) console.log(errors);
await browser.close(); server.close();
const failed = results.filter(([, ok]) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
