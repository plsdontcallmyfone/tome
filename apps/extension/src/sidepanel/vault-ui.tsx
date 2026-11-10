// Settings > Trading keys: the vault on this device. Create it, unlock it, import and forget keys, lock it.
import { type FormEvent, useState } from 'react';

import { VaultError } from '@tome/vault';
import { useVault } from '@tome/vault/react';

import { KIND_WORDS, type KeyKind, NETWORKS, short, vault } from './vault';

const say = (e: unknown) =>
  e instanceof VaultError ? e.message : ((e as Error)?.message ?? 'Something went wrong.');
const IDLE = [5, 15, 30, 60, 240];

export function KeysSection() {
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
  if (!st) return null;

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
        Keys stay in this browser, encrypted with your password. tome&apos;s server never receives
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
                {KIND_WORDS[k.kind]}, {k.network.split(':')[1] ?? k.network}, {short(k.address)}
              </span>
            </span>
            {st.unlocked && (
              <Forget onForget={() => run(() => vault.forget(k.id))} disabled={busy} />
            )}
          </div>
        ))}
      {st.exists && st.keys.length === 0 && (
        <div className="set-row muted small">
          No keys yet. The safest one to add is a Hyperliquid API key (on Hyperliquid: More, then
          API): it can trade but cannot withdraw.
        </div>
      )}

      {st.unlocked && <Import busy={busy} onImport={input => run(() => vault.importKey(input))} />}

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
  const [network, setNetwork] = useState(NETWORKS.hl_api[0].id);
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
          setNetwork(NETWORKS[k][0].id);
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
        and leverage changes; it refuses transfers and withdrawals. Test networks only for now.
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
