// One-off for the owner's real-money test (2026-11-29): deposit native USDC from the test EVM wallet on Arbitrum into
// Hyperliquid mainnet, by a plain USDC transfer to Hyperliquid's Bridge2 (official docs, for-developers/api/bridge2;
// verified on chain). The deposit credits the sending address. Hyperliquid's minimum is 5 USDC: less is LOST, so this
// refuses below 5.5. The key is read from ~/.config/tome/mainnet-test (never printed).
//   cd services/api && npx tsx evals/mainnet-test/hl-deposit.ts status
//   cd services/api && npx tsx evals/mainnet-test/hl-deposit.ts send <usdc>
import fs from "node:fs";
import os from "node:os";
import { createPublicClient, createWalletClient, erc20Abi, formatEther, http, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { arbitrum } from "viem/chains";

const DIR = `${os.homedir()}/.config/tome/mainnet-test`;
const BRIDGE = "0x2Df1c51E09aECF9cacB7bc98cB1742757f163dF7";
const USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const MAX_USDC = 40;
const account = privateKeyToAccount(fs.readFileSync(`${DIR}/evm.key`, "utf8").trim() as `0x${string}`);
const transport = http(process.env.TOME_EVM_RPC_ARBITRUM ?? "https://arb1.arbitrum.io/rpc");
const pub = createPublicClient({ chain: arbitrum, transport });
const hl = (body: unknown) => fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());

async function status() {
  const [usdc, eth, perp, spot] = await Promise.all([
    pub.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [account.address] }),
    pub.getBalance({ address: account.address }),
    hl({ type: "clearinghouseState", user: account.address }),
    hl({ type: "spotClearinghouseState", user: account.address }),
  ]);
  return {
    address: account.address, arbitrumUsdc: Number(usdc) / 1e6, arbitrumEth: formatEther(eth),
    hlPerpAccountValue: perp?.marginSummary?.accountValue ?? null, hlWithdrawable: perp?.withdrawable ?? null,
    hlSpot: (spot?.balances ?? []).map((b: any) => `${b.coin} ${b.total}`),
  };
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "status") { console.log(JSON.stringify(await status())); process.exit(0); }
if (cmd !== "send") throw new Error("usage: hl-deposit.ts status | send <usdc>");
const amount = Number(arg);
if (!(amount >= 5.5)) throw new Error("Hyperliquid loses deposits under 5 USDC: send at least 5.5");
if (amount > MAX_USDC) throw new Error(`refusing to deposit more than ${MAX_USDC} USDC in one go`);
const raw = parseUnits(String(amount), 6);
const have = await pub.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
if (have < raw) throw new Error(`the wallet holds ${Number(have) / 1e6} USDC on Arbitrum, less than ${amount}`);
const wallet = createWalletClient({ account, chain: arbitrum, transport });
const hash = await wallet.writeContract({ address: USDC, abi: erc20Abi, functionName: "transfer", args: [BRIDGE, raw] });
const receipt = await pub.waitForTransactionReceipt({ hash });
console.log(JSON.stringify({ deposit: hash, status: receipt.status }));
for (let i = 0; i < 40; i++) {
  const s = await status();
  if (Number(s.hlPerpAccountValue ?? 0) > 0 || s.hlSpot.some((x: string) => x.startsWith("USDC "))) { console.log(JSON.stringify({ credited: s })); break; }
  await new Promise((r) => setTimeout(r, 5000));
}
process.exit(0);
