"use client";
// The notification bell: unread count, the stored list (/api/notifications) and live updates from the
// events stream (/api/events sends a "notification" event for every notice the server stores).
import { useCallback, useEffect, useRef, useState } from "react";
import { api, getStream } from "@/lib/api";

type Row = { id: string; kind: string; title: string; body: string; created_at: string; read_at: string | null };
type Page = { rows: Row[]; unread: number; next: string | null };

const TONE: Record<string, string> = { trade: "good", exit: "info", alert: "info", coach: "warn", limit: "warn", rejected: "warn", kill: "bad", error: "bad" };

function ago(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export function Notifications() {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [unread, setUnread] = useState(0);
  const [next, setNext] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try { const p = await api<Page>("/api/notifications?limit=20"); setRows(p.rows); setUnread(p.unread); setNext(p.next); } catch { /* signed out or the API is down: the bell stays empty */ }
    setLoaded(true);
  }, []);
  useEffect(() => { load(); }, [load]);

  // live: one stream for as long as the app is open; it reconnects by itself
  useEffect(() => {
    const ac = new AbortController();
    let stop = false;
    (async () => {
      while (!stop) {
        try {
          await getStream("/api/events", (ev, data) => {
            if (ev !== "engine" || data?.type !== "notification" || !data.notification) return;
            const n = data.notification as Row;
            setRows((r) => (r.some((x) => String(x.id) === String(n.id)) ? r : [{ ...n, read_at: null }, ...r]));
            setUnread((u) => u + 1);
          }, ac.signal);
        } catch { /* dropped: try again below */ }
        if (stop) break;
        await new Promise((r) => setTimeout(r, 3000));
        if (!stop) void load();
      }
    })();
    return () => { stop = true; ac.abort(); };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const place = () => {
      const r = btn.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(380, window.innerWidth - 24);
      setAt({ left: Math.max(12, Math.min(r.left, window.innerWidth - width - 12)), top: Math.min(r.bottom + 8, window.innerHeight - 120) });
    };
    place();
    const away = (e: MouseEvent) => { if (!panel.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    window.addEventListener("resize", place);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { window.removeEventListener("resize", place); document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  const readAll = async () => {
    try { const r = await api<{ unread: number }>("/api/notifications/read", { body: {} }); setUnread(r.unread); setRows((x) => x.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() }))); } catch { /* keep them unread */ }
  };
  const more = async () => {
    if (!next) return;
    try { const p = await api<Page>(`/api/notifications?limit=20&before=${next}`); setRows((r) => [...r, ...p.rows]); setNext(p.next); } catch { /* leave the button */ }
  };

  return (
    <div className="bell-wrap">
      <button ref={btn} className="bell" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M10.268 21a2 2 0 0 0 3.464 0" /><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" /></svg>
        {unread > 0 && <span className="bell-n num" aria-hidden>{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && at && (
        <div ref={panel} className="notif-panel card" role="dialog" aria-label="Notifications" style={{ left: at.left, top: at.top }}>
          <div className="card-h">
            <span className="card-t grow">Notifications</span>
            {unread > 0 && <button className="btn small" onClick={readAll}>Mark all read</button>}
          </div>
          <div className="notif-list">
            {loaded && rows.length === 0 && <div className="empty small">Nothing yet. Trades, stops, limits and coach notices show up here.</div>}
            {rows.map((n) => (
              <div key={n.id} className={`notif-row${n.read_at ? "" : " unread"}`}>
                <div className="row">
                  <span className={`chip ${TONE[n.kind] ?? ""}`}>{n.title}</span>
                  <span className="grow" />
                  <span className="faint small">{ago(n.created_at, now)}</span>
                </div>
                {n.body && <div className="notif-body">{n.body}</div>}
              </div>
            ))}
            {next && <div className="notif-more"><button className="btn small" onClick={more}>Show older</button></div>}
          </div>
        </div>
      )}
    </div>
  );
}
