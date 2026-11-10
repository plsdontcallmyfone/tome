// React binding: the vault's status as state, refreshed whenever the vault changes.
import { useEffect, useState } from "react";
import type { Vault, VaultStatus } from "./vault";

/** The vault's status, or null until the first read finishes. Re-renders on lock, unlock and
 *  key list changes (including the idle auto-lock). */
export function useVault(vault: Vault): VaultStatus | null {
  const [status, setStatus] = useState<VaultStatus | null>(null);
  useEffect(() => {
    let live = true;
    const refresh = () => {
      vault.status().then(
        (s) => {
          if (live) setStatus(s);
        },
        () => {
          // A vault that cannot be read shows as absent and locked; the next action reports why.
          if (live) setStatus((prev) => prev ?? { exists: false, unlocked: false, keys: [], idleMinutes: 0 });
        }
      );
    };
    refresh();
    const off = vault.onChange(refresh);
    return () => {
      live = false;
      off();
    };
  }, [vault]);
  return status;
}
