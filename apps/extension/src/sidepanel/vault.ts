// The key vault of this browser: trading keys encrypted with the user's password in the extension's own
// storage. tome's server never sees a key; it prepares an order and this vault signs it (docs/VAULT.md).
// The screens and the link to tome are shared with the web app (@tome/vault/ui).
import { api } from '@tome/ui-chat';
import { chromeStorage, createVault } from '@tome/vault';
import { createVaultUi } from '@tome/vault/ui';

export const vault = createVault(chromeStorage());
// closing the panel locks it: nothing stays unlocked in a page nobody is looking at
vault.lockOnHide(document);

export const { KeysSection, signerFor, withdrawer } = createVaultUi({ vault, api, location: 'extension' });
