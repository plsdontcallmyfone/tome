// JSON-RPC over fetch with a timeout (Solana RPC).

export class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
    public url: string
  ) {
    super(message);
  }
}

let nextId = 1;

export async function jsonRpc<T>(
  url: string,
  method: string,
  params: unknown,
  timeoutMs = 10_000
): Promise<T> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
      signal: ctl.signal,
    });
  } catch (e) {
    throw new RpcError(
      -1,
      `cannot reach ${url} (${(e as Error).name === 'AbortError' ? 'timeout' : 'connection refused'})`,
      url
    );
  } finally {
    clearTimeout(t);
  }
  if (!res.ok) throw new RpcError(res.status, `${url} answered HTTP ${res.status}`, url);
  const j = await res.json();
  if (j.error) throw new RpcError(j.error.code ?? -32000, j.error.message ?? 'rpc error', url);
  return j.result as T;
}
