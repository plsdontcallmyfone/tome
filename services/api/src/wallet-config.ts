// GET /api/wallet-config: the public settings a device needs to deposit and withdraw on its own (plan Parts 2 and 3).
// RPC addresses, USDC addresses, explorers, Hyperliquid's Bridge2, its minimum deposit and withdrawal fee, and the
// Circle CCTP V2 route into Hyperliquid (hl.deposit_route, cctp.*; sources in migration 0041). Every value is a config
// row (migrations 0029, 0036, 0040, 0041), admin-editable. Nothing here is secret, and nothing is received:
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
  const route = await c<string>("hl.deposit_route").catch(() => "bridge2");
  // a server without migration 0041 gives no cctp block, and the device then moves by Bridge2
  const cctp = await (async () => {
    const cctpChains = Object.fromEntries(
      await Promise.all(
        NETS.map(async (n) => [n, {
          domain: Number(await c<number>(`cctp.${n}.domain`)),
          tokenMessenger: await c<string>(`cctp.${n}.token_messenger`),
          etaSecs: Number(await c<number>(`cctp.${n}.eta_secs`)),
        }] as const),
      ),
    );
    return {
      feeApi: await c<string>("cctp.fee_api"),
      finalityThreshold: Number(await c<number>("cctp.finality_threshold")),
      feeBufferPct: Number(await c<number>("cctp.fee_buffer_pct")),
      forwardFeeLevel: await c<string>("cctp.forward_fee_level"),
      hypercoreDomain: Number(await c<number>("cctp.hypercore.domain")),
      forwarder: await c<string>("cctp.hypercore.forwarder"),
      destinationDex: Number(await c<number>("cctp.hypercore.destination_dex")),
      chains: cctpChains,
    };
  })().catch(() => undefined);
  return {
    hyperliquid: {
      exchangeUrl: await c<string>("hl.exchange_url"),
      infoUrl: await c<string>("hl.info_url"),
      bridge2: await c<string>("hl.bridge2_address"),
      minDepositUsdc: Number(await c<number>("hl.min_deposit_usdc")),
      withdrawFeeUsd: Number(await c<number>("hl.withdraw_fee_usd")),
      signatureChainId: await c<string>("hl.signature_chain_id"),
      explorer: await c<string>("hl.explorer"),
      depositRoute: route === "bridge2" ? "bridge2" : "cctp",
      activationFeeUsdc: await c<number>("hl.activation_fee_usdc").then(Number).catch(() => null),
    },
    ...(cctp ? { cctp } : {}),
    evm,
    solana: { rpc: await c<string>("sol.public_rpc"), usdcMint: await c<string>("sol.usdc_mint"), explorer: await c<string>("sol.explorer") },
  };
}

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Handler = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;

export function walletConfigRoutes(json: Json): [string, RegExp, Handler][] {
  return [["GET", /^\/api\/wallet-config$/, async (_req, res) => json(res, 200, await walletConfig())]];
}
