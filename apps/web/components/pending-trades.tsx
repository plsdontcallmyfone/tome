"use client";
// Trade requests waiting for an answer, visible on every page (docs/KEYS.md N5). A strategy or an agent can
// ask at any time, so the side bar shows how many are waiting; opening it shows the same card the chat shows.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { TradeRequest } from "@tome/ui-chat";

type Row = { id: string; summary: string; name: string | null; source: string };

export function PendingTrades() {
  const [rows, setRows] = useState<Row[]>([]);
  // cards stay up after they are answered, until the panel is closed, so the fill or the reason is seen
  const [shown, setShown] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try { const r = await api<{ trades?: Row[] }>("/api/trades?status=waiting"); setRows(Array.isArray(r?.trades) ? r.trades : []); } catch { /* signed out or the API is down: nothing to show */ }
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);
  useEffect(() => { if (open) setShown((s) => [...new Set([...s, ...rows.map((r) => r.id)])]); }, [open, rows]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!panel.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  useEffect(() => { if (!open) setShown([]); }, [open]);

  if (rows.length === 0 && !open) return null;
  return (
    <div className="asks-wrap">
      <button ref={btn} className="asks" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>
        <span className="asks-dot" aria-hidden />
        <span className="grow">{rows.length === 1 ? rows[0]!.summary : rows.length === 0 ? "Trade requests" : `${rows.length} trades waiting`}</span>
        {rows.length > 0 && <span className="asks-n num" aria-hidden>{rows.length}</span>}
      </button>
      {open && (
        <div ref={panel} className="asks-panel" role="dialog" aria-label="Trade requests waiting for you">
          {shown.length === 0 && <div className="card card-b faint small">Nothing is waiting.</div>}
          {shown.map((id) => <TradeRequest key={id} id={id} onSettled={load} />)}
        </div>
      )}
    </div>
  );
}
