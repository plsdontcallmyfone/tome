// The side panel: tome's chat next to the page you are on (it can read and use the page once you allow
// the site), and the list of sites tome may use. Signed out, the opening screen has the whole panel.
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  Composer,
  PixelField,
  Thread,
  configure,
  setDevUser,
  setTokenGetter,
  useChat,
} from '@tome/ui-chat';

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
import {
  API_BASE,
  type Session,
  devUserName,
  loadSession,
  setDevUserName,
  signInWithKey,
  signOut,
  tokenRejected,
  webBaseFor,
} from './session';
import { type SiteGrant, grants, revokeSite } from './sites';
import { runBrowserTool, targetTab } from './tools';

type View = 'chat' | 'sites';
const CHAT_KEY = 'tome:panel-chat';

const EXAMPLES = [
  'What is this page saying, and is there a trade in it?',
  'Turn what I selected into an idea and save it',
  'What is the fastest way to trade what this page is about?',
];

export function App() {
  const [view, setView] = useState<View>('chat');
  const [ready, setReady] = useState(false);
  const [devAuth, setDevAuth] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [dev, setDev] = useState<string | null>(null);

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
      configure({ apiBase: API_BASE, webBase: webBaseFor(API_BASE) });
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
  // the glow says tome is on and watching: it follows the tab tome sees while the panel is signed in,
  // and goes out (white, red) on sign-out; closing the panel does the same through the worker
  const tab = useSeenTab(ready && signedIn);
  const tabId = tab?.id ?? null;
  useEffect(() => {
    if (!ready) return;
    if (signedIn) void glowWatch(tabId);
    else void glowOffAll();
  }, [ready, signedIn, tabId]);

  return (
    <div className="panel">
      {/* signed out, the opening screen has the whole panel */}
      <header className="panel-h" hidden={ready && !signedIn}>
        <span className="brand">tome</span>
        <div className="seg" role="tablist" aria-label="Views">
          {(['chat', 'sites'] as View[]).map(v => (
            <button
              key={v}
              role="tab"
              aria-pressed={view === v}
              aria-selected={view === v}
              onClick={() => setView(v)}
            >
              {v === 'chat' ? 'Chat' : 'Sites'}
            </button>
          ))}
        </div>
      </header>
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
          <ChatView tab={tab} onRunEnd={verify} />
        ) : (
          <Sites who={session?.who || dev} onSignOut={out} />
        )}
      </main>
    </div>
  );
}

interface SeenTab {
  id: number;
  title: string;
  host: string;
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
        .then(t => live && setTab({ id: t.id, title: t.title ?? '', host: new URL(t.url!).host }))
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

function ChatView({ tab, onRunEnd }: { tab: SeenTab | null; onRunEnd(): void }) {
  const [chatId, setChatId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    chrome.storage.session
      .get(CHAT_KEY)
      .then(r => {
        setChatId((r[CHAT_KEY] as string | undefined) ?? null);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);
  const chat = useChat({
    chatId: loaded ? chatId : null,
    onChatId: id => {
      void chrome.storage.session.set({ [CHAT_KEY]: id });
    },
    runTool: runBrowserTool,
  });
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
  const fresh = () => {
    void chrome.storage.session.remove(CHAT_KEY);
    setChatId(null);
    chat.reset();
  };

  const sees = tab ? (
    <div className="sees">
      <span className="dot" aria-hidden />
      <span className="what">
        Sees <b>{tab.title || tab.host}</b>
        <span className="faint"> {tab.host}</span>
      </span>
      {chat.turns.length > 0 && (
        <button className="linkbtn" onClick={fresh}>
          New chat
        </button>
      )}
    </div>
  ) : (
    <div className="sees">
      <span className="what faint">No web page open</span>
      {chat.turns.length > 0 && (
        <button className="linkbtn" onClick={fresh}>
          New chat
        </button>
      )}
    </div>
  );

  return (
    <div className="chat">
      {chat.turns.length === 0 ? (
        <div className="hello">
          <h1>Ask about the page you are on</h1>
          <p className="muted">
            tome can read this page and use it for you once you allow the site. It always asks you
            before a trade.
          </p>
          <div className="examples">
            {EXAMPLES.map(e => (
              <button key={e} className="example" onClick={() => chat.send(e)}>
                {e}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <Thread chat={chat} />
      )}
      <Composer chat={chat} placeholder="Ask tome, or tell it what to do here" above={sees} />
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
    void chrome.tabs.create({ url: connectUrl(webBaseFor(api), p.challenge) });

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

  const connect = async () => {
    setPhase('busy');
    setErr(null);
    if (devAuth) {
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
                  : ' ')}
        </p>
        <button className="open-go" onClick={connect} disabled={working}>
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

function Sites({ who, onSignOut }: { who: string | null | undefined; onSignOut(): void }) {
  const [rows, setRows] = useState<SiteGrant[] | null>(null);
  const load = () => {
    grants()
      .then(setRows)
      .catch(() => setRows([]));
  };
  useEffect(load, []);
  return (
    <div className="page-p stack">
      <div>
        <div className="card-t">Sites tome may use</div>
        <p className="muted small" style={{ margin: '4px 0 0' }}>
          tome asks the first time it reads or uses a site. Sites you allowed for good are listed
          here.
        </p>
      </div>
      <div className="card">
        {rows === null ? null : rows.length === 0 ? (
          <div className="empty small">No sites yet. tome will ask when it first needs one.</div>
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
      <div className="row small muted" style={{ flexWrap: 'wrap' }}>
        <span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {who ? `Signed in as ${who}` : 'Signed in'}
        </span>
        <button className="btn small" onClick={onSignOut}>
          Sign out
        </button>
      </div>
    </div>
  );
}
