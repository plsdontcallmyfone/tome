// Venue plugins: the way new markets join the executor without touching the Hyperliquid perps and Solana devnet
// paths that are already proven (sign.ts, sol.ts, request.ts keep those as the built-in cases).
//
// A plugin claims a trade by venue, network and market form, and supplies every step that differs: resolving a
// request (order, quote, exits), the live price approve compares with, practice fills and closes, marks, and the
// three live steps (prepare the exact payload, check what the device signed, relay it and record the fill).
// Registered today: Hyperliquid outcome markets (market "outcome:<id>:<yes|no>"), Solana mainnet through Jupiter
// (network "mainnet"), EVM testnets through Uniswap v3 (venue "evm").
//
// The rules every plugin keeps (repo CLAUDE.md): the server never holds or receives a key; prepare builds the
// exact payload and nothing else; verify checks the registered key signed exactly that, without a key; submit
// relays what was PREPARED, never anything the client sent except signatures or a byte-identical signed copy;
// every fee, cap and threshold is a config row; no model call anywhere on these paths.
import type { Action, Limits } from "@tome/core";
import type { ExecResult } from "./execute.ts";

/** What a plugin's prepare returns: the payload to sign, plain-words summary lines, and its own context for submit. */
export interface PluginPrepared { sign: PluginSign; summary: string[]; ctx: Record<string, any> }
/** Any venue's sign payload: the device signer routes on `venue` (packages/vault signerFor). */
export interface PluginSign { venue: string; network: string; keyAddress: string; expiresAt: string; [k: string]: unknown }
/** What the device posts back for a plugin venue. */
export interface PluginSubmit { signature?: unknown; pre?: unknown[]; post?: unknown[]; signedTxBase64?: string; signedTxs?: string[] }

export interface ResolveInput {
  userId: string; mode: "practice" | "live"; action: Action; limits: Limits; strategyId?: string;
}
/** What requestTrade stores: the order the executor will run, the quote shown on the card, and the exits. */
export interface Resolved { order: Record<string, any>; quote: Record<string, any>; exits: Record<string, any> | null }

export interface VenuePlugin {
  /** short name for logs and errors */
  name: string;
  /** venue as stored on accounts and positions ("hyperliquid", "solana", "evm") */
  venue: string;
  /** true when this plugin handles the trade */
  match(t: { venue: string; network?: string | null; market?: string | null }): boolean;
  /** a request: check the venue's rules, the limits, the account; resolve order, quote and exits */
  resolveOpen(x: ResolveInput): Promise<Resolved>;
  /** the account label and close details for requestClose (network, slippage, quote source) */
  closeMeta(p0: any): Promise<{ venueName: string; network: string; maxSlippageBps: number; quoteSource: string }>;
  /** the price approve compares with the quote (same units as quote.px) */
  livePrice(order: Record<string, any>): Promise<number>;
  /** the current price of an open position (stops, targets, P&L) */
  mark(p: { venue: string; market: string; size: string | number; network?: string | null }): Promise<number>;
  /** a practice fill (no keys, no network writes) */
  executePractice(x: { userId: string; strategyId?: string; action: Action; limits: Limits; order?: Record<string, any> }): Promise<ExecResult>;
  /** close a practice position at the current price; live returns a note that a device must sign */
  closePosition(p: any, reason: string): Promise<string>;
  prepareOpen(row: any, fresh: number, expiresAt: string): Promise<PluginPrepared>;
  prepareClose(row: any, open: any[], expiresAt: string): Promise<PluginPrepared | { done: string[] }>;
  /** throw SubmitError (sign.ts) when the registered key did not sign exactly what was prepared */
  verify(p: PluginPrepared, body: PluginSubmit): void;
  submitOpen(row: any, p: PluginPrepared, body: PluginSubmit, onSend: () => void): Promise<ExecResult>;
  submitClose(row: any, p: PluginPrepared, body: PluginSubmit, onSend: () => void): Promise<{ ok: boolean; notes: string[] }>;
}

const plugins: VenuePlugin[] = [];

/** Add a plugin. A later registration with the same name replaces the earlier one (tests use this). */
export function registerVenue(p: VenuePlugin): void {
  const i = plugins.findIndex((x) => x.name === p.name);
  if (i >= 0) plugins[i] = p; else plugins.push(p);
}

/** The plugin for a trade, or null when it is one of the built-in cases (Hyperliquid perps, Solana devnet). */
export function pluginFor(t: { venue: string; network?: string | null; market?: string | null }): VenuePlugin | null {
  return plugins.find((p) => p.match(t)) ?? null;
}

/** A plugin by name: prepared payloads and resolved orders carry the name of the plugin that made them. */
export function pluginNamed(name: string | null | undefined): VenuePlugin | null {
  return name ? plugins.find((p) => p.name === name) ?? null : null;
}

/** Every venue tome can trade on: the built-in two plus the plugins' venues. */
export function knownVenues(): string[] {
  return [...new Set(["hyperliquid", "solana", ...plugins.map((p) => p.venue)])];
}
