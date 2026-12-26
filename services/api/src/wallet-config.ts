// GET /api/wallet-config: the public settings a device needs to deposit and withdraw on its own (plan Parts 2 and 3).
// RPC addresses, USDC addresses, explorers, Hyperliquid's Bridge2, its minimum deposit and withdrawal fee. Every value
// is a config row (migrations 0029, 0036, 0040), admin-editable. Nothing here is secret, and nothing is received:
// the device builds, signs and sends withdrawals straight to the venue; tome's server never sees the payload
// (packages/vault/src/withdraw.ts). The server's own Solana RPC (TOME_SOL_MAINNET_RPC) is never given out.
import type http from "node:http";
import { config } from "@tome/db";

const NETS = ["arbitrum", "base", "ethereum"] as const;

export async function walletConfig() {
  const c = <T>(k: string) => config<T>(k);
  const evm = Object.fromEntries(
    await Promise.all(
      NETS.map(async (n) => [n, {
        chainId: Number(await c<number>(`evm.${n}.chain_id`)),
        rpc: await c<string>(`evm.${n}.rpc`),
        usdc: await c<string>(`evm.${n}.usdc`),
        explorer: await c<string>(`evm.${n}.explorer`),
        name: await c<string>(`evm.${n}.name`),
      }] as const),
    ),
  );
  return {
    hyperliquid: {
      exchangeUrl: await c<string>("hl.exchange_url"),
      infoUrl: await c<string>("hl.info_url"),
      bridge2: await c<string>("hl.bridge2_address"),
      minDepositUsdc: Number(await c<number>("hl.min_deposit_usdc")),
      withdrawFeeUsd: Number(await c<number>("hl.withdraw_fee_usd")),
      signatureChainId: await c<string>("hl.signature_chain_id"),
      explorer: await c<string>("hl.explorer"),
    },
    evm,
    solana: { rpc: await c<string>("sol.public_rpc"), usdcMint: await c<string>("sol.usdc_mint"), explorer: await c<string>("sol.explorer") },
  };
}

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Handler = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;

export function walletConfigRoutes(json: Json): [string, RegExp, Handler][] {
  return [["GET", /^\/api\/wallet-config$/, async (_req, res) => json(res, 200, await walletConfig())]];
}
