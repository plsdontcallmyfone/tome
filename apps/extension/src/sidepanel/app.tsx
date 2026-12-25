// The side panel: tome's chat next to the page you are on (it can read and use the page once you allow
// the site), and the list of sites tome may use. Signed out, the opening screen has the whole panel.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  CashPill,
  Composer,
  Hello,
  Logo,
  PixelField,
  SignerContext,
  Thread,
  TomeFace,
  api,
  configure,
  setDevUser,
  setTokenGetter,
  useChat,
  usePracticeBalance,
  useTradeMode,
} from '@tome/ui-chat';
import { useVault } from '@tome/vault/react';

import { type CollectState, useCollect } from './collect';
import {
  CONNECT_POLL_MS,
  type PendingConnect,
  claimConnect,
  clearConnect,
  connectExpired,
  connectUrl,
  pendingConnect,
  startConnect,
} from './connect';
import { glowOffAll, glowRunEnded, glowWatch } from './glow';
import { LimitsSection } from './limits-ui';
import { PendingTrades } from './pending';
import {
  API_BASE,
  BUILD_API,
  SERVER_SOURCE,
  type Session,
  WEB_BASE,
  checkServer,
  devUserName,
  loadSession,
  parseServer,
  resolveServer,
  setDevUserName,
  setServer,
  signInWithKey,
  signOut,
  tokenRejected,
} from './session';
import {
  type SiteGrant,
  grants,
  revokeSeeTabs,
  revokeSite,
  seeTabsGrant,
  tidyHostAccess,
} from './sites';
import { runBrowserTool, targetTab } from './tools';
import { KeysSection, signerFor, vault } from './vault';

type View = 'chat' | 'settings';
const CHAT_KEY = 'tome:panel-chat';

/** The first starter names the page tome sees; the others are the same everywhere. */
const pageStarter = (tab: SeenTab | null) =>
  tab?.host
    ? `What is ${tab.host} saying here, and is there a trade in it?`
    : 'What is this page saying, and is there a trade in it?';
const EXAMPLES = [
  'What are prediction markets saying about the next Fed decision?',
  'Turn what I selected into an idea and save it',
  'What is the fastest way to trade what this page is about?',
];

export function App() {
  const [view, setView] = useState<View>('chat');
  const [ready, setReady] = useState(false);
  const [devAuth, setDevAuth] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [dev, setDev] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  // the open chat lives here so the chats drawer and the New chat button can change it
  const [chatId, setChatId] = useState<string | null>(null);
  const [chatKey, setChatKey] = useState(0);
  const [chatLoaded, setChatLoaded] = useState(false);
  useEffect(() => {
    chrome.storage.session
      .get(CHAT_KEY)
      .then(r => setChatId((r[CHAT_KEY] as string | undefined) ?? null))
      .catch(() => {})
      .finally(() => setChatLoaded(true));
  }, []);
  const pickChat = useCallback((id: string | null) => {
    if (id) void chrome.storage.session.set({ [CHAT_KEY]: id });
    else void chrome.storage.session.remove(CHAT_KEY);
    setChatId(id);
    setChatKey(k => k + 1); // a fresh chat view: nothing of the previous thread stays
    setView('chat');
  }, []);

  const out = useCallback(async () => {
    await signOut();
    setDevUser(null);
    setSession(null);
    setDev(null);
    setView('chat');
  }, []);
  // a token the API no longer accepts (revoked on the Keys page) drops back to the opening screen
  const verify = useCallback(async () => {
    const s = await loadSession();
    if (s && (await tokenRejected(API_BASE, s.token))) await out();
  }, [out]);

  useEffect(() => {
    (async () => {
      await resolveServer();
      // Chrome access left over from an "Allow for now" in a panel that has closed is given back
      void tidyHostAccess();
      configure({ apiBase: API_BASE, webBase: WEB_BASE });
      setTokenGetter(async () => (await loadSession())?.token ?? null);
      const [s, d] = await Promise.all([loadSession(), devUserName()]);
      setSession(s);
      setDev(d);
      setDevUser(d);
      try {
        setDevAuth(Boolean((await (await fetch(`${API_BASE}/api/health`)).json()).devAuth));
      } catch {
        /* API down: the chat says so on send */
      }
      await verify();
      setReady(true);
    })().catch(() => setReady(true));
  }, [verify]);
  useEffect(() => {
    const seen = () => {
      if (document.visibilityState === 'visible') void verify();
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [verify]);

  const signedIn = Boolean(session || dev);
  // the practice USDC cash for the header, read again on fills, closes, resets and when the panel shows
  const { balance } = usePracticeBalance(ready && signedIn);
  // live by default: the live wallets' total when a wallet is on (hidden when it cannot be read), else practice cash
  const { view: tradeMode } = useTradeMode(ready && signedIn);
  // live trades are signed here, by the vault on this device; the cards get it through SignerContext
  const vaultState = useVault(vault);
  const signer = useMemo(() => signerFor(vaultState), [vaultState]);
  // the glow says tome is on and watching: it follows the tab tome sees while the panel is signed in,
  // and goes out (white, red) on sign-out; closing the panel does the same through the worker
  const tab = useSeenTab(ready && signedIn);
  const tabId = tab?.id ?? null;
  useEffect(() => {
    if (!ready) return;
    if (signedIn) void glowWatch(tabId);
    else void glowOffAll();
  }, [ready, signedIn, tabId]);
  // the incentives program: collects only on allowed sites, only while Teach tome is on (collect.ts)
  const collect = useCollect(ready && signedIn, tab);

  return (
    <SignerContext.Provider value={signer}>
      <div className="panel">
        {/* signed out, the opening screen has the whole panel */}
        <header className="panel-h" hidden={ready && !signedIn}>
          {view === 'settings' ? (
            <>
              <button
                className="icon-btn"
                aria-label="Back to chat"
                onClick={() => setView('chat')}
              >
                <BackIcon />
              </button>
              <span className="panel-t">Settings</span>
            </>
          ) : (
            <>
              <button className="icon-btn" aria-label="Chats" onClick={() => setDrawer(true)}>
                <PanelIcon />
              </button>
              <span className="brand">
                <CashPill balance={balance} view={tradeMode} />
              </span>
              <a
                className="icon-btn"
                aria-label="Open the tome web app"
                title="Open the tome web app"
                href={`${WEB_BASE}/chat`}
                target="_blank"
                rel="noreferrer"
              >
                <HomeIcon />
              </a>
              <button className="icon-btn" aria-label="New chat" onClick={() => pickChat(null)}>
                <PenIcon />
              </button>
              <button
                className="icon-btn"
                aria-label="Settings"
                onClick={() => setView('settings')}
              >
                <GearIcon />
              </button>
            </>
          )}
        </header>
        {drawer && signedIn && (
          <Chats
            current={chatId}
            onPick={id => {
              pickChat(id);
              setDrawer(false);
            }}
            onClose={() => setDrawer(false)}
          />
        )}
        <main className="panel-b">
          {!ready ? null : !signedIn ? (
            <SignIn
              api={API_BASE}
              devAuth={devAuth}
              onSession={setSession}
              onDev={async n => {
                await setDevUserName(n);
                setDevUser(n);
                setDev(n);
              }}
            />
          ) : view === 'chat' ? (
            chatLoaded && (
              <>
                <PendingTrades />
                <ChatView
                  key={chatKey}
                  tab={tab}
                  collect={collect.state}
                  siteAllowed={collect.siteAllowed}
                  onPause={collect.pause}
                  chatId={chatId}
                  onChatId={id => {
                    setChatId(id);
                    void chrome.storage.session.set({ [CHAT_KEY]: id });
                  }}
                  onRunEnd={verify}
                />
              </>
            )
          ) : (
            <Settings who={session?.who || dev} onSignOut={out} />
          )}
        </main>
      </div>
    </SignerContext.Provider>
  );
}

interface SeenTab {
  id: number;
  title: string;
  host: string;
  origin: string | null;
}

/** The web tab tome sees (the one the user is looking at), kept current as tabs change. */
function useSeenTab(on: boolean): SeenTab | null {
  const [tab, setTab] = useState<SeenTab | null>(null);
  useEffect(() => {
    if (!on) {
      setTab(null);
      return;
    }
    let live = true;
    const refresh = () => {
      targetTab()
        .then(t => {
          const u = new URL(t.url!);
          if (live) setTab({ id: t.id, title: t.title ?? '', host: u.host, origin: u.origin });
        })
        .catch(() => live && setTab(null));
    };
    refresh();
    const u = (_: number, info: chrome.tabs.TabChangeInfo) => {
      if (info.status === 'complete' || info.title) refresh();
    };
    chrome.tabs.onActivated.addListener(refresh);
    chrome.tabs.onUpdated.addListener(u);
    chrome.tabs.onRemoved.addListener(refresh);
    chrome.windows?.onFocusChanged?.addListener(refresh);
    return () => {
      live = false;
      chrome.tabs.onActivated.removeListener(refresh);
      chrome.tabs.onUpdated.removeListener(u);
      chrome.tabs.onRemoved.removeListener(refresh);
      chrome.windows?.onFocusChanged?.removeListener(refresh);
    };
  }, [on]);
  return tab;
}

function ChatView({
  tab,
  collect,
  siteAllowed,
  onPause,
  chatId,
  onChatId,
  onRunEnd,
}: {
  tab: SeenTab | null;
  collect: CollectState;
  siteAllowed: boolean;
  onPause(on: boolean): void;
  chatId: string | null;
  onChatId(id: string): void;
  onRunEnd(): void;
}) {
  const chat = useChat({ chatId, onChatId, runTool: runBrowserTool });
  // each run gives the page one short green pulse when tome first touches it
  useEffect(() => {
    if (!chat.busy) glowRunEnded();
  }, [chat.busy]);
  // a run that just ended may have failed on a revoked token: check it
  const ran = useRef(false);
  useEffect(() => {
    if (chat.busy) ran.current = true;
    else if (ran.current) {
      ran.current = false;
      onRunEnd();
    }
  }, [chat.busy, onRunEnd]);
  const sees = tab ? (
    <div className="sees">
      {/* green: a site the user allowed, which tome watches; grey: tome knows the page but may not read it */}
      <span
        className={siteAllowed ? 'dot' : 'dot off'}
        aria-hidden
        title={siteAllowed ? undefined : 'Not allowed yet: tome asks before it reads this site'}
      />
      <span className="what">
        Sees <b>{tab.title || tab.host}</b>
        <span className="faint"> {tab.host}</span>
      </span>
      <button
        className="btn small"
        disabled={chat.busy}
        title="tome's cursors visit the links on this page and read what is behind them"
        onClick={() =>
          chat.send('Explore this page: read what it links to and sum up what matters.')
        }
      >
        Explore
      </button>
    </div>
  ) : (
    <div className="sees">
      <span className="what faint">No web page open</span>
    </div>
  );

  return (
    <div className={chat.turns.length === 0 ? 'chat empty' : 'chat'}>
      {chat.turns.length === 0 ? (
        <Hello title="What can I watch for you?">
          tome can read the page you are on and use it for you once you allow the site. It always
          asks before a trade.
        </Hello>
      ) : (
        <Thread chat={chat} />
      )}
      <Composer
        chat={chat}
        placeholder="Ask tome, or tell it what to do here"
        below={
          <>
            {sees}
            <CollectLine state={collect} onPause={onPause} />
          </>
        }
      />
      {chat.turns.length === 0 && (
        <div className="examples">
          {[pageStarter(tab), ...EXAMPLES].map(e => (
            <button key={e} className="example" onClick={() => chat.send(e)}>
              {e}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Whether the companion is collecting for the incentives program, said plainly, with one-click pause.
 * The dot pulses only when the page script has kept new pointer samples (real events, read every 1.5 s).
 */
function CollectLine({ state, onPause }: { state: CollectState; onPause(on: boolean): void }) {
  const [pulse, setPulse] = useState(0);
  const beat = state.kind === 'collecting' ? state.beat + state.samples : 0;
  const last = useRef(0);
  useEffect(() => {
    if (beat > last.current) setPulse(p => p + 1);
    last.current = beat;
  }, [beat]);
  if (state.kind === 'loading') return null;
  const learn = (
    <a href={`${WEB_BASE}/incentives`} target="_blank" rel="noreferrer">
      How it works
    </a>
  );
  if (state.kind === 'collecting')
    return (
      <div className="collect" data-state="collecting">
        <span key={pulse} className={pulse ? 'dot beat' : 'dot'} aria-hidden />
        <span className="what">
          Collecting on <b>{state.host}</b>
          <span className="faint">
            {' '}
            {state.batches > 0 ? `${state.samples} samples sent` : 'for rewards'}
          </span>
        </span>
        <button className="btn small" onClick={() => onPause(true)}>
          Pause
        </button>
      </div>
    );
  if (state.kind === 'paused')
    return (
      <div className="collect" data-state="paused">
        <span className="dot off" aria-hidden />
        <span className="what">Collection paused</span>
        <button className="btn small" onClick={() => onPause(false)}>
          Resume
        </button>
      </div>
    );
  if (state.kind === 'blocked')
    return (
      <div className="collect" data-state="blocked">
        <span className="what faint">
          Not collecting{state.host ? ` on ${state.host}` : ''}: only on sites you allowed. {learn}
        </span>
      </div>
    );
  if (state.kind === 'program_off')
    return (
      <div className="collect" data-state="program_off">
        <span className="what faint">Collection is paused for everyone right now.</span>
      </div>
    );
  return (
    <div className="collect" data-state="consent">
      <span className="what faint">
        Not collecting. Turn on Teach tome to join rewards.{' '}
        <a href={`${WEB_BASE}/data`} target="_blank" rel="noreferrer">
          Data page
        </a>
      </span>
    </div>
  );
}

const TEST_NAME = /^[a-z0-9_]{2,24}$/;

function SignIn({
  api,
  devAuth,
  onSession,
  onDev,
}: {
  api: string;
  devAuth: boolean;
  onSession(s: Session): void;
  onDev(n: string): void;
}) {
  const [err, setErr] = useState<string | null>(null);
  const [phase, setPhase] = useState<'idle' | 'busy' | 'ok' | 'err'>('idle');
  const [pending, setPending] = useState<PendingConnect | null>(null);
  const [extra, setExtra] = useState<'none' | 'key' | 'test'>('none');
  const [name, setName] = useState('');
  const [key, setKey] = useState('');

  // the line turns green for a moment before the chat takes over
  const enter = useCallback(
    (s: Session) => {
      setPending(null);
      setErr(null);
      setPhase('ok');
      setTimeout(() => onSession(s), 650);
    },
    [onSession]
  );
  const fail = useCallback((message: string) => {
    setPending(null);
    setErr(message);
    setPhase('err');
  }, []);
  const openTab = (p: PendingConnect) =>
    void chrome.tabs.create({ url: connectUrl(WEB_BASE, p.challenge) });

  // a connect started before the panel was closed is still waiting: pick it up
  useEffect(() => {
    pendingConnect()
      .then(p => {
        if (!p) return;
        setPending(p);
        setPhase('busy');
      })
      .catch(() => {});
  }, []);
  // while a connect waits for its approval, ask every two seconds; stops when the panel closes
  useEffect(() => {
    if (!pending) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (connectExpired(pending)) {
        await clearConnect();
        if (!stopped) fail('This connect request expired. Press Connect again.');
        return;
      }
      const r = await claimConnect(api, pending);
      if (r.status === 'ok') enter(r.session);
      else if (stopped) return;
      else if (r.status === 'gone') fail(r.error);
      else timer = setTimeout(tick, CONNECT_POLL_MS);
    };
    timer = setTimeout(tick, CONNECT_POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [pending, api, enter, fail]);

  // `real` runs the web connect flow even on a local test API, where Connect otherwise goes straight in
  const connect = async (real = false) => {
    setPhase('busy');
    setErr(null);
    if (devAuth && !real) {
      // local test API: Connect goes straight in as the test owner
      setPhase('ok');
      setTimeout(() => onDev('owner'), 650);
      return;
    }
    try {
      const p = await startConnect(api);
      openTab(p);
      setPending(p);
    } catch (e) {
      fail((e as Error).message);
    }
  };
  const cancel = async () => {
    await clearConnect();
    setPending(null);
    setPhase('idle');
  };
  const submitKey = async () => {
    setPhase('busy');
    setErr(null);
    try {
      enter(await signInWithKey(api, key));
    } catch (e) {
      fail((e as Error).message);
    }
  };
  const working = phase === 'busy' || phase === 'ok';

  return (
    <div className="open" data-phase={phase}>
      <PixelField />
      <div className="open-box" data-pixel-clear>
        <TomeFace size={132} />
        <div className="open-mark">tome</div>
        <div className="open-line" aria-hidden />
        {pending && (
          <div className="open-code" aria-label="Connect code">
            {pending.code}
          </div>
        )}
        <p className="open-say" role={err ? 'alert' : undefined}>
          {err ??
            (pending
              ? 'Approve in the tab that opened. Check the code matches.'
              : phase === 'busy'
                ? 'Connecting'
                : phase === 'ok'
                  ? 'Connected'
                  : 'Connect signs you in, or makes your account if you are new.')}
        </p>
        <button className="open-go" onClick={() => void connect()} disabled={working}>
          Connect
        </button>
        {!pending && extra === 'key' && (
          <form
            className="open-field"
            onSubmit={e => {
              e.preventDefault();
              if (key.trim() && !working) void submitKey();
            }}
          >
            <input
              value={key}
              type="password"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              onChange={e => setKey(e.target.value)}
              placeholder="tome_..."
              aria-label="Access key"
            />
            <button disabled={!key.trim() || working}>Use</button>
          </form>
        )}
        {!pending && extra === 'test' && (
          <form
            className="open-field"
            onSubmit={e => {
              e.preventDefault();
              if (TEST_NAME.test(name)) onDev(name);
            }}
          >
            <input
              value={name}
              autoFocus
              onChange={e => setName(e.target.value.toLowerCase())}
              placeholder="test name"
              aria-label="Test name"
            />
            <button disabled={!TEST_NAME.test(name)}>Use</button>
          </form>
        )}
        <div className="open-links">
          {pending ? (
            <>
              <button onClick={() => openTab(pending)}>Open the tab again</button>
              <button onClick={cancel}>Cancel</button>
            </>
          ) : (
            <>
              {extra !== 'key' && (
                <button onClick={() => setExtra('key')}>Use an access key</button>
              )}
              {devAuth && (
                <button onClick={() => void connect(true)}>Connect through the web app</button>
              )}
              {devAuth && extra !== 'test' && (
                <button onClick={() => setExtra('test')}>Test name</button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Settings({ who, onSignOut }: { who: string | null | undefined; onSignOut(): void }) {
  const [rows, setRows] = useState<SiteGrant[] | null>(null);
  const [tabsAt, setTabsAt] = useState<number | null>(null);
  const load = () => {
    grants()
      .then(setRows)
      .catch(() => setRows([]));
    seeTabsGrant()
      .then(g => setTabsAt(g?.at ?? null))
      .catch(() => setTabsAt(null));
  };
  useEffect(load, []);
  return (
    <div className="page-p stack view-in">
      <section className="set">
        <div className="set-h">Account</div>
        <div className="set-row">
          <span className="grow ell">{who ? `Signed in as ${who}` : 'Signed in'}</span>
          <button className="btn small" onClick={onSignOut}>
            Sign out
          </button>
        </div>
        <div className="set-row">
          <span className="grow">Keys, limits and strategies</span>
          <a className="btn small" href={`${WEB_BASE}/keys`} target="_blank" rel="noreferrer">
            Open the web app
          </a>
        </div>
      </section>
      <ServerSection />
      <KeysSection />
      <LimitsSection />
      <section className="set">
        <div className="set-h">Sites tome may use</div>
        <p className="muted small" style={{ margin: 0 }}>
          tome asks the first time it reads or uses a site. Sites you allowed for good are listed
          here.
        </p>
      </section>
      <div className="card">
        {tabsAt !== null && (
          <div className="strip-row">
            <span className="grow">Your open tabs</span>
            <span className="faint small">since {new Date(tabsAt).toLocaleDateString()}</span>
            <button
              className="btn small"
              onClick={async () => {
                await revokeSeeTabs();
                load();
              }}
            >
              Remove
            </button>
          </div>
        )}
        {rows === null ? null : rows.length === 0 ? (
          tabsAt !== null ? null : (
            <div className="empty small">No sites yet. tome will ask when it first needs one.</div>
          )
        ) : (
          rows.map(r => (
            <div key={r.origin} className="strip-row">
              <span
                className="grow"
                style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {new URL(r.origin).host}
              </span>
              <span className="faint small">since {new Date(r.at).toLocaleDateString()}</span>
              <button
                className="btn small"
                onClick={async () => {
                  await revokeSite(r.origin);
                  load();
                }}
              >
                Remove
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

const ICON = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};
function PanelIcon() {
  return (
    <svg {...ICON}>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M9 4v16" />
    </svg>
  );
}
function PenIcon() {
  return (
    <svg {...ICON}>
      <path d="M12 20h9" />
      <path d="M16.4 3.6a2 2 0 0 1 2.9 2.9L7.5 18.3 3.5 19.5l1.2-4z" />
    </svg>
  );
}
function GearIcon() {
  return (
    <svg {...ICON}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}
function HomeIcon() {
  return (
    <svg {...ICON}>
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V20h5v-6h4v6h5V9.5" />
    </svg>
  );
}
function BackIcon() {
  return (
    <svg {...ICON}>
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

/** The chats drawer: start a new chat or go back to an earlier one, without leaving the panel. */
function Chats({
  current,
  onPick,
  onClose,
}: {
  current: string | null;
  onPick(id: string | null): void;
  onClose(): void;
}) {
  const [rows, setRows] = useState<{ id: string; title: string | null }[] | null>(null);
  useEffect(() => {
    api<{ id: string; title: string | null }[]>('/api/chats')
      .then(c => setRows(c.slice(0, 40)))
      .catch(() => setRows([]));
  }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="drawer-layer">
      <button className="drawer-scrim" aria-label="Close chats" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label="Chats">
        <div className="drawer-h">
          <Logo />
          <button className="icon-btn" aria-label="Close chats" onClick={onClose}>
            <PanelIcon />
          </button>
        </div>
        <button className="drawer-row strong" onClick={() => onPick(null)}>
          <PenIcon />
          New chat
        </button>
        <div className="drawer-l">Recent</div>
        <div className="drawer-list">
          {rows === null ? null : rows.length === 0 ? (
            <div className="drawer-none">No chats yet.</div>
          ) : (
            rows.map(c => (
              <button
                key={c.id}
                className="drawer-row"
                aria-current={c.id === current ? 'true' : undefined}
                title={c.title ?? ''}
                onClick={() => onPick(c.id)}
              >
                <span className="ell">{c.title ?? 'Untitled'}</span>
              </button>
            ))
          )}
        </div>
      </aside>
    </div>
  );
}

// Which tome server this panel talks to. Changing it signs out (a token belongs to one server) and
// restarts the panel so every part reads the new address.
function ServerSection() {
  const [text, setText] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const from =
    SERVER_SOURCE === 'user'
      ? 'set here'
      : SERVER_SOURCE === 'pointer'
        ? 'from the published address'
        : 'built in';
  const save = async () => {
    const s = parseServer({ api: text });
    if (!s) return setMsg('Use an https address, for example https://api.example.com');
    setBusy(true);
    setMsg(null);
    if (!(await checkServer(s.api))) {
      setBusy(false);
      return setMsg('No tome server answered at that address');
    }
    await setServer(s);
    location.reload();
  };
  const reset = async () => {
    await setServer(null);
    location.reload();
  };
  return (
    <section className="set">
      <div className="set-h">Server</div>
      <div className="set-row">
        <span className="grow ell" title={API_BASE}>
          {new URL(API_BASE).host}
        </span>
        <span className="faint small">{from}</span>
      </div>
      <div className="set-row">
        <input
          className="input grow"
          placeholder="https://api.example.com"
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !busy) void save();
          }}
        />
        <button className="btn small" disabled={busy || !text.trim()} onClick={() => void save()}>
          {busy ? 'Checking' : 'Use'}
        </button>
      </div>
      {SERVER_SOURCE === 'user' ? (
        <div className="set-row">
          <span className="grow muted small">Built in: {new URL(BUILD_API).host}</span>
          <button className="btn small" onClick={() => void reset()}>
            Use the default
          </button>
        </div>
      ) : null}
      {msg ? (
        <p className="muted small" style={{ margin: 0 }}>
          {msg}
        </p>
      ) : null}
      <p className="muted small" style={{ margin: 0 }}>
        Changing the server signs you out.
      </p>
    </section>
  );
}
