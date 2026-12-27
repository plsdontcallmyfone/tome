// The key vault's screens and its link to tome, shared by the extension panel and the web app.
// The host passes its vault, where it lives, and its `api` function (so this package needs no HTTP client).
// Classes used (set, set-h, set-row, set-form, chip, btn, input, ell) come from @tome/ui-chat/styles.css.
import { type FormEvent, useCallback, useEffect, useState } from 'react';

import { VaultError } from './errors';
import { isMnemonic } from './mnemonic';
import { importPhrase } from './phrase-import';
import { useVault } from './react';
import type { Vault, VaultStatus } from './vault';
import {
  broadcastWithdrawal,
  checkDestination,
  maxWithdrawal,
  quoteWithdrawal,
  quoteHlDeposit,
  assertCctpPlanMatches,
  waitForEvmReceipt,
  type HlDepositQuote,
  type WithdrawEvmChain,
  type WalletConfig,
  type WithdrawAsset,
  type WithdrawChain,
  type WithdrawQuote,
  type WithdrawRequest,
  type WithdrawResult,
} from './withdraw';

/**
 * What the Withdraw and Deposit sheets (@tome/ui-chat WithdrawBackend) call. Built by createVaultUi; everything runs
 * on this device and talks to the venue directly. tome's server is asked only for the public settings.
 */
export interface VaultWithdrawer {
  /** The public settings (RPC addresses, USDC addresses, Bridge2, fee, minimum), GET /api/wallet-config. */
  config(): Promise<WalletConfig>;
  /** Can this device withdraw from `from` on `chain`? Says why not (no key here, an API wallet). */
  canWithdraw(chain: WithdrawChain, from: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** The most that can leave, read from the chain now (after the fee when it is paid in the same asset). */
  max(p: { chain: WithdrawChain; asset: WithdrawAsset; from: string }): Promise<string>;
  /** Review: what will be signed, the fee and what arrives. Signs nothing. */
  quote(req: WithdrawRequest): Promise<WithdrawQuote>;
  /** Builds a fresh plan, asks the vault to sign it with `password`, sends it to the venue. */
  send(req: WithdrawRequest, password: string): Promise<WithdrawResult & { quote: WithdrawQuote }>;
  /** Which chains a USDC move to Hyperliquid can start from now: every chain with cctp settings, or Arbitrum on Bridge2. */
  moveChains(): Promise<WithdrawEvmChain[]>;
  /** What a move costs and how long it takes (fee, network fee, ETA, whether an approval comes first). Signs nothing. */
  quoteMove(p: { chain?: WithdrawEvmChain; from: string; amount: string }): Promise<HlDepositQuote>;
  /** USDC on `chain` (default Arbitrum) to the same address on Hyperliquid: Circle CCTP (hl.deposit_route 'cctp',
   *  approve if needed, then the burn) or the legacy Bridge2 transfer ('bridge2', Arbitrum only). */
  moveToHyperliquid(p: { chain?: WithdrawEvmChain; from: string; amount: string; password: string }): Promise<WithdrawResult & { quote: WithdrawQuote; approval?: WithdrawResult }>;
  /** Is a typed address valid on this chain (EVM checksum, Solana 32 bytes)? Hyperliquid withdraws to an Arbitrum address. */
  checkDestination(chain: WithdrawChain, to: string): { ok: true } | { ok: false; reason: string };
}

type Api = <T = any>(path: string, opts?: { body?: unknown }) => Promise<T>;

/** What a trade card needs to sign on this device (the shape of TradeSigner in @tome/ui-chat). */
export interface VaultSigner {
  ready: boolean;
  lockedReason?: string;
  holds: (keyAddress: string) => boolean;
  sign: (sign: any) => Promise<Record<string, unknown>>;
}

export const KIND_WORDS = {
  hl_api: 'Hyperliquid API key',
  evm_pk: 'EVM private key',
  sol_pk: 'Solana private key',
} as const;
export type KeyKind = keyof typeof KIND_WORDS;

/** Networks a key of each kind can be imported for. Live = mainnet (owner 2026-12-25): every one is real money. */
export const NETWORKS: Record<KeyKind, { id: string; label: string }[]> = {
  hl_api: [{ id: 'hyperliquid:mainnet', label: 'Hyperliquid' }],
  evm_pk: [
    { id: 'hyperliquid:mainnet', label: 'Hyperliquid' },
    { id: 'evm:arbitrum', label: 'Arbitrum' },
    { id: 'evm:base', label: 'Base' },
    { id: 'evm:ethereum', label: 'Ethereum' },
  ],
  sol_pk: [{ id: 'solana:mainnet', label: 'Solana' }],
};

/** True when a vault key is on a network tome trades live on today (the networks above). */
export const isLiveNetwork = (network: string) =>
  Object.values(NETWORKS).some(list => list.some(n => n.id === network));

/** "evm:base" -> "Base", "solana:devnet" -> "Solana devnet": the words people see for a key's network. */
export function networkWords(network: string): string {
  for (const list of Object.values(NETWORKS)) for (const n of list) if (n.id === network) return n.label;
  const [venue, net] = network.split(':');
  const old: Record<string, string> = {
    'hyperliquid:testnet': 'Hyperliquid testnet',
    'solana:devnet': 'Solana devnet',
    'evm:sepolia': 'Sepolia testnet',
    'evm:base-sepolia': 'Base Sepolia testnet',
  };
  return old[network] ?? (net ? `${venue} ${net}` : network);
}

export const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);

export interface Registered {
  id: string;
  kind: KeyKind;
  network: string;
  address: string;
  enabled: boolean;
}
const say = (e: unknown) =>
  e instanceof VaultError ? e.message : ((e as Error)?.message ?? 'Something went wrong.');
const IDLE = [5, 15, 30, 60, 240];

function Create({ busy, onCreate }: { busy: boolean; onCreate(pw: string): void }) {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const ok = a.length >= 10 && a === b;
  return (
    <form
      className="set-form"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (ok) onCreate(a);
      }}
    >
      <input
        className="input"
        type="password"
        autoComplete="new-password"
        placeholder="Vault password, 10 characters or more"
        aria-label="Vault password"
        value={a}
        onChange={e => setA(e.target.value)}
      />
      <input
        className="input"
        type="password"
        autoComplete="new-password"
        placeholder="Same password again"
        aria-label="Vault password again"
        value={b}
        onChange={e => setB(e.target.value)}
      />
      <p className="muted small" style={{ margin: 0 }}>
        There is no reset. If you lose this password you import your keys again.
      </p>
      <button className="btn primary" disabled={!ok || busy}>
        Create the vault
      </button>
    </form>
  );
}

function Unlock({ busy, onUnlock }: { busy: boolean; onUnlock(pw: string): void }) {
  const [pw, setPw] = useState('');
  return (
    <form
      className="set-row"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (pw) onUnlock(pw);
        setPw('');
      }}
    >
      <input
        className="input grow"
        type="password"
        autoComplete="current-password"
        placeholder="Vault password"
        aria-label="Vault password"
        value={pw}
        onChange={e => setPw(e.target.value)}
      />
      <button className="btn primary small" disabled={!pw || busy}>
        Unlock
      </button>
    </form>
  );
}

function Forget({ onForget, disabled }: { onForget(): void; disabled: boolean }) {
  const [sure, setSure] = useState(false);
  return sure ? (
    <>
      <button className="btn small danger" disabled={disabled} onClick={onForget}>
        Forget it
      </button>
      <button className="btn small" onClick={() => setSure(false)}>
        Keep
      </button>
    </>
  ) : (
    <button className="btn small" onClick={() => setSure(true)}>
      Forget
    </button>
  );
}

/** The recovery phrase from sign-up (or any 12 or 24 words): adds its EVM and Solana keys for every venue. */
function FromPhrase({
  busy,
  onPhrase,
  label = 'Add from a recovery phrase',
  primary = false,
}: {
  busy: boolean;
  onPhrase(phrase: string): void;
  label?: string;
  primary?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [phrase, setPhrase] = useState('');
  if (!open)
    return (
      <button className={primary ? 'btn primary' : 'btn'} onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  const ready = isMnemonic(phrase);
  return (
    <form
      className="set-form"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!ready) return;
        onPhrase(phrase);
        setPhrase('');
        setOpen(false);
      }}
    >
      <textarea
        className="input"
        aria-label="Recovery phrase"
        placeholder="Your 12 or 24 words"
        rows={3}
        value={phrase}
        autoComplete="off"
        spellCheck={false}
        onChange={e => setPhrase(e.target.value)}
      />
      <p className="muted small" style={{ margin: 0 }}>
        Adds the phrase&apos;s keys for Hyperliquid, Solana, Arbitrum, Base and Ethereum and connects them to tome.
        These trade real money, and only after you approve each trade here. The words are not kept.
      </p>
      <div className="row">
        <button className="btn primary" disabled={!ready || busy}>
          Add keys
        </button>
        <button type="button" className="btn" onClick={() => { setPhrase(''); setOpen(false); }}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Import({
  busy,
  onImport,
}: {
  busy: boolean;
  onImport(input: {
    kind: KeyKind;
    secret: string;
    label: string;
    network: string;
    mainAddress?: string;
  }): void;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<KeyKind>('hl_api');
  const [network, setNetwork] = useState(NETWORKS.hl_api[0]!.id);
  const [label, setLabel] = useState('');
  const [secret, setSecret] = useState('');
  const [main, setMain] = useState('');
  if (!open)
    return (
      <button className="btn" onClick={() => setOpen(true)}>
        Import a key
      </button>
    );
  const ready =
    label.trim() && secret.trim() && (kind !== 'hl_api' || /^0x[0-9a-fA-F]{40}$/.test(main));
  return (
    <form
      className="set-form"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!ready) return;
        onImport({
          kind,
          network,
          label: label.trim(),
          secret: secret.trim(),
          ...(kind === 'hl_api' ? { mainAddress: main } : {}),
        });
        setSecret('');
        setOpen(false);
      }}
    >
      <select
        className="input"
        aria-label="Kind of key"
        value={kind}
        onChange={e => {
          const k = e.target.value as KeyKind;
          setKind(k);
          setNetwork(NETWORKS[k][0]!.id);
        }}
      >
        {(Object.keys(KIND_WORDS) as KeyKind[]).map(k => (
          <option key={k} value={k}>
            {KIND_WORDS[k]}
          </option>
        ))}
      </select>
      <select
        className="input"
        aria-label="Network"
        value={network}
        onChange={e => setNetwork(e.target.value)}
      >
        {NETWORKS[kind].map(n => (
          <option key={n.id} value={n.id}>
            {n.label}
          </option>
        ))}
      </select>
      <input
        className="input"
        placeholder="A name for this key"
        aria-label="Key name"
        value={label}
        maxLength={40}
        onChange={e => setLabel(e.target.value)}
      />
      {kind === 'hl_api' && (
        <input
          className="input"
          placeholder="Your Hyperliquid account address (0x...)"
          aria-label="Hyperliquid account address"
          value={main}
          onChange={e => setMain(e.target.value.trim())}
        />
      )}
      <input
        className="input"
        type="password"
        autoComplete="off"
        placeholder={kind === 'sol_pk' ? 'Secret key (base58)' : 'Private key (64 hex characters)'}
        aria-label="Private key"
        value={secret}
        onChange={e => setSecret(e.target.value)}
      />
      <p className="muted small" style={{ margin: 0 }}>
        Encrypted here and never sent anywhere. tome can only ask this vault to sign orders, cancels
        and leverage changes; it refuses transfers and withdrawals. Live trades use real money.
      </p>
      <div className="row">
        <button className="btn primary" disabled={!ready || busy}>
          Import
        </button>
        <button type="button" className="btn" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** The vault screens and helpers for one host: `location` says where this vault lives. */
/** hl.deposit_route, with a server that has no cctp settings yet falling back to Bridge2. */
function routeOf(cfg: WalletConfig): 'cctp' | 'bridge2' {
  return cfg.hyperliquid.depositRoute === 'bridge2' || !cfg.cctp ? 'bridge2' : 'cctp';
}

/** The vault key that withdraws from `from` on `chain`: a full key of that network, never an API wallet. */
export function keyForWithdraw(st: VaultStatus | null, chain: WithdrawChain, from: string): { id: string } | { reason: string } {
  const keys = st?.keys ?? [];
  const sameA = (a: string, b: string) => (chain === 'solana' ? a === b : a.toLowerCase() === b.toLowerCase());
  const network = chain === 'hyperliquid' ? 'hyperliquid:mainnet' : chain === 'solana' ? 'solana:mainnet' : `evm:${chain}`;
  const kind = chain === 'solana' ? 'sol_pk' : 'evm_pk';
  const k = keys.find(x => x.kind === kind && x.network === network && sameA(x.address, from));
  if (k) return { id: k.id };
  if (chain === 'hyperliquid' && keys.some(x => x.kind === 'hl_api' && (sameA(x.address, from) || sameA(x.mainAddress ?? '', from))))
    return { reason: 'This Hyperliquid account trades here through an API wallet, which cannot withdraw. Withdraw on Hyperliquid with the main wallet.' };
  if (!st?.exists) return { reason: 'This device has no key vault. Withdraw from the device that holds this wallet.' };
  return { reason: 'This device does not hold the key for this wallet. Withdraw from the device that holds it.' };
}

export function createVaultUi({ vault, api, location }: { vault: Vault; api: Api; location: 'extension' | 'web' }) {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

  async function registered(): Promise<Registered[]> {
    return (await api<{ keys: Registered[] }>('/api/keys/trading')).keys;
  }

  /** Prove to tome that this vault holds the key (it signs a one-time text) and switch the signer on. */
  async function register(keyId: string): Promise<void> {
    const st = await vault.status();
    const k = st.keys.find(x => x.id === keyId);
    if (!k) throw new Error('That key is not in this vault.');
    const { challenge } = await api<{ challenge: string }>('/api/keys/trading/challenge');
    const proof = await vault.signChallenge({ keyId, challenge });
    const { key } = await api<{ key: { id: string } }>('/api/keys/trading', {
      body: {
        kind: k.kind,
        label: k.label,
        network: k.network,
        address: k.address,
        ...(k.mainAddress ? { mainAddress: k.mainAddress } : {}),
        location,
        proof,
        challenge,
      },
    });
    await api(`/api/keys/trading/${key.id}/toggle`, { body: { enabled: true } });
  }

  /** Take the address off tome's list (the key itself is forgotten locally by the vault). */
  async function unregister(address: string): Promise<void> {
    for (const r of await registered())
      if (same(r.address, address)) await api(`/api/keys/trading/${r.id}/remove`, { body: {} });
  }

  /** What the trade cards use to sign on this device. */
  function signerFor(st: VaultStatus | null): VaultSigner {
    const keys = st?.keys ?? [];
    const find = (addr: string) => keys.find(k => same(k.address, addr));
    return {
      ready: Boolean(st?.unlocked && keys.length > 0),
      lockedReason: !st?.exists
        ? 'Add a trading key in Settings to approve live trades'
        : !st.unlocked
          ? 'Unlock your key vault in Settings to approve'
          : keys.length === 0
            ? 'Add a trading key in Settings to approve live trades'
            : undefined,
      holds: addr => Boolean(find(addr)),
      sign: async (sign: any) => {
        const k = find(String(sign.keyAddress));
        if (!k) throw new Error('This device does not hold the key for this trade.');
        if (sign.venue === 'solana') {
          // the key of this trade's network: a devnet key with the same address never signs a mainnet swap
          const net = String(sign.network ?? 'mainnet');
          const sk = keys.find(x => x.kind === 'sol_pk' && x.network === `solana:${net}` && same(x.address, String(sign.keyAddress)));
          if (!sk) throw new Error(`This device does not hold a Solana ${net} key for this trade.`);
          return {
            signedTxBase64: await vault.signSolanaTx({ keyId: sk.id, txBase64: sign.txBase64, network: net }),
          };
        }
        if (sign.venue === 'evm') {
          // the same address may sit in the vault for several networks: take the EVM key of this trade's network
          const ek = keys.find(x => x.kind === 'evm_pk' && x.network === `evm:${String(sign.network)}` && same(x.address, String(sign.keyAddress)));
          if (!ek) throw new Error('This device does not hold the key for this trade.');
          return { signedTxs: await vault.signEvmTx({ keyId: ek.id, network: String(sign.network), txs: sign.txs }) };
        }
        // every venue says which signer it needs; one this device does not know is refused, never signed as another
        if (sign.venue !== 'hyperliquid') throw new Error(`This version cannot sign ${String(sign.venue)} trades yet. Update tome.`);
        // the key added for this order's Hyperliquid network (the same address may sit here for several networks)
        const hk =
          keys.find(x => (x.kind === 'hl_api' || x.kind === 'evm_pk') && x.network === `hyperliquid:${String(sign.network)}` && same(x.address, String(sign.keyAddress))) ?? k;
        const one = (x: { action: any; nonce: number }) =>
          vault.signHlAction({
            keyId: hk.id,
            action: x.action,
            nonce: x.nonce,
            network: sign.network,
          });
        const pre = sign.pre ? await Promise.all(sign.pre.map(one)) : undefined;
        const signature = await one(sign);
        const post = sign.post ? await Promise.all(sign.post.map(one)) : undefined;
        return { signature, ...(pre ? { pre } : {}), ...(post ? { post } : {}) };
      },
    };
  }

  let walletConfig: Promise<WalletConfig> | null = null;
  const withdrawer: VaultWithdrawer = {
    checkDestination: (chain, to) => checkDestination(chain === 'hyperliquid' ? 'arbitrum' : chain, to),
    config() {
      const p = (walletConfig ??= api<WalletConfig>('/api/wallet-config'));
      p.catch(() => { walletConfig = null; });
      return p;
    },
    async canWithdraw(chain, from) {
      const st = await vault.status();
      const r = keyForWithdraw(st, chain, from);
      return 'reason' in r ? { ok: false, reason: r.reason } : { ok: true };
    },
    async max(p) {
      return maxWithdrawal(p, await withdrawer.config());
    },
    async quote(req) {
      return quoteWithdrawal(req, await withdrawer.config());
    },
    async send(req, password) {
      const cfg = await withdrawer.config();
      const st = await vault.status();
      const k = keyForWithdraw(st, req.chain, req.from);
      if ('reason' in k) throw new Error(k.reason);
      // a fresh plan at the moment of sending (nonce, gas, blockhash), never the one from the review screen
      const quote = await quoteWithdrawal(req, cfg);
      const signed = await vault.signWithdrawal({ keyId: k.id, password, plan: quote.plan });
      const result = await broadcastWithdrawal(signed, cfg);
      return { ...result, quote };
    },
    async moveChains() {
      const cfg = await withdrawer.config();
      if (routeOf(cfg) === 'bridge2') return ['arbitrum'];
      return (['arbitrum', 'base', 'ethereum'] as const).filter(c => !!cfg.cctp?.chains?.[c]);
    },
    async quoteMove({ chain = 'arbitrum', from, amount }) {
      const cfg = await withdrawer.config();
      if (routeOf(cfg) === 'bridge2') {
        if (chain !== 'arbitrum') throw new Error('Moves to Hyperliquid go from Arbitrum only right now.');
        const q = await quoteWithdrawal({ chain: 'arbitrum', asset: 'USDC', from, to: cfg.hyperliquid.bridge2, amount, purpose: 'hl_deposit' }, cfg);
        return { ...q, route: 'bridge2', step: 'transfer', etaSecs: null };
      }
      return quoteHlDeposit({ chain, from, amount }, cfg);
    },
    async moveToHyperliquid({ chain = 'arbitrum', from, amount, password }) {
      const cfg = await withdrawer.config();
      if (routeOf(cfg) === 'bridge2') {
        if (chain !== 'arbitrum') throw new Error('Moves to Hyperliquid go from Arbitrum only right now.');
        return withdrawer.send({ chain: 'arbitrum', asset: 'USDC', from, to: cfg.hyperliquid.bridge2, amount, purpose: 'hl_deposit' }, password);
      }
      const st = await vault.status();
      const k = keyForWithdraw(st, chain, from);
      if ('reason' in k) throw new Error(k.reason);
      // step 1, only when the allowance is short: approve exactly the amount, wait until it is mined
      let quote = await quoteHlDeposit({ chain, from, amount }, cfg);
      let approval: WithdrawResult | undefined;
      if (quote.plan.kind === 'evm_approve') {
        assertCctpPlanMatches(quote.plan, cfg);
        const signed = await vault.signWithdrawal({ keyId: k.id, password, plan: quote.plan });
        approval = await broadcastWithdrawal(signed, cfg);
        if (signed.kind === 'evm') await waitForEvmReceipt(signed.rpc, signed.hash);
        quote = await quoteHlDeposit({ chain, from, amount }, cfg);
        if (quote.plan.kind !== 'evm_cctp_burn') throw new Error('The approval has not shown up on chain yet. Try the move again in a minute.');
      }
      // step 2: the CCTP burn, credited to this same address on Hyperliquid
      assertCctpPlanMatches(quote.plan, cfg);
      const signed = await vault.signWithdrawal({ keyId: k.id, password, plan: quote.plan });
      const result = await broadcastWithdrawal(signed, cfg);
      return { ...result, quote, ...(approval ? { approval } : {}) };
    },
  };

  function KeysSection() {
    const st = useVault(vault);
    const [err, setErr] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const run = async (job: () => Promise<unknown>) => {
      setErr(null);
      setBusy(true);
      try {
        await job();
      } catch (e) {
        setErr(say(e));
      } finally {
        setBusy(false);
      }
    };
    // which of this vault's addresses tome knows it may ask to sign
    const [known, setKnown] = useState<Registered[] | null>(null);
    const reload = useCallback(() => {
      registered()
        .then(setKnown)
        .catch(() => setKnown(null));
    }, []);
    useEffect(reload, [reload, st?.keys.length]);
    // per network: the same address may be connected on a testnet and not yet on mainnet
    const isKnown = (address: string, network: string) =>
      known?.some(r => r.address.toLowerCase() === address.toLowerCase() && r.network === network && r.enabled) ?? null;
    if (!st) return null;
    // keys from before live moved to mainnet (testnet or devnet only): offer the phrase again for mainnet keys
    const onlyTestnet = st.unlocked && st.keys.length > 0 && !st.keys.some(k => isLiveNetwork(k.network));
    const addFromPhrase = (phrase: string) =>
      run(async () => {
        const { ids } = await importPhrase(vault, phrase);
        const have = await registered();
        const now = (await vault.status()).keys;
        const done = (id: string) => {
          const k = now.find(x => x.id === id);
          return !!k && have.some(r => r.address.toLowerCase() === k.address.toLowerCase() && r.network === k.network);
        };
        for (const id of ids) if (!done(id)) await register(id).catch(() => {});
        reload();
      });

    return (
      <section className="set">
        <div className="set-h">
          Trading keys
          {st.exists && (
            <span className={`chip ${st.unlocked ? 'good' : ''}`} style={{ marginLeft: 8 }}>
              {st.unlocked ? 'Unlocked' : 'Locked'}
            </span>
          )}
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          Keys stay in this {location === 'extension' ? 'extension' : 'browser'}, encrypted with your password. tome&apos;s server never receives
          one: it prepares an order and this vault signs it when you approve.
        </p>

        {!st.exists && <Create busy={busy} onCreate={pw => run(() => vault.create(pw))} />}

        {st.exists && !st.unlocked && (
          <Unlock busy={busy} onUnlock={pw => run(() => vault.unlock(pw))} />
        )}

        {st.exists &&
          st.keys.map(k => (
            <div key={k.id} className="set-row">
              <span className="grow" style={{ minWidth: 0 }}>
                <span className="ell" style={{ display: 'block', fontWeight: 500 }}>
                  {k.label}
                </span>
                <span className="faint small num">
                  {KIND_WORDS[k.kind]}, {k.kind === 'hl_api' ? (k.network.split(':')[1] ?? k.network) : networkWords(k.network)}, {short(k.address)}
                </span>
              </span>
              {st.unlocked && isKnown(k.address, k.network) === false && (
                <button
                  className="btn small primary"
                  disabled={busy}
                  title="Show tome that this device holds the key, so it can ask it to sign"
                  onClick={() => run(() => register(k.id).then(reload))}
                >
                  Connect
                </button>
              )}
              {isKnown(k.address, k.network) && <span className="chip good">Connected</span>}
              {st.unlocked && (
                <Forget
                  disabled={busy}
                  onForget={() =>
                    run(async () => {
                      await unregister(k.address).catch(() => {});
                      await vault.forget(k.id);
                      reload();
                    })
                  }
                />
              )}
            </div>
          ))}
        {st.exists && st.keys.length === 0 && (
          <div className="set-row muted small">
            No keys yet. The safest one to add is a Hyperliquid API key (on Hyperliquid: More, then
            API): it can trade but cannot withdraw.
          </div>
        )}

        {onlyTestnet && (
          <div className="set-form">
            <p className="small" style={{ margin: 0 }}>
              Live trades now go to mainnet with real money. The keys here are for test networks, which tome no
              longer trades live. Add mainnet keys from your recovery phrase to keep trading live.
            </p>
            <FromPhrase busy={busy} primary label="Add mainnet keys from your recovery phrase" onPhrase={addFromPhrase} />
          </div>
        )}
        {st.unlocked && !onlyTestnet && <FromPhrase busy={busy} onPhrase={addFromPhrase} />}

        {st.unlocked && (
          <Import
            busy={busy}
            onImport={input =>
              run(async () => {
                const k = await vault.importKey(input);
                // the key is safe in the vault either way; connecting it to tome can be retried from its row
                await register(k.id).finally(reload);
              })
            }
          />
        )}

        {st.unlocked && (
          <div className="set-row">
            <label className="grow" htmlFor="idle">
              Lock after
            </label>
            <select
              id="idle"
              className="input"
              value={st.idleMinutes}
              onChange={e => run(() => vault.setIdleMinutes(Number(e.target.value)))}
            >
              {IDLE.map(m => (
                <option key={m} value={m}>
                  {m < 60 ? `${m} minutes idle` : `${m / 60} ${m === 60 ? 'hour' : 'hours'} idle`}
                </option>
              ))}
            </select>
            <button className="btn small" onClick={() => vault.lock()}>
              Lock now
            </button>
          </div>
        )}
        {err && (
          <p className="err" role="alert" style={{ margin: 0 }}>
            {err}
          </p>
        )}
      </section>
    );
  }


  return { KeysSection, signerFor, register, unregister, registered, withdrawer };
}
