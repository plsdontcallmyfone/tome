// Security pass (Cadre repo docs/SECURITY-REVIEW.md, wallet findings W-n): what the approval shows
// for risky Solana instructions, message signatures requested by the wrong origin, disguised
// text, lookalike origins, and that agent-chain kinds the wallet cannot decode are refused.
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';

import { autoLockLabel, nextAutoLock } from '../autolock';
import { decodeEither, decodeUnsigned, signingBytes } from '../chain/tx';
import { b58, concat, u8, u32, u64, utf8 } from '../core/bytes';
import { sha256 } from '../core/crypto';
import { LOCALNET } from '../networks';
import { parseMessage } from '../solana/tx';
import {
  cadreAuthRefusal,
  cadreOriginsOf,
  originWarnings,
  sanitizeSummary,
  simulationSection,
  summarizeChainTx,
  summarizeMessage,
  summarizeSolanaTx,
} from '../summary';

const ME = new PublicKey(new Uint8Array(32).fill(3));
const OTHER = new PublicKey(new Uint8Array(32).fill(9));
const BH = b58(new Uint8Array(32).fill(4));
const opts = { me: ME.toBase58(), ...LOCALNET.programs };

const msgOf = (...ixs: TransactionInstruction[]) => {
  const t = new Transaction({ feePayer: ME, recentBlockhash: BH });
  for (const i of ixs) t.add(i);
  return parseMessage(t.serializeMessage());
};
const allText = (s: ReturnType<typeof summarizeSolanaTx>) => JSON.stringify(s);

describe('W-4 Solana approvals name the instructions that hand over control', () => {
  it('System Assign of your own account is a loud warning, not a generic row', () => {
    const assign = SystemProgram.assign({ accountPubkey: ME, programId: OTHER });
    const s = summarizeSolanaTx(msgOf(assign), opts);
    expect(s.sections[0].title).toMatch(/Assign account to a program/);
    expect(s.warnings.join(' ')).toMatch(/Hands control of YOUR account/);
  });
  it('a token CloseAccount that sends the rent elsewhere is flagged', () => {
    const tokenAcct = new PublicKey(new Uint8Array(32).fill(12));
    const close = new TransactionInstruction({
      programId: new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
      keys: [
        { pubkey: tokenAcct, isSigner: false, isWritable: true },
        { pubkey: OTHER, isSigner: false, isWritable: true },
        { pubkey: ME, isSigner: true, isWritable: false },
      ],
      data: Buffer.from([9]),
    });
    const s = summarizeSolanaTx(msgOf(close), opts);
    expect(s.sections[0].title).toBe('1. Close token account');
    expect(s.warnings.join(' ')).toMatch(/not you/);
  });
  it('programs the wallet cannot decode are listed in a warning', () => {
    const unknown = new TransactionInstruction({
      programId: OTHER,
      keys: [{ pubkey: ME, isSigner: true, isWritable: true }],
      data: Buffer.from([1, 2, 3]),
    });
    const s = summarizeSolanaTx(msgOf(unknown), opts);
    expect(s.warnings.join(' ')).toMatch(/cannot decode/);
    expect(allText(s)).toContain(b58(OTHER.toBytes()).slice(0, 4));
  });
  it('a plain SOL transfer has no "cannot decode" warning', () => {
    const send = SystemProgram.transfer({ fromPubkey: ME, toPubkey: OTHER, lamports: 5 });
    expect(summarizeSolanaTx(msgOf(send), opts).warnings).toEqual([]);
  });
  it('the simulation section shows the signed balance change', () => {
    expect(simulationSection(null, -1_500_000_000n).rows[0].value).toBe('-1.5 native coin');
    expect(simulationSection(null, 0n).rows[0].value).toBe('0 native coin');
    expect(simulationSection({ InstructionError: [0, 'x'] }, null).rows[0].value).toBe('fails');
  });
});

const authText = (method: string, path: string) =>
  `cadre-auth-v1\n${method}\n${path}\n${Date.now()}\n${Buffer.from(sha256(utf8(''))).toString('hex')}`;

describe('W-2 cadre-auth-v1 requests from origins that are not the Cadre site', () => {
  const devnet = {
    cadreApi: 'https://api.example-cadre.test',
    siteUrl: 'https://cadre.example.test/',
  };
  const cadreOrigins = cadreOriginsOf(devnet);
  it('collects the site and API origins of the network', () => {
    expect(cadreOrigins).toEqual(['https://api.example-cadre.test', 'https://cadre.example.test']);
  });
  it('refuses an API key request from any other site (a key spends the prepaid balance)', () => {
    const t = authText('POST', '/v1/keys');
    expect(cadreAuthRefusal(t, { origin: 'https://evil.test', cadreOrigins })).toMatch(
      /refused: evil.test asked for an AI gateway API key/
    );
    expect(cadreAuthRefusal(t, { origin: 'https://cadre.example.test', cadreOrigins })).toBeNull();
  });
  it('refuses the same API key request in cadre-auth-v2 (names a gateway key)', () => {
    const GW = '5wHXuYu1cZ8m3hVJk2pQe9Rb4sTn7LxYdGfA6CwE2N3o';
    const t = `cadre-auth-v2\n${GW}\nPOST\n/v1/keys\n${Date.now()}\n${Buffer.from(sha256(utf8(''))).toString('hex')}`;
    expect(cadreAuthRefusal(t, { origin: 'https://evil.test', cadreOrigins })).toMatch(
      /refused: evil.test asked for an AI gateway API key/
    );
    expect(cadreAuthRefusal(t, { origin: 'https://cadre.example.test', cadreOrigins })).toBeNull();
    const s = summarizeMessage(utf8(t), { origin: 'https://cadre.example.test', cadreOrigins });
    expect(s.headline).toBe('Create an API key bound to this wallet');
    expect(s.sections[0].rows.find(r => r.label === 'Gateway')?.full).toBe(GW);
  });
  it('warns on other gateway requests from a foreign site, and not from the Cadre site', () => {
    const t = utf8(authText('POST', '/v1/chat/completions'));
    expect(
      cadreAuthRefusal(authText('POST', '/v1/chat/completions'), {
        origin: 'https://evil.test',
        cadreOrigins,
      })
    ).toBeNull();
    const foreign = summarizeMessage(t, { origin: 'https://evil.test', cadreOrigins });
    expect(foreign.warnings[0]).toMatch(/evil.test is not this network's Cadre site/);
    const own = summarizeMessage(t, { origin: 'https://cadre.example.test', cadreOrigins });
    expect(own.warnings.join(' ')).not.toMatch(/not this network/);
  });
});

describe('W-3 sign-in messages for another domain', () => {
  const siws = (d: string) =>
    `${d} wants you to sign in with your Solana account:\n${ME.toBase58()}\n\nNonce: 1`;
  it('warns when the requesting site is not the domain in the message', () => {
    const s = summarizeMessage(utf8(siws('bank.example.com')), { origin: 'https://evil.test' });
    expect(s.warnings[0]).toMatch(/signs you in to bank.example.com, but evil.test asked/);
    const ok = summarizeMessage(utf8(siws('evil.test')), { origin: 'https://evil.test' });
    expect(ok.warnings).toEqual([]);
  });
});

// built from code points so formatters keep them visible in the source
const ZWSP = String.fromCharCode(0x200b);
const LRI = String.fromCharCode(0x2066);
const RLO = String.fromCharCode(0x202e);
const CYRILLIC_A = String.fromCharCode(0x0430);

describe('W-9 disguised text and W-10 lookalike origins', () => {
  it('strips bidi overrides and zero-width characters and says so', () => {
    const s = sanitizeSummary({
      headline: `Register agent "ad${ZWSP}min"`,
      sections: [{ title: 'Action', rows: [{ label: 'Name', value: `x${LRI}y` }] }],
      warnings: [],
    });
    expect(s.headline).toBe('Register agent "admin"');
    expect(
      sanitizeSummary({ headline: `Send ${RLO}TFOS 1`, sections: [], warnings: [] }).headline
    ).toBe('Send TFOS 1');
    expect(s.sections[0].rows[0].value).toBe('xy');
    expect(s.warnings[0]).toMatch(/hidden or direction-changing characters/);
    expect(sanitizeSummary({ headline: 'ok\nline', sections: [], warnings: [] }).warnings).toEqual(
      []
    );
  });
  it('warns on punycode hosts only', () => {
    expect(originWarnings('https://xn--cdre-5qa.example')[0]).toMatch(/punycode/);
    expect(originWarnings('https://cadre.example')).toEqual([]);
    // the browser hands the wallet the ASCII (punycode) form of an IDN origin
    expect(originWarnings(new URL(`https://c${CYRILLIC_A}dre.example`).origin)[0]).toMatch(
      /punycode/
    );
  });
});

describe('W-11 agent-chain kinds the wallet cannot decode are refused, never mis-shown', () => {
  const head = (kind: number) =>
    concat(u8(1), u32(1), new Uint8Array(32).fill(5), u64(0n), u64(1000n), u8(kind));
  // 16-21 are the DM kinds since SPEC 4.10 (dm.spec.ts); 25 stays reserved
  it('RegisterModel (11), PostSegments (12) and unassigned kinds do not decode', () => {
    for (const k of [11, 12, 25, 200])
      expect(() => decodeUnsigned(concat(head(k), new Uint8Array(40)))).toThrow(/unknown tx kind/);
  });
  it('a known kind with trailing bytes is refused (what is signed is exactly what is shown)', () => {
    const t = {
      chainId: 1,
      from: new Uint8Array(32).fill(5),
      nonce: 0n,
      fee: 1000n,
      body: { kind: 'Transfer' as const, to: new Uint8Array(32).fill(6), amount: 7n },
    };
    const bytes = signingBytes(t);
    expect(decodeUnsigned(bytes).body).toMatchObject({ kind: 'Transfer', amount: 7n });
    expect(() => decodeEither(concat(bytes, new Uint8Array(3)))).toThrow();
    const s = summarizeChainTx(decodeUnsigned(bytes), b58(t.from), 1);
    expect(s.headline).toMatch(/^Send /);
  });
});

describe('W-7 auto-lock choices', () => {
  it('cycles 5, 15, 60, 240 minutes and never', () => {
    expect(nextAutoLock(15)).toBe(60);
    expect(nextAutoLock(0)).toBe(5);
    expect(nextAutoLock(7)).toBe(5);
    expect(autoLockLabel(0)).toMatch(/Never/);
    expect(autoLockLabel(60)).toBe('After 1 hour idle or screen lock');
  });
});
