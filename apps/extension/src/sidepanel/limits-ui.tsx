// Settings > Limits and Stop everything. Every figure comes from /api/limits; an unset limit says so.
import { useEffect, useState } from 'react';

import { HoldButton, api } from '@tome/ui-chat';

interface Three {
  dailyLossUsd: number | null;
  maxExposureUsd: number | null;
  maxRunningStrategies: number | null;
}
interface View {
  limits: Three;
  yours: Three;
  defaults: Three;
  today: { runningStrategies: number };
}
const FIELDS: { key: keyof Three; label: string; money: boolean }[] = [
  { key: 'dailyLossUsd', label: 'Daily loss limit', money: true },
  { key: 'maxExposureUsd', label: 'Most in open positions', money: true },
  { key: 'maxRunningStrategies', label: 'Strategies at once', money: false },
];

export function LimitsSection() {
  const [v, setV] = useState<View | null>(null);
  const [form, setForm] = useState<Record<keyof Three, string>>({
    dailyLossUsd: '',
    maxExposureUsd: '',
    maxRunningStrategies: '',
  });
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const take = (x: View) => {
    // an answer without the three parts is not a limits view: show nothing instead of breaking the page
    if (!x?.yours || !x.defaults || !x.today) throw new Error('Limits could not be loaded.');
    setV(x);
    setForm({
      dailyLossUsd: x.yours.dailyLossUsd?.toString() ?? '',
      maxExposureUsd: x.yours.maxExposureUsd?.toString() ?? '',
      maxRunningStrategies: x.yours.maxRunningStrategies?.toString() ?? '',
    });
  };
  useEffect(() => {
    api<View>('/api/limits')
      .then(take)
      .catch(e => setErr((e as Error).message));
  }, []);

  const save = async () => {
    setErr(null);
    setNote(null);
    const body: Record<string, number | null> = {};
    for (const f of FIELDS) {
      const raw = form[f.key].trim();
      if (raw === '') {
        body[f.key] = null;
        continue;
      }
      const n = Number(raw);
      if (!(n > 0) || (!f.money && !Number.isInteger(n))) {
        setErr(`${f.label}: enter a number above zero, or leave it empty.`);
        return;
      }
      body[f.key] = n;
    }
    try {
      take(await api<View>('/api/limits', { body }));
      setNote('Saved.');
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const stopAll = async () => {
    setErr(null);
    try {
      const r = await api<{ detail?: string; needsSignature?: number }>('/api/kill', { body: {} });
      // live positions only close once this device (or another that holds the key) signs each close
      setNote(
        r.needsSignature
          ? `Everything is stopped. ${r.needsSignature} live ${r.needsSignature === 1 ? 'position needs' : 'positions need'} your signature to close: approve ${r.needsSignature === 1 ? 'it' : 'them'} under Waiting at the top of the chat.`
          : r.detail || 'Everything is stopped.'
      );
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <section className="set">
      <div className="set-h">Limits</div>
      {FIELDS.map(f => (
        <div key={f.key} className="set-row">
          <label className="grow" htmlFor={`lim-${f.key}`}>
            {f.label}
          </label>
          {f.money && (
            <span className="faint" aria-hidden>
              $
            </span>
          )}
          <input
            id={`lim-${f.key}`}
            className="input num"
            style={{ width: 96, textAlign: 'right' }}
            inputMode={f.money ? 'decimal' : 'numeric'}
            value={form[f.key]}
            disabled={!v}
            placeholder={
              v ? (v.defaults[f.key] === null ? 'no limit' : String(v.defaults[f.key])) : ''
            }
            onChange={e => {
              setNote(null);
              setForm({ ...form, [f.key]: e.target.value });
            }}
          />
        </div>
      ))}
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <button className="btn primary" onClick={save} disabled={!v}>
          Save limits
        </button>
        <HoldButton onHold={stopAll}>Hold to stop everything</HoldButton>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        Stop everything stops every running strategy and agent and cancels what is waiting for your
        approval.
        {v ? ` ${v.today.runningStrategies} running now.` : ''}
      </p>
      {note && (
        <p className="faint small" style={{ margin: 0 }}>
          {note}
        </p>
      )}
      {err && (
        <p className="err" role="alert" style={{ margin: 0 }}>
          {err}
        </p>
      )}
    </section>
  );
}
