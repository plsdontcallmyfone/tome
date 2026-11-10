// Typed builders for the Hyperliquid actions this product needs, plus the one thing that
// matters most here: a clear split between what the AGENT key is allowed to build and what
// only the MASTER key may build.
//
// The product's safety claim is "the agent can trade the bankroll but can never withdraw it".
// Hyperliquid's own enforcement of that is checked live by `probe-agent-permissions.ts`. This
// file is the defence in depth the research called for: the agent runner's action surface does
// not contain a money-moving action at all, so even a venue that accepted one could not be
// asked for one by this code.
import {
  APPROVE_BUILDER_FEE_SIGN_TYPES, Action, APPROVE_AGENT_SIGN_TYPES, USD_CLASS_TRANSFER_SIGN_TYPES, USD_SEND_SIGN_TYPES, WITHDRAW_SIGN_TYPES, floatToWire } from "./signing";
import { ExchangeClient, ExchangeResult, InfoClient } from "./client";
import { TypedField } from "./eip712";

export type Tif = "Alo" | "Ioc" | "Gtc";

export interface OrderWire {
  a: number;
  b: boolean;
  p: string;
  s: string;
  r: boolean;
  t: { limit: { tif: Tif } } | { trigger: { isMarket: boolean; triggerPx: string; tpsl: "tp" | "sl" } };
  c?: string;
}

/** Perp price rules, from Hyperliquid's "Tick and lot size" doc: at most 5 significant figures,
 *  and no more than `MAX_DECIMALS - szDecimals` decimal places, where MAX_DECIMALS is 6 for
 *  perps. Integer prices are always allowed regardless of significant figures. */
export function roundPerpPrice(px: number, szDecimals: number): number {
  if (Number.isInteger(px)) return px;
  const maxDecimals = 6 - szDecimals;
  const sigFigRounded = Number(px.toPrecision(5));
  const factor = Math.pow(10, maxDecimals);
  return Math.round(sigFigRounded * factor) / factor;
}

/** Sizes round to the asset's `szDecimals`, per the same doc. */
export function roundSize(sz: number, szDecimals: number): number {
  const factor = Math.pow(10, szDecimals);
  return Math.round(sz * factor) / factor;
}

export function limitOrderWire(args: {
  asset: number;
  isBuy: boolean;
  px: number;
  sz: number;
  tif: Tif;
  reduceOnly?: boolean;
  cloid?: string;
}): OrderWire {
  const w: OrderWire = {
    a: args.asset,
    b: args.isBuy,
    p: floatToWire(args.px),
    s: floatToWire(args.sz),
    r: args.reduceOnly ?? false,
    t: { limit: { tif: args.tif } },
  };
  if (args.cloid) w.c = args.cloid;
  return w;
}

/**
 * A trigger order (stop loss or take profit) that rests on the exchange until the mark price reaches
 * `triggerPx`. Wire shape from Hyperliquid's exchange endpoint doc (read 2026-11-10):
 * `t: { trigger: { isMarket: Boolean, triggerPx: String, tpsl: "tp" | "sl" } }`, the key order the vendor's
 * `order_type_to_wire` emits. `px` is the limit price once triggered; with `isMarket` it is the worst
 * price the order may take. Sent in one action with the entry under grouping "normalTpsl", the stop and
 * target become children of the entry: they wait for it to fill and cancel each other.
 */
export function triggerOrderWire(args: {
  asset: number;
  isBuy: boolean;
  px: number;
  sz: number;
  triggerPx: number;
  tpsl: "tp" | "sl";
  isMarket?: boolean;
  reduceOnly?: boolean;
  cloid?: string;
}): OrderWire {
  const w: OrderWire = {
    a: args.asset,
    b: args.isBuy,
    p: floatToWire(args.px),
    s: floatToWire(args.sz),
    r: args.reduceOnly ?? true,
    t: { trigger: { isMarket: args.isMarket ?? true, triggerPx: floatToWire(args.triggerPx), tpsl: args.tpsl } },
  };
  if (args.cloid) w.c = args.cloid;
  return w;
}

/** Builder code on an order: `b` is the builder address (lowercase), `f` the fee in tenths of a
 *  basis point (10 = 1 bp). Hyperliquid caps it at 0.1% on perps (f <= 100) and 1% on spot (f <= 1000),
 *  and the user must have approved at least this rate with `approveBuilderFee` from their main wallet. */
export interface BuilderFee {
  b: string;
  f: number;
}

export function orderAction(
  wires: OrderWire[],
  grouping: "na" | "normalTpsl" | "positionTpsl" = "na",
  builder: BuilderFee | null = null
): Action {
  // Key order is part of the msgpack hash. This is the order the vendor's
  // `order_wires_to_order_action` emits: type, orders, grouping, then builder when present.
  const action: Action = { type: "order", orders: wires as any, grouping };
  if (builder) {
    if (!Number.isInteger(builder.f) || builder.f < 0 || builder.f > 1000) {
      throw new Error(`builder fee ${builder.f} out of range (tenths of a bp, max 1000 = 1%)`);
    }
    action.builder = { b: builder.b.toLowerCase(), f: builder.f } as any;
  }
  return action;
}

export function cancelAction(cancels: Array<{ a: number; o: number }>): Action {
  return { type: "cancel", cancels: cancels as any };
}

export function updateLeverageAction(asset: number, isCross: boolean, leverage: number): Action {
  return { type: "updateLeverage", asset, isCross, leverage };
}

export function createSubAccountAction(name: string): Action {
  return { type: "createSubAccount", name };
}

export function subAccountTransferAction(subAccountUser: string, isDeposit: boolean, usdMicros: number): Action {
  // `usd` is an integer at Hyperliquid's 6-decimal USD scale: 1_000_000 == $1.
  return { type: "subAccountTransfer", subAccountUser, isDeposit, usd: usdMicros };
}

// -------------------------------------------------------- the agent's allowed action surface

/**
 * Everything an agent runner may ever send. Deliberately a closed list: placing, cancelling and
 * setting leverage. No transfer, no withdrawal, no sub-account funding. If a future feature
 * needs one of those it belongs on the authority path, not here.
 */
export const AGENT_ALLOWED_ACTION_TYPES = ["order", "cancel", "updateLeverage", "scheduleCancel"] as const;

/** Actions that move principal. The agent runner must never build one; only an operator path
 *  holding the master key does, and Hyperliquid is expected to reject them agent-signed anyway
 *  (that expectation is what `probe-agent-permissions.ts` tests rather than assumes). */
export const MONEY_MOVING_ACTION_TYPES = [
  "usdSend",
  "spotSend",
  "withdraw3",
  "usdClassTransfer",
  "subAccountTransfer",
  "subAccountSpotTransfer",
  "vaultTransfer",
  "sendAsset",
] as const;

export function assertAgentMaySend(action: Action): void {
  const t = String(action.type);
  if (!(AGENT_ALLOWED_ACTION_TYPES as readonly string[]).includes(t)) {
    throw new Error(
      `agent action surface refuses "${t}": the agent key may only send ` +
        `${AGENT_ALLOWED_ACTION_TYPES.join(", ")}. Moving principal is an authority path.`
    );
  }
}

// ------------------------------------------------------------------ user-signed action specs

export interface UserSignedSpec {
  action: Action;
  types: TypedField[];
  primaryType: string;
  /** `usdClassTransfer` and `sendAsset` must not carry vaultAddress in the request body; see
   *  `_post_action` in the vendor's exchange.py, which excludes exactly those two. */
  includeVaultAddress: boolean;
}

export function approveAgentSpec(agentAddress: string, agentName: string, nonce: number): UserSignedSpec {
  return {
    action: { type: "approveAgent", agentAddress, agentName, nonce },
    types: APPROVE_AGENT_SIGN_TYPES,
    primaryType: "HyperliquidTransaction:ApproveAgent",
    includeVaultAddress: true,
  };
}

/** `maxFeeRate` is a percent string, e.g. "0.1%". Signed by the user's MAIN wallet, never the agent. */
export function approveBuilderFeeSpec(builder: string, maxFeeRate: string, nonce: number): UserSignedSpec {
  return {
    action: { maxFeeRate, builder: builder.toLowerCase(), nonce, type: "approveBuilderFee" },
    types: APPROVE_BUILDER_FEE_SIGN_TYPES,
    primaryType: "HyperliquidTransaction:ApproveBuilderFee",
    includeVaultAddress: true,
  };
}

export function usdSendSpec(destination: string, amount: string, time: number): UserSignedSpec {
  return {
    action: { destination, amount, time, type: "usdSend" },
    types: USD_SEND_SIGN_TYPES,
    primaryType: "HyperliquidTransaction:UsdSend",
    includeVaultAddress: true,
  };
}

export function withdraw3Spec(destination: string, amount: string, time: number): UserSignedSpec {
  return {
    action: { destination, amount, time, type: "withdraw3" },
    types: WITHDRAW_SIGN_TYPES,
    primaryType: "HyperliquidTransaction:Withdraw",
    includeVaultAddress: true,
  };
}

export function usdClassTransferSpec(amount: string, toPerp: boolean, nonce: number): UserSignedSpec {
  return {
    action: { type: "usdClassTransfer", amount, toPerp, nonce },
    types: USD_CLASS_TRANSFER_SIGN_TYPES,
    primaryType: "HyperliquidTransaction:UsdClassTransfer",
    includeVaultAddress: false,
  };
}

export async function sendUserSigned(
  client: ExchangeClient,
  spec: UserSignedSpec,
  nonce = Date.now()
): Promise<ExchangeResult> {
  return client.postUserSigned(spec.action, spec.types, spec.primaryType, nonce, spec.includeVaultAddress);
}

// ------------------------------------------------------------------------------ market lookup

export interface PerpMarket {
  name: string;
  assetIndex: number;
  szDecimals: number;
  maxLeverage: number;
}

/** Perp asset index is the position in `meta.universe`, per Hyperliquid's "Asset IDs" doc.
 *  Never hardcoded: mainnet and testnet have different indexes for the same coin. */
export async function loadPerpMarket(info: InfoClient, coin: string): Promise<PerpMarket> {
  if (coin.includes(":")) {
    // HIP-3 builder-deployed perp: asset = 100000 + dexIndex * 10000 + index in that dex's universe
    const dex = coin.split(":")[0]!;
    const dexes: any[] = await info.post({ type: "perpDexs" });
    const dexIndex = dexes.findIndex((d) => d?.name === dex);
    if (dexIndex < 1) throw new Error(`perp dex "${dex}" not on this network`);
    const meta = await info.meta(dex);
    const i = (meta.universe ?? []).findIndex((u: any) => u?.name === coin);
    if (i < 0) throw new Error(`coin "${coin}" not in dex ${dex}`);
    const u = meta.universe[i];
    return { name: u.name, assetIndex: 100000 + dexIndex * 10000 + i, szDecimals: Number(u.szDecimals), maxLeverage: Number(u.maxLeverage) };
  }
  const meta = await info.meta();
  const universe: any[] = meta.universe ?? [];
  const assetIndex = universe.findIndex((u) => u?.name === coin);
  if (assetIndex < 0) {
    throw new Error(`coin "${coin}" is not in this network's perp universe (${universe.length} markets)`);
  }
  const u = universe[assetIndex];
  return {
    name: u.name,
    assetIndex,
    szDecimals: Number(u.szDecimals),
    maxLeverage: Number(u.maxLeverage),
  };
}
