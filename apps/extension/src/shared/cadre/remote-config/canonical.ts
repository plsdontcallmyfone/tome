// Canonical JSON for the signed wallet config (docs/REMOTE-CONFIG.md "Signing"): object keys
// sorted by UTF-16 code unit, no whitespace, strings as JSON.stringify writes them. Numbers
// must be safe integers so the signer and the wallet can never disagree on how a number is
// written; amounts that can exceed 2^53 travel as decimal strings.

export class CanonicalJsonError extends Error {}

export function canonicalJson(v: unknown): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'boolean':
      return v ? 'true' : 'false';
    case 'string':
      return JSON.stringify(v);
    case 'number':
      if (!Number.isSafeInteger(v))
        throw new CanonicalJsonError(`number ${v} is not a safe integer (use a decimal string)`);
      return Object.is(v, -0) ? '0' : String(v);
    case 'object': {
      if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null)
        throw new CanonicalJsonError('only plain objects can be signed');
      const o = v as Record<string, unknown>;
      const keys = Object.keys(o).sort();
      return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
    }
    default:
      throw new CanonicalJsonError(`a ${typeof v} cannot be signed`);
  }
}
