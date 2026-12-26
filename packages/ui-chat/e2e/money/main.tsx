// Page for e2e/money/check.mjs: the Deposit and Withdraw sheets with the real vault (memory storage, public test keys).
import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { configure, setDevUser, api, DepositSheet, WithdrawSheet, type MoneyBackend } from "@tome/ui-chat";
import { createVault, memoryStorage } from "@tome/vault";
import { createVaultUi, type VaultWithdrawer } from "@tome/vault/ui";

const KEYS = (window as any).__KEYS as { evm: string; sol: string; evmAddr: string; solAddr: string };
configure({ apiBase: "http://127.0.0.1:12231" });
setDevUser("check");
const vault = createVault(memoryStorage());
const ui = createVaultUi({ vault, api: (p: string, o?: { body?: unknown }) => api(p, o ? { method: "POST", body: o.body } : {}), location: "web" });
// compile-time check: the vault's withdrawer is a MoneyBackend as is
const backend: MoneyBackend = ui.withdrawer satisfies VaultWithdrawer;

async function boot() {
  await vault.create("correct horse battery");
  for (const network of ["hyperliquid:mainnet", "evm:arbitrum", "evm:base", "evm:ethereum"]) await vault.importKey({ kind: "evm_pk", secret: KEYS.evm, label: network, network });
  await vault.importKey({ kind: "sol_pk", secret: KEYS.sol, label: "sol", network: "solana:mainnet" });
  (window as any).__ready = true;
}
function App() {
  const [d, setD] = useState(false), [w, setW] = useState(false);
  return h("div", { style: { padding: 24 } },
    h("button", { className: "btn", id: "open-dep", onClick: () => setD(true) }, "Deposit"), " ",
    h("button", { className: "btn", id: "open-wd", onClick: () => setW(true) }, "Withdraw"),
    h(DepositSheet, { open: d, onClose: () => setD(false), evmAddress: KEYS.evmAddr, solAddress: KEYS.solAddr, backend }),
    h(WithdrawSheet, { open: w, onClose: () => setW(false), backend }));
}
void boot().then(() => createRoot(document.getElementById("root")!).render(h(App)));
