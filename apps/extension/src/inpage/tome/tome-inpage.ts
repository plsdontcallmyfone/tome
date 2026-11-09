// Runs in the page (MAIN world). Exposes:
//  - a Wallet Standard wallet for Solana
//  - window.ethereum (EIP-1193), also announced through EIP-6963, for EVM signatures
//    (personal_sign, eth_signTypedData_v4: Hyperliquid's user actions). No EVM transactions.
// Every call goes through the content script to the background, which shows an approval window.
import { APP_NAME } from '@shared/tome/constants';
import { b64, fromB58, fromB64 } from '@shared/tome/core/bytes';
import { SOLANA_CHAINS } from '@shared/tome/networks';

const PAGE = 'tome-wallet:page';
const CONTENT = 'tome-wallet:content';

let seq = 0;
const waiting = new Map<number, { resolve(v: any): void; reject(e: any): void }>();

class ProviderError extends Error {
  constructor(
    public code: number | undefined,
    message: string
  ) {
    super(message);
  }
}

function request<T = any>(method: string, params?: unknown): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    window.postMessage({ source: PAGE, id, method, params }, window.location.origin);
  });
}

window.addEventListener('message', ev => {
  if (ev.source !== window || ev.data?.source !== CONTENT) return;
  const d = ev.data;
  if (d.event) {
    onEvent(d.event, d.data);
    return;
  }
  const w = waiting.get(d.id);
  if (!w) return;
  waiting.delete(d.id);
  if (d.ok) w.resolve(d.result);
  else w.reject(new ProviderError(d.code, d.error));
});

/** Neutral generic glyph (no brand art): an outlined rounded rectangle. */
const ICON =
  `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#e8e8ea"/><rect x="7" y="10" width="18" height="13" rx="3" fill="none" stroke="#55565c" stroke-width="2"/><circle cx="21" cy="16.5" r="1.6" fill="#55565c"/></svg>')}` as const;

// ---------------------------------------------------------------- window.ethereum (EIP-1193)

type EthListener = (...a: any[]) => void;
const ethListeners: Record<string, Set<EthListener>> = {};
let evmAccount: string | null = null;

function emitEth(event: string, ...args: unknown[]) {
  for (const f of ethListeners[event] ?? []) {
    try {
      f(...args);
    } catch {
      /* a listener's error is the page's */
    }
  }
}

function setEvm(a: string | null) {
  if (a === evmAccount) return;
  evmAccount = a;
  emitEth('accountsChanged', a ? [a] : []);
}

const ethereum = {
  isTome: true,
  async request({ method, params }: { method: string; params?: unknown[] | object }) {
    if (typeof method !== 'string') throw new ProviderError(-32602, 'method must be a string');
    const r = await request(method, params);
    if (method === 'eth_requestAccounts' || method === 'eth_accounts')
      setEvm((r as string[])[0] ?? null);
    return r;
  },
  on(event: string, f: EthListener) {
    (ethListeners[event] ??= new Set()).add(f);
    return ethereum;
  },
  removeListener(event: string, f: EthListener) {
    ethListeners[event]?.delete(f);
    return ethereum;
  },
};

const ethProvider = Object.freeze(ethereum);
// Do not take window.ethereum from another wallet the user has installed; EIP-6963 still
// announces tome so sites with a wallet picker can offer it.
if (!(window as any).ethereum) {
  try {
    Object.defineProperty(window, 'ethereum', {
      value: ethProvider,
      writable: false,
      configurable: true,
    });
  } catch {
    /* another script defined it first */
  }
}

const info6963 = Object.freeze({
  uuid: crypto.randomUUID(),
  name: APP_NAME,
  icon: ICON,
  rdns: 'xyz.tome.wallet',
});
const announce = () =>
  window.dispatchEvent(
    new CustomEvent('eip6963:announceProvider', {
      detail: Object.freeze({ info: info6963, provider: ethProvider }),
    })
  );
window.addEventListener('eip6963:requestProvider', announce);
announce();

// ---------------------------------------------------------------- Wallet Standard (Solana)

interface Account {
  address: string;
  publicKey: Uint8Array;
  chains: readonly string[];
  features: readonly string[];
  label?: string;
}
let solAccount: Account | null = null;
let solChain = 'solana:devnet';
const changeListeners = new Set<(p: { accounts?: Account[] }) => void>();

const FEATURES = [
  'solana:signTransaction',
  'solana:signAndSendTransaction',
  'solana:signMessage',
] as const;
const makeAccount = (address: string): Account => ({
  address,
  publicKey: fromB58(address),
  chains: [solChain],
  features: FEATURES,
  label: APP_NAME,
});

function setSol(address: string | null) {
  const prev = solAccount?.address ?? null;
  solAccount = address ? makeAccount(address) : null;
  if (prev !== address) for (const f of changeListeners) f({ accounts: wallet.accounts });
}

function onEvent(event: string, d: any) {
  if (event === 'disconnect') {
    setSol(null);
    setEvm(null);
  } else if (event === 'accountChanged') {
    if (solAccount) setSol(d.address ?? null);
    if (evmAccount) setEvm(d.evmAddress ?? null);
  }
}

function check(input: { account: Account; chain?: string }) {
  if (!solAccount || input.account.address !== solAccount.address)
    throw new ProviderError(4100, 'account not connected');
}

const wallet = {
  version: '1.0.0' as const,
  name: APP_NAME,
  icon: ICON,
  get chains() {
    return SOLANA_CHAINS as unknown as string[];
  },
  get accounts() {
    return solAccount ? [solAccount] : [];
  },
  features: {
    'standard:connect': {
      version: '1.0.0',
      async connect(input?: { silent?: boolean }) {
        const r = await request('connect', { silent: !!input?.silent });
        if (r.solanaChain) solChain = r.solanaChain;
        setSol(r.address ?? null);
        return { accounts: wallet.accounts };
      },
    },
    'standard:disconnect': {
      version: '1.0.0',
      async disconnect() {
        setSol(null);
        await request('disconnect');
      },
    },
    'standard:events': {
      version: '1.0.0',
      on(event: 'change', f: (p: { accounts?: Account[] }) => void) {
        if (event !== 'change') return () => {};
        changeListeners.add(f);
        return () => changeListeners.delete(f);
      },
    },
    'solana:signTransaction': {
      version: '1.0.0',
      supportedTransactionVersions: ['legacy', 0],
      async signTransaction(
        ...inputs: { account: Account; transaction: Uint8Array; chain?: string }[]
      ) {
        const out = [];
        for (const i of inputs) {
          check(i);
          const r = await request('solana:signTransaction', {
            tx: b64(i.transaction),
            chain: i.chain,
          });
          out.push({ signedTransaction: fromB64(r.signedTx) });
        }
        return out;
      },
    },
    'solana:signAndSendTransaction': {
      version: '1.0.0',
      supportedTransactionVersions: ['legacy', 0],
      async signAndSendTransaction(
        ...inputs: { account: Account; transaction: Uint8Array; chain: string }[]
      ) {
        const out = [];
        for (const i of inputs) {
          check(i);
          const r = await request('solana:signAndSendTransaction', {
            tx: b64(i.transaction),
            chain: i.chain,
          });
          out.push({ signature: fromB58(r.signature) });
        }
        return out;
      },
    },
    'solana:signMessage': {
      version: '1.0.0',
      async signMessage(...inputs: { account: Account; message: Uint8Array }[]) {
        const out = [];
        for (const i of inputs) {
          check(i);
          const r = await request('solana:signMessage', { message: b64(i.message) });
          out.push({ signedMessage: i.message, signature: fromB64(r.signature) });
        }
        return out;
      },
    },
  },
};

// Wallet Standard registration protocol (same as @wallet-standard/wallet registerWallet).
function register() {
  const cb = ({ register }: { register(w: unknown): void }) => register(wallet);
  try {
    window.dispatchEvent(
      new (class extends Event {
        detail = cb;
        constructor() {
          super('wallet-standard:register-wallet', {
            bubbles: false,
            cancelable: false,
            composed: false,
          });
        }
      })()
    );
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('wallet-standard:register-wallet event could not be dispatched', e);
  }
  try {
    window.addEventListener('wallet-standard:app-ready', ({ detail: api }: any) => cb(api));
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('wallet-standard:app-ready listener could not be added', e);
  }
}
register();

// restore trusted sessions silently
void request('accounts')
  .then(r => {
    if (r?.solanaChain) solChain = r.solanaChain;
    if (r?.address) setSol(r.address);
  })
  .catch(() => {});
void request<string[]>('eth_accounts')
  .then(a => setEvm(a[0] ?? null))
  .catch(() => {});
