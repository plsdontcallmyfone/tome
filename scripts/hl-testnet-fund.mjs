// Hyperliquid TESTNET funding without a mainnet deposit (owner 2026-12-23: the official faucet needs one).
// Route: Circle's faucet (faucet.circle.com, "HyperEVM Testnet") gives test USDC on HyperEVM testnet (chain 998);
// Circle's CoreDepositWallet moves it into a HyperCore testnet perps account (depositFor, destination 0 = perps).
// The faucet wallet (~/.config/tome/hl-testnet-faucet.json, test money only) pays; gas is test HYPE on HyperEVM.
//
//   node scripts/hl-testnet-fund.mjs                 balances of the faucet wallet
//   node scripts/hl-testnet-fund.mjs <0xaddr> <usdc> credit <usdc> test USDC to <0xaddr>'s Hyperliquid testnet perps
//
// Addresses from developers.circle.com/cctp/howtos/transfer-usdc-from-hyperevm-to-hypercore (HyperEVM Testnet),
// checked on chain 2026-12-23 (symbol USDC, deposit wallet has code). Never prints the key.
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
const require = createRequire(new URL("../packages/vault/package.json", import.meta.url));
const { createPublicClient, createWalletClient, http, parseAbi, defineChain, getAddress, formatUnits, parseUnits } = require("viem");
const { privateKeyToAccount } = require("viem/accounts");

const RPC = "https://rpc.hyperliquid-testnet.xyz/evm";
const USDC = "0x2B3370eE501B4a559b57D449569354196457D8Ab";
const CORE_DEPOSIT = "0x0B80659a4076E9E93C7DbE0f10675A16a3e5C206";
const chain = defineChain({ id: 998, name: "HyperEVM Testnet", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)", "function approve(address,uint256) returns (bool)"]);
const depositAbi = parseAbi(["function depositFor(address recipient, uint256 amount, uint32 destinationId)"]);

const key = JSON.parse(fs.readFileSync(`${os.homedir()}/.config/tome/hl-testnet-faucet.json`, "utf8"));
const account = privateKeyToAccount(key.privateKey);
const pub = createPublicClient({ chain, transport: http(RPC) });
const wallet = createWalletClient({ chain, account, transport: http(RPC) });

async function perps(addr) {
  const r = await fetch("https://api.hyperliquid-testnet.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "clearinghouseState", user: addr }) });
  return (await r.json()).marginSummary.accountValue;
}

const gas = await pub.getBalance({ address: account.address });
const usdc = await pub.readContract({ address: USDC, abi: erc20, functionName: "balanceOf", args: [account.address] });
console.log(`faucet ${account.address}: ${formatUnits(gas, 18)} test HYPE (gas), ${formatUnits(usdc, 6)} test USDC on HyperEVM`);

const [to, amount] = process.argv.slice(2);
if (!to) process.exit(0);
const recipient = getAddress(to);
const want = parseUnits(String(amount ?? "10"), 6);
if (gas === 0n) { console.log("No test HYPE for gas yet: fund the faucet wallet from a HyperEVM testnet HYPE faucet first."); process.exit(1); }
if (usdc < want) { console.log(`Not enough test USDC: has ${formatUnits(usdc, 6)}, needs ${formatUnits(want, 6)}.`); process.exit(1); }

console.log(`${recipient} perps before: ${await perps(recipient)}`);
const allowed = await pub.readContract({ address: USDC, abi: erc20, functionName: "allowance", args: [account.address, CORE_DEPOSIT] });
if (allowed < want) {
  const h = await wallet.writeContract({ address: USDC, abi: erc20, functionName: "approve", args: [CORE_DEPOSIT, want] });
  await pub.waitForTransactionReceipt({ hash: h });
  console.log(`approve ${h}`);
}
const h = await wallet.writeContract({ address: CORE_DEPOSIT, abi: depositAbi, functionName: "depositFor", args: [recipient, want, 0] });
const rc = await pub.waitForTransactionReceipt({ hash: h });
console.log(`depositFor ${h} ${rc.status}`);
for (let i = 0; i < 12; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  const v = await perps(recipient);
  if (Number(v) > 0) { console.log(`${recipient} perps now: ${v}`); process.exit(0); }
}
console.log("Deposit sent; the perps balance has not shown yet. Check again in a minute.");
