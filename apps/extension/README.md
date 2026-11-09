# tome extension

tome's browser extension: chat with tome in a side panel next to any page. With your permission
per site, tome reads the page and can click, type and navigate for you. It also holds your
Solana and Hyperliquid accounts. Every signature waits for your click in the wallet's approval
window; the model never signs.

Build: `pnpm install --ignore-workspace && pnpm build`, then load `dist/` unpacked in
chrome://extensions (Developer mode). Clicking the toolbar icon opens the side panel.

For sites: `window.ethereum` (EIP-1193, announced via EIP-6963 as "tome"; `eth_requestAccounts`,
`eth_accounts`, `eth_chainId`, `personal_sign`, `eth_signTypedData_v4`; no EVM transactions) and a
Solana Wallet Standard wallet named "tome" (`signTransaction`, `signAndSendTransaction`,
`signMessage`).

Based on Leather (MIT, Copyright Hiro Systems PBC), see LICENSE.
