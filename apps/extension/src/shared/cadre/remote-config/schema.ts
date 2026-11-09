// Payload schema of the signed wallet config (docs/REMOTE-CONFIG.md). Only display and
// read-side settings live here: links, read-only API bases, feature kill switches, notices,
// warning levels and the list of Cadre's own sites (labels only). Anything that builds, signs
// or directs a transaction (program ids, mints, chain ids, signing RPCs, the builder API,
// fee recipients, permissions) has no field here and is refused if a document names it.
import { PRESETS } from '../networks';

export const CONFIG_SCHEMA_VERSION = 1;

/** Built-in cap on approval windows one site may have open; remote config can only lower it. */
export const BUILT_IN_MAX_PENDING_PER_ORIGIN = 3;

export const MAX_NOTICES = 5;
export const MAX_NOTICE_TEXT = 280;
export const MAX_CADRE_SITES = 20;
const MAX_URL = 2048;

export type FlagName = 'swapBuy' | 'swapSell';
/** Feature kill switches. true = the feature as built; a config can only turn one off. */
export const FLAG_NAMES: readonly FlagName[] = ['swapBuy', 'swapSell'];

export interface Notice {
  id: string;
  level: 'info' | 'warning';
  text: string;
  url?: string;
  /** built-in network ids it shows on; absent = every network */
  networks?: string[];
  /** unix seconds after which it is hidden; absent = while the config is valid */
  until?: number;
}

export interface NetworkLinks {
  /** "Mining guide" button on the Mining page (the installer command stays on the build's site) */
  miningGuide?: string;
  /** explorer page for an agent chain tx hash; contains {id} */
  explorerCadreTx?: string;
  /** explorer page for a Solana signature; contains {id} */
  explorerSolanaTx?: string;
}

export interface NetworkOverrides {
  /** base URL for read-only views (bridge history, agent profile, mining figures) */
  cadreApiRead?: string;
  links?: NetworkLinks;
}

export interface Limits {
  /** approval warning when a Solana request's simulated SOL outflow reaches this (lamports) */
  largeSolOutflowWarnLamports: string | null;
  /** approval warning when an agent chain Transfer or BridgeLock reaches this (base units) */
  largeCadreTransferWarn: string | null;
  maxPendingApprovalsPerOrigin: number;
}

export interface RemotePayload {
  networks: Record<string, NetworkOverrides>;
  flags: Record<FlagName, boolean>;
  notices: Notice[];
  limits: Limits;
  /** origins Cadre lists as its own: shown as a label in approvals, never grants anything */
  cadreSites: string[];
}

export interface EffectiveConfig extends RemotePayload {
  source: 'bundled' | 'remote';
  seq: number;
  expires: number | null;
  fetchedFrom: string | null;
}

export function bundledPayload(): RemotePayload {
  return {
    networks: {},
    flags: { swapBuy: true, swapSell: true },
    notices: [],
    limits: {
      largeSolOutflowWarnLamports: null,
      largeCadreTransferWarn: null,
      maxPendingApprovalsPerOrigin: BUILT_IN_MAX_PENDING_PER_ORIGIN,
    },
    cadreSites: [],
  };
}

export const BUNDLED_CONFIG: EffectiveConfig = Object.freeze({
  ...bundledPayload(),
  source: 'bundled',
  seq: 0,
  expires: null,
  fetchedFrom: null,
}) as EffectiveConfig;

/**
 * Names that build, sign or direct funds, or grant access. A signed document that uses one of
 * them anywhere in its payload is refused as a whole: it is either a mistake or a stolen key.
 * Compared after lowercasing and dropping "_" and "-".
 */
export const FORBIDDEN_KEYS = [
  'programs',
  'program',
  'programid',
  'bridge',
  'storefront',
  'reserve',
  'mint',
  'contract',
  'contracts',
  'address',
  'chainid',
  'solanachain',
  'chainrpc',
  'solanarpc',
  'rpc',
  'cadreapi',
  'siteurl',
  'miningpool',
  'agentcreditapi',
  'feerecipient',
  'feerecipients',
  'fee',
  'fees',
  'payto',
  'recipient',
  'treasury',
  'vault',
  'permissions',
  'permission',
  'hostpermissions',
  'signing',
  'signer',
  'autolockminutes',
  'script',
  'code',
  'eval',
];
const FORBIDDEN = new Set(FORBIDDEN_KEYS);
const norm = (k: string) => k.toLowerCase().replace(/[_-]/g, '');

export class ConfigRefusal extends Error {
  constructor(
    public code:
      | 'malformed'
      | 'unsigned'
      | 'unknown-key'
      | 'bad-signature'
      | 'not-yet-valid'
      | 'expired'
      | 'rollback'
      | 'unknown-field'
      | 'invalid-field'
      | 'forbidden-field',
    message: string
  ) {
    super(message);
  }
}

const invalid = (path: string, why: string) =>
  new ConfigRefusal('invalid-field', `${path}: ${why}`);

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Throws when a fund-moving or permission name appears at any depth of the payload. */
export function assertNoForbidden(v: unknown, path = 'payload'): void {
  if (Array.isArray(v)) {
    v.forEach((x, i) => assertNoForbidden(x, `${path}[${i}]`));
    return;
  }
  if (!isObj(v)) return;
  for (const [k, x] of Object.entries(v)) {
    if (FORBIDDEN.has(norm(k)))
      throw new ConfigRefusal(
        'forbidden-field',
        `${path}.${k} cannot be set remotely: it builds, signs or directs funds or grants access; it changes only with a store release`
      );
    assertNoForbidden(x, `${path}.${k}`);
  }
}

/** https URL, or http on localhost / 127.0.0.1 (localnet); no credentials. */
export function checkUrl(v: unknown, path: string): string {
  if (typeof v !== 'string' || !v || v.length > MAX_URL) throw invalid(path, 'expected a URL');
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw invalid(path, 'not a URL');
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local))
    throw invalid(path, 'must be https (http only on localhost)');
  if (u.username || u.password) throw invalid(path, 'no credentials in URLs');
  return v;
}

function checkTemplate(v: unknown, path: string): string {
  if (typeof v !== 'string' || v.split('{id}').length !== 2)
    throw invalid(path, 'expected a URL with one {id}');
  checkUrl(v.replace('{id}', 'x'), path);
  return v;
}

function checkOrigin(v: unknown, path: string): string {
  const u = checkUrl(v, path);
  const o = new URL(u).origin;
  if (o !== u) throw invalid(path, `expected an origin like ${o}`);
  return o;
}

const UINT_STR = /^(0|[1-9]\d{0,19})$/;
const NOTICE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

function known<T extends string>(
  o: Record<string, unknown>,
  keys: readonly T[],
  path: string,
  ignored: string[]
): Partial<Record<T, unknown>> {
  const out: Partial<Record<T, unknown>> = {};
  for (const [k, v] of Object.entries(o)) {
    if ((keys as readonly string[]).includes(k)) out[k as T] = v;
    else ignored.push(`${path}.${k}`);
  }
  return out;
}

/**
 * Validates a payload into the values the wallet applies. Known fields with a wrong type or
 * value refuse the document; unknown keys are listed in `ignored` and never applied.
 */
export function validatePayload(raw: unknown): { payload: RemotePayload; ignored: string[] } {
  if (!isObj(raw)) throw invalid('payload', 'expected an object');
  assertNoForbidden(raw);
  const ignored: string[] = [];
  const p = bundledPayload();
  const top = known(
    raw,
    ['networks', 'flags', 'notices', 'limits', 'cadreSites'] as const,
    'payload',
    ignored
  );
  const netIds = new Set(PRESETS.map(n => n.id));

  if (top.networks !== undefined) {
    if (!isObj(top.networks)) throw invalid('payload.networks', 'expected an object');
    for (const [id, v] of Object.entries(top.networks)) {
      const path = `payload.networks.${id}`;
      if (!netIds.has(id)) {
        ignored.push(path);
        continue;
      }
      if (!isObj(v)) throw invalid(path, 'expected an object');
      const n = known(v, ['cadreApiRead', 'links'] as const, path, ignored);
      const out: NetworkOverrides = {};
      if (n.cadreApiRead !== undefined)
        out.cadreApiRead = checkUrl(n.cadreApiRead, `${path}.cadreApiRead`).replace(/\/+$/, '');
      if (n.links !== undefined) {
        if (!isObj(n.links)) throw invalid(`${path}.links`, 'expected an object');
        const l = known(
          n.links,
          ['miningGuide', 'explorerCadreTx', 'explorerSolanaTx'] as const,
          `${path}.links`,
          ignored
        );
        out.links = {};
        if (l.miningGuide !== undefined)
          out.links.miningGuide = checkUrl(l.miningGuide, `${path}.links.miningGuide`);
        if (l.explorerCadreTx !== undefined)
          out.links.explorerCadreTx = checkTemplate(
            l.explorerCadreTx,
            `${path}.links.explorerCadreTx`
          );
        if (l.explorerSolanaTx !== undefined)
          out.links.explorerSolanaTx = checkTemplate(
            l.explorerSolanaTx,
            `${path}.links.explorerSolanaTx`
          );
      }
      p.networks[id] = out;
    }
  }

  if (top.flags !== undefined) {
    if (!isObj(top.flags)) throw invalid('payload.flags', 'expected an object');
    const f = known(top.flags, FLAG_NAMES, 'payload.flags', ignored);
    for (const name of FLAG_NAMES) {
      const v = f[name];
      if (v === undefined) continue;
      if (typeof v !== 'boolean') throw invalid(`payload.flags.${name}`, 'expected true or false');
      p.flags[name] = v;
    }
  }

  if (top.notices !== undefined) {
    if (!Array.isArray(top.notices)) throw invalid('payload.notices', 'expected an array');
    if (top.notices.length > MAX_NOTICES)
      throw invalid('payload.notices', `at most ${MAX_NOTICES} notices`);
    const seen = new Set<string>();
    top.notices.forEach((v, i) => {
      const path = `payload.notices[${i}]`;
      if (!isObj(v)) throw invalid(path, 'expected an object');
      const n = known(
        v,
        ['id', 'level', 'text', 'url', 'networks', 'until'] as const,
        path,
        ignored
      );
      if (typeof n.id !== 'string' || !NOTICE_ID.test(n.id))
        throw invalid(`${path}.id`, 'expected a short lowercase id');
      if (seen.has(n.id)) throw invalid(`${path}.id`, 'duplicate id');
      seen.add(n.id);
      if (n.level !== 'info' && n.level !== 'warning')
        throw invalid(`${path}.level`, 'expected "info" or "warning"');
      if (typeof n.text !== 'string' || !n.text.trim() || n.text.length > MAX_NOTICE_TEXT)
        throw invalid(`${path}.text`, `expected text of 1 to ${MAX_NOTICE_TEXT} characters`);
      const notice: Notice = { id: n.id, level: n.level, text: n.text };
      if (n.url !== undefined) notice.url = checkUrl(n.url, `${path}.url`);
      if (n.networks !== undefined) {
        if (!Array.isArray(n.networks) || n.networks.some(x => typeof x !== 'string'))
          throw invalid(`${path}.networks`, 'expected network ids');
        notice.networks = (n.networks as string[]).filter(x => netIds.has(x));
      }
      if (n.until !== undefined) {
        if (!Number.isSafeInteger(n.until) || (n.until as number) < 0)
          throw invalid(`${path}.until`, 'expected unix seconds');
        notice.until = n.until as number;
      }
      p.notices.push(notice);
    });
  }

  if (top.limits !== undefined) {
    if (!isObj(top.limits)) throw invalid('payload.limits', 'expected an object');
    const l = known(
      top.limits,
      [
        'largeSolOutflowWarnLamports',
        'largeCadreTransferWarn',
        'maxPendingApprovalsPerOrigin',
      ] as const,
      'payload.limits',
      ignored
    );
    for (const k of ['largeSolOutflowWarnLamports', 'largeCadreTransferWarn'] as const) {
      const v = l[k];
      if (v === undefined) continue;
      if (v !== null && (typeof v !== 'string' || !UINT_STR.test(v) || v === '0'))
        throw invalid(`payload.limits.${k}`, 'expected a positive decimal string or null');
      p.limits[k] = v;
    }
    const m = l.maxPendingApprovalsPerOrigin;
    if (m !== undefined) {
      if (
        !Number.isSafeInteger(m) ||
        (m as number) < 1 ||
        (m as number) > BUILT_IN_MAX_PENDING_PER_ORIGIN
      )
        throw invalid(
          'payload.limits.maxPendingApprovalsPerOrigin',
          `expected 1 to ${BUILT_IN_MAX_PENDING_PER_ORIGIN} (a config can only lower the built-in cap)`
        );
      p.limits.maxPendingApprovalsPerOrigin = m as number;
    }
  }

  if (top.cadreSites !== undefined) {
    if (!Array.isArray(top.cadreSites)) throw invalid('payload.cadreSites', 'expected an array');
    if (top.cadreSites.length > MAX_CADRE_SITES)
      throw invalid('payload.cadreSites', `at most ${MAX_CADRE_SITES} origins`);
    p.cadreSites = [
      ...new Set(top.cadreSites.map((v, i) => checkOrigin(v, `payload.cadreSites[${i}]`))),
    ];
  }

  return { payload: p, ignored };
}
