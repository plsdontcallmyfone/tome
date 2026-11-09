// One fetch per key serves every strategy until it is stale. A slow source never blocks the engine tick:
// callers wait up to maxWaitMs for a refresh, then get the last value (if any) or a plain "not ready".
interface Entry<T> { at: number; value?: T; error?: string; pending?: Promise<T> }
const store = new Map<string, Entry<unknown>>();

export class NotReady extends Error {}

export async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>, opts: { maxWaitMs?: number; now?: () => number } = {}): Promise<T> {
  const now = opts.now ?? Date.now;
  let e = store.get(key) as Entry<T> | undefined;
  if (e && e.value !== undefined && now() - e.at < ttlMs) return e.value;
  if (!e) { e = { at: 0 }; store.set(key, e); }
  let pending = e.pending;
  if (!pending) {
    const entry = e;
    pending = entry.pending = fn().then(
      (v) => { entry.value = v; entry.at = now(); entry.error = undefined; entry.pending = undefined; return v; },
      (err) => { entry.error = (err as Error).message; entry.pending = undefined; throw err; },
    );
    pending.catch(() => {}); // a late failure after a timeout must not crash the process
  }
  if (opts.maxWaitMs === undefined) return pending;
  const waited = await Promise.race([
    pending.then((v) => ({ v }), (err) => ({ err: err as Error })),
    new Promise<null>((r) => setTimeout(() => r(null), opts.maxWaitMs)),
  ]);
  if (waited && "v" in waited) return waited.v;
  if (e.value !== undefined) return e.value; // the last good value while the refresh runs or after it failed
  if (waited && "err" in waited) throw waited.err;
  throw new NotReady("still fetching; ready on the next check");
}

export function clearCache() { store.clear(); }
