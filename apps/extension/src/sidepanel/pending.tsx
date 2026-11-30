// Trade requests waiting for this user, above the chat (docs/KEYS.md N5). A strategy, an agent, a stop or
// stop-everything can ask at any time, not only this chat, so the panel lists everything still waiting:
// pending requests and approved ones whose payload no device has signed yet. Opening one shows the same card
// as the chat; the vault on this device signs it (SignerContext wraps the whole panel).
import { useCallback, useEffect, useState } from 'react';

import { TradeRequest, api } from '@tome/ui-chat';

interface Row { id: string; summary: string; name: string | null; source: string; urgent?: boolean }

export function PendingTrades() {
  const [rows, setRows] = useState<Row[]>([]);
  const [open, setOpen] = useState(false);
  // cards stay up after they are answered, until the list is closed, so the fill or the reason is seen
  const [shown, setShown] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      const r = await api<{ trades?: Row[] }>('/api/trades?status=waiting');
      // anything but a list (an error body, an older server) shows nothing instead of breaking the panel
      setRows(Array.isArray(r?.trades) ? r.trades : []);
    } catch {
      /* signed out or the API is down: nothing to show */
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    if (open) setShown(s => [...new Set([...s, ...rows.map(r => r.id)])]);
    else setShown([]);
  }, [open, rows]);

  if (rows.length === 0 && !open) return null;
  const urgent = rows.some(r => r.urgent);
  return (
    <div className="waiting">
      <button
        className={`waiting-b${urgent ? ' urgent' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
      >
        <span className="waiting-dot" aria-hidden />
        <span className="grow">
          {rows.length === 0
            ? 'Trade requests'
            : rows.length === 1
              ? rows[0].summary
              : `${rows.length} trades waiting for you`}
        </span>
        <span className="faint small">{open ? 'Hide' : 'Show'}</span>
      </button>
      {open && (
        <div className="waiting-list" role="region" aria-label="Trades waiting for you">
          {shown.length === 0 && <div className="faint small">Nothing is waiting.</div>}
          {shown.map(id => (
            <TradeRequest key={id} id={id} onSettled={load} />
          ))}
        </div>
      )}
    </div>
  );
}
