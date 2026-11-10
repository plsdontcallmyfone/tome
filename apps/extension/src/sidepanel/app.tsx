// The side panel: tome's chat next to the page you are on (it can read and use the page once you allow
// the site), the wallet, and the list of sites tome may use.
import { useCallback, useEffect, useState } from 'react';

import { Composer, Thread, configure, setDevUser, setTokenGetter, useChat } from '@tome/ui-chat';

import { call } from '@app/query/tome/api';

import { glowOffAll } from './glow';
import {
  type Session,
  apiBase,
  devUserName,
  loadSession,
  setDevUserName,
  signIn,
  signOut,
  webBaseFor,
} from './session';
import { type SiteGrant, grants, revokeSite } from './sites';
import { runBrowserTool, targetTab } from './tools';

type View = 'chat' | 'wallet' | 'sites';
const CHAT_KEY = 'tome:panel-chat';

const EXAMPLES = [
  'What is this page saying, and is there a trade in it?',
  'Turn what I selected into an idea and save it',
  'What is the fastest way to trade what this page is about?',
];

export function App() {
  const [view, setView] = useState<View>('chat');
  const [ready, setReady] = useState(false);
  const [api, setApi] = useState('');
  const [devAuth, setDevAuth] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [dev, setDev] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const base = await apiBase();
      configure({ apiBase: base, webBase: webBaseFor(base) });
      setTokenGetter(async () => (await loadSession())?.token ?? null);
      setApi(base);
      const [s, d] = await Promise.all([loadSession(), devUserName()]);
      setSession(s);
      setDev(d);
      setDevUser(d);
      try {
        setDevAuth(Boolean((await (await fetch(`${base}/api/health`)).json()).devAuth));
      } catch {
        /* API down: the chat says so on send */
      }
      setReady(true);
    })().catch(() => setReady(true));
  }, []);

  const approval = usePendingApproval();
  const signedIn = Boolean(session || dev);
  const out = async () => {
    await signOut();
    setDevUser(null);
    setSession(null);
    setDev(null);
  };

  return (
    <div className="panel">
      {/* signed out, the opening screen has the whole panel */}
      <header className="panel-h" hidden={ready && !signedIn && view === 'chat'}>
        <span className="brand">tome</span>
        <div className="seg" role="tablist" aria-label="Views">
          {(['chat', 'wallet', 'sites'] as View[]).map(v => (
            <button
              key={v}
              role="tab"
              aria-pressed={view === v}
              aria-selected={view === v}
              onClick={() => setView(v)}
            >
              {v === 'chat' ? 'Chat' : v === 'wallet' ? 'Wallet' : 'Sites'}
            </button>
          ))}
        </div>
      </header>
      <main className="panel-b">
        {view === 'chat' &&
          (!ready ? null : signedIn ? (
            <ChatView />
          ) : (
            <SignIn
              api={api}
              devAuth={devAuth}
              onSession={setSession}
              onDev={async n => {
                await setDevUserName(n);
                setDevUser(n);
                setDev(n);
              }}
            />
          ))}
        {view === 'wallet' && <iframe className="wallet-frame" title="Wallet" src="popup.html" />}
        {view === 'sites' && (
          <Sites signedIn={signedIn} who={session?.address ?? dev} onSignOut={out} />
        )}
      </main>
      {approval && (
        // approvals (a site or tome asking to connect or sign) cover the panel until answered; what is
        // underneath keeps its state
        <div className="approval-layer" role="dialog" aria-label="Approval">
          <iframe
            key={approval}
            className="wallet-frame"
            title="Approval"
            src={`popup.html#/approve/${approval}`}
          />
        </div>
      )}
    </div>
  );
}

/** The oldest approval waiting in the wallet, kept current as requests arrive and get answered. */
function usePendingApproval(): string | null {
  const [id, setId] = useState<string | null>(null);
  const refresh = useCallback(() => {
    call<{ id: string; createdAt: number }[]>('listApprovals')
      .then(list => setId([...list].sort((a, b) => a.createdAt - b.createdAt)[0]?.id ?? null))
      .catch(() => setId(null));
  }, []);
  useEffect(() => {
    refresh();
    const onRuntime = (m: { channel?: string }) => {
      if (m?.channel === 'tome:panel') refresh();
    };
    const onFrame = (e: MessageEvent) => {
      if (e.origin === location.origin && e.data?.type === 'tome:wallet-close') refresh();
    };
    chrome.runtime.onMessage.addListener(onRuntime);
    window.addEventListener('message', onFrame);
    return () => {
      chrome.runtime.onMessage.removeListener(onRuntime);
      window.removeEventListener('message', onFrame);
    };
  }, [refresh]);
  return id;
}

function ChatView() {
  const [chatId, setChatId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<{ title: string; host: string } | null>(null);
  useEffect(() => {
    chrome.storage.session
      .get(CHAT_KEY)
      .then(r => {
        setChatId((r[CHAT_KEY] as string | undefined) ?? null);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);
  const refreshTab = useCallback(() => {
    targetTab()
      .then(t => setTab({ title: t.title ?? '', host: new URL(t.url!).host }))
      .catch(() => setTab(null));
  }, []);
  useEffect(() => {
    refreshTab();
    const a = () => refreshTab();
    const u = (_: number, info: chrome.tabs.TabChangeInfo) => {
      if (info.status === 'complete' || info.title) refreshTab();
    };
    chrome.tabs.onActivated.addListener(a);
    chrome.tabs.onUpdated.addListener(u);
    return () => {
      chrome.tabs.onActivated.removeListener(a);
      chrome.tabs.onUpdated.removeListener(u);
    };
  }, [refreshTab]);
  const chat = useChat({
    chatId: loaded ? chatId : null,
    onChatId: id => {
      void chrome.storage.session.set({ [CHAT_KEY]: id });
    },
    runTool: runBrowserTool,
  });
  // the page glow lasts as long as the run: finished or stopped, it blinks out
  useEffect(() => {
    if (!chat.busy) void glowOffAll();
  }, [chat.busy]);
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
            tome can read this page and use it for you once you allow the site. Anything that moves
            money still needs your click in the wallet.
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
  const [name, setName] = useState('');
  const [testing, setTesting] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'busy' | 'ok' | 'err'>('idle');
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
      const s = await signIn(api);
      // the line turns green for a moment before the chat takes over
      setPhase('ok');
      setTimeout(() => onSession(s), 650);
    } catch (e) {
      setErr((e as Error).message);
      setPhase('err');
    }
  };
  return (
    <div className="open" data-phase={phase}>
      <div className="open-mid">
        <div className="open-mark">tome</div>
        <div className="open-line" aria-hidden />
        <p className="open-say" role={err ? 'alert' : undefined}>
          {err ??
            (phase === 'busy'
              ? 'Waiting for your wallet'
              : phase === 'ok'
                ? 'Connected'
                : '\u00a0')}
        </p>
      </div>
      <div className="open-foot">
        <button className="open-go" onClick={connect} disabled={phase === 'busy' || phase === 'ok'}>
          Connect
        </button>
        {testing && (
          <form
            className="open-test"
            onSubmit={e => {
              e.preventDefault();
              if (/^[a-z0-9_]{2,24}$/.test(name)) onDev(name);
            }}
          >
            <input
              value={name}
              autoFocus
              onChange={e => setName(e.target.value.toLowerCase())}
              placeholder="test name"
              aria-label="Test name"
            />
            <button disabled={!/^[a-z0-9_]{2,24}$/.test(name)}>Use</button>
          </form>
        )}
        <div className="open-links">
          {devAuth && !testing && <button onClick={() => setTesting(true)}>Test name</button>}
        </div>
      </div>
    </div>
  );
}

function Sites({
  signedIn,
  who,
  onSignOut,
}: {
  signedIn: boolean;
  who: string | null | undefined;
  onSignOut(): void;
}) {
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
      {signedIn && (
        <div className="row small muted" style={{ flexWrap: 'wrap' }}>
          <span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
            Signed in as {who}
          </span>
          <button className="btn small" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
