"use client";
// The key vault of this browser, for people who keep keys in the web app instead of the extension.
// Keys are encrypted with the user's password in this site's own storage (IndexedDB) and never sent to
// tome's server (docs/VAULT.md). A website is a larger target than an extension: the Keys page says why.
import { createVault, idbStorage, memoryStorage } from "@tome/vault";
import { createVaultUi } from "@tome/vault/ui";
import { api } from "@/lib/api";

// on the server (prerender) there is no IndexedDB; the real vault is made in the browser
export const vault = createVault(typeof indexedDB === "undefined" ? memoryStorage() : idbStorage());
if (typeof document !== "undefined") vault.lockOnHide(document);

export const { KeysSection, signerFor, register, registered, withdrawer } = createVaultUi({ vault, api, location: "web" });
