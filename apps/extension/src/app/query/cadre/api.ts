// Popup / approval -> background calls ("cadre-wallet:ui"). Seeds never come back
// over this channel; the background answers with addresses, balances and hashes.

export async function call<T = any>(
  type: string,
  payload: Record<string, unknown> = {}
): Promise<T> {
  const r = await chrome.runtime.sendMessage({ channel: 'cadre-wallet:ui', type, ...payload });
  if (!r) throw new Error('no response from the wallet background');
  if (!r.ok) throw new Error(r.error);
  return r.result as T;
}
