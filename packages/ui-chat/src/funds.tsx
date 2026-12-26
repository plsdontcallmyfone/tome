"use client";
// One place that owns the Deposit and Withdraw sheets for an app (web shell, extension panel). Any button anywhere
// opens them with openFunds("deposit" | "withdraw"); the sheets read the user's own wallets. Withdrawals are signed
// and sent by the device (backend = the vault's withdrawer); tome's server never sees them.
import { useEffect, useState } from "react";
import { DepositSheet } from "./deposit";
import { WithdrawSheet } from "./withdraw";
import type { TradeModeView } from "./cash";

type Which = "deposit" | "withdraw";
const EVENT = "tome:funds";

export function openFunds(which: Which) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(EVENT, { detail: which }));
}

/** The user's deposit addresses: one EVM address (Hyperliquid, Arbitrum, Base, Ethereum) and one Solana address. */
export function depositAddresses(view: TradeModeView | null | undefined, keys: { network: string; address: string }[] = []) {
  const all = [...(view?.balances ?? []).map((b) => ({ network: `${b.venue}:${b.network}`, address: b.address })), ...keys];
  const evm = all.find((w) => /^(hyperliquid|evm):/.test(w.network) && /^0x[0-9a-fA-F]{40}$/.test(w.address))?.address ?? null;
  const sol = all.find((w) => w.network.startsWith("solana:") && !w.address.startsWith("0x"))?.address ?? null;
  return { evm, sol };
}

export function FundsSheets({ view, backend, keys }: {
  view: TradeModeView | null | undefined;
  backend?: React.ComponentProps<typeof WithdrawSheet>["backend"];
  keys?: { network: string; address: string }[];
}) {
  const [open, setOpen] = useState<Which | null>(null);
  useEffect(() => {
    const on = (e: Event) => setOpen((e as CustomEvent<Which>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  const { evm, sol } = depositAddresses(view, keys);
  return (
    <>
      <DepositSheet open={open === "deposit"} onClose={() => setOpen(null)} evmAddress={evm} solAddress={sol} backend={backend} />
      {backend ? <WithdrawSheet open={open === "withdraw"} onClose={() => setOpen(null)} backend={backend} /> : null}
    </>
  );
}
