// The panel's rewards line. A build without TOME_COLLECT=1 swaps this file for collect-line.off.tsx (webpack).
import { useEffect, useRef, useState } from 'react';

import type { CollectState } from './collect';
import { WEB_BASE } from './session';

/**
 * Whether the companion is collecting for the incentives program, said plainly, with one-click pause.
 * The dot pulses only when the page script has kept new pointer samples (real events, read every 1.5 s).
 */
export function CollectLine({ state, onPause }: { state: CollectState; onPause(on: boolean): void }) {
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

