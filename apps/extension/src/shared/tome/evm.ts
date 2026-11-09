// EVM side of the wallet: addresses, personal_sign and EIP-712 typed data (eth_signTypedData_v4).
// The wallet only signs; it never sends EVM transactions. Hyperliquid's user actions (approve an
// agent key, approve a builder fee) are EIP-712 signatures, decoded here in plain words.
import { secp256k1 } from '@noble/curves/secp256k1';
import {
  bytesToHex,
  getAddress,
  hashMessage,
  hashTypedData,
  hexToBytes,
  isAddress,
  keccak256,
} from 'viem';

import type { Row, Summary } from './summary';

/** Chain id the extension reports (eth_chainId): Hyperliquid's user-signed actions sign under
 *  421614 (0x66eee, Arbitrum Sepolia) in their EIP-712 domain. Nothing is sent to that chain. */
export const EVM_CHAIN_ID = 421614;
export const EVM_CHAIN_ID_HEX = '0x66eee';

export function evmAddressOf(privateKey: Uint8Array): `0x${string}` {
  const pub = secp256k1.getPublicKey(privateKey, false).subarray(1);
  return getAddress(`0x${keccak256(pub).slice(-40)}`);
}

export const isEvmAddress = (s: string) => isAddress(s, { strict: false });

function signDigest(digest: `0x${string}`, privateKey: Uint8Array): `0x${string}` {
  const sig = secp256k1.sign(hexToBytes(digest), privateKey);
  const out = new Uint8Array(65);
  out.set(sig.toCompactRawBytes(), 0);
  out[64] = 27 + sig.recovery;
  return bytesToHex(out);
}

/** personal_sign: EIP-191 over the message bytes (hex input) or text. */
export function personalSign(message: string, privateKey: Uint8Array): `0x${string}` {
  const raw = /^0x[0-9a-fA-F]*$/.test(message) ? { raw: message as `0x${string}` } : message;
  return signDigest(hashMessage(raw), privateKey);
}

export interface TypedData {
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  domain?: Record<string, unknown>;
  message: Record<string, unknown>;
}

/** eth_signTypedData_v4 takes a JSON string or an object. */
export function parseTypedData(input: unknown): TypedData {
  const t = (typeof input === 'string' ? JSON.parse(input) : input) as TypedData;
  if (!t || typeof t !== 'object' || !t.types || !t.primaryType || !t.message)
    throw new Error('typed data needs types, primaryType and message');
  return t;
}

export function signTypedData(data: TypedData, privateKey: Uint8Array): `0x${string}` {
  const { EIP712Domain: _domainType, ...types } = data.types;
  return signDigest(
    hashTypedData({
      domain: data.domain,
      types,
      primaryType: data.primaryType,
      message: data.message,
    } as unknown as Parameters<typeof hashTypedData>[0]),
    privateKey
  );
}

const shortAddr = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);

/** "tome valid_until 1767225600000" -> the date; Hyperliquid agent names carry their expiry. */
function agentExpiry(name: string): string | null {
  const m = /valid_until\s+(\d{10,13})/.exec(name);
  if (!m) return null;
  const ms = m[1].length === 13 ? Number(m[1]) : Number(m[1]) * 1000;
  return new Date(ms).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/** Plain-words summary of a typed-data request; Hyperliquid actions get their own wording. */
export function summarizeTypedData(data: TypedData, account: string): Summary {
  const msg = data.message;
  const domainName = String(data.domain?.name ?? '');
  const warnings: string[] = [];
  const chainId = data.domain?.chainId;
  const net = String(msg.hyperliquidChain ?? '');
  if (data.primaryType === 'HyperliquidTransaction:ApproveAgent') {
    const name = String(msg.agentName ?? '');
    const until = agentExpiry(name);
    const agent = String(msg.agentAddress ?? '');
    const label = name.replace(/\s*valid_until\s+\d+/, '').trim() || 'an agent key';
    return {
      headline: `Let ${label} trade for this account`,
      sections: [
        {
          title: 'Hyperliquid',
          rows: [
            {
              label: 'What it allows',
              value: `Lets ${label} trade for this account. It cannot withdraw.${until ? ` Valid until ${until}.` : ''}`,
            },
            { label: 'Agent key', value: shortAddr(agent), full: agent },
            { label: 'Network', value: net || 'unknown' },
            { label: 'Account', value: shortAddr(account), full: account },
          ],
        },
      ],
      warnings: net === 'Mainnet' ? ['This is Hyperliquid mainnet: real money.'] : [],
    };
  }
  if (data.primaryType === 'HyperliquidTransaction:ApproveBuilderFee') {
    const builder = String(msg.builder ?? '');
    const rate = String(msg.maxFeeRate ?? '');
    return {
      headline: `Let ${shortAddr(builder)} charge up to ${rate} per trade`,
      sections: [
        {
          title: 'Hyperliquid',
          rows: [
            {
              label: 'What it allows',
              value: `Lets ${shortAddr(builder)} charge up to ${rate} per trade.`,
            },
            { label: 'Builder', value: shortAddr(builder), full: builder },
            { label: 'Network', value: net || 'unknown' },
          ],
        },
      ],
      warnings: net === 'Mainnet' ? ['This is Hyperliquid mainnet: real money.'] : [],
    };
  }
  if (data.primaryType.startsWith('HyperliquidTransaction:'))
    warnings.push(
      `A Hyperliquid ${data.primaryType.split(':')[1]} action this wallet does not decode in full: it may move funds. Only sign if you started it.`
    );
  else
    warnings.push('Only sign typed data from sites you trust: a signature can authorize actions.');
  const rows: Row[] = Object.entries(msg)
    .slice(0, 12)
    .map(([k, v]) => {
      const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
      return { label: k, value: s.length > 80 ? `${s.slice(0, 77)}...` : s, full: s };
    });
  return {
    headline: `Sign ${data.primaryType}${domainName ? ` for ${domainName}` : ''}`,
    sections: [
      { title: 'Message', rows },
      {
        title: 'Domain',
        rows: [
          { label: 'Name', value: domainName || 'none' },
          { label: 'Chain id', value: chainId === undefined ? 'none' : String(chainId) },
        ],
      },
    ],
    warnings,
  };
}

/** Text of a personal_sign payload when readable. */
export function personalText(message: string): string | null {
  if (!/^0x[0-9a-fA-F]*$/.test(message)) return message;
  try {
    const t = new TextDecoder('utf-8', { fatal: true }).decode(
      hexToBytes(message as `0x${string}`)
    );
    return /[\u0000-\u0008\u000e-\u001f]/.test(t) ? null : t;
  } catch {
    return null;
  }
}
