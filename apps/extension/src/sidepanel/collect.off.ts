// Stand-in for collect.ts in a build without the rewards companion (TOME_COLLECT unset): nothing is
// read, captured or sent. Same exports, so app.tsx is unchanged.
export type CollectState =
  | { kind: 'loading' }
  | { kind: 'consent' }
  | { kind: 'program_off' }
  | { kind: 'paused' }
  | { kind: 'blocked'; host: string | null }
  | { kind: 'collecting'; host: string; samples: number; batches: number; beat: number };

const OFF = { state: { kind: 'loading' } as CollectState, pause: (_on: boolean) => {}, siteAllowed: false };

export function useCollect(_on: boolean, _tab: unknown) {
  return OFF;
}
