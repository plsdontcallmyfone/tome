// EVM side: key derivation (BIP-44 m/44'/60'/0'/0/i), EIP-712 signatures that match tome's
// Hyperliquid signer byte for byte, personal_sign, and the plain-words typed-data summaries.
import { bytesToHex, hexToBytes, recoverMessageAddress } from 'viem';
import { describe, expect, it } from 'vitest';

import { evmKeyFromMnemonic } from '../core/vault';
import {
  evmAddressOf,
  parseTypedData,
  personalSign,
  personalText,
  signTypedData,
  summarizeTypedData,
} from '../evm';
import hl from './fixtures/hl-user-signed.json';

// the standard public test phrase; its accounts never hold funds
const TEST_PHRASE = 'test test test test test test test test test test test junk';

describe('EVM accounts', () => {
  it("m/44'/60'/0'/0/i gives the well-known test addresses", () => {
    expect(evmAddressOf(evmKeyFromMnemonic(TEST_PHRASE, 0))).toBe(
      '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
    );
    expect(evmAddressOf(evmKeyFromMnemonic(TEST_PHRASE, 1))).toBe(
      '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
    );
    expect(bytesToHex(evmKeyFromMnemonic(TEST_PHRASE, 0))).toBe(hl.privateKey);
  });
});

describe('EIP-712 matches @tome/hl', () => {
  const key = hexToBytes(hl.privateKey as `0x${string}`);
  for (const v of hl.vectors)
    it(v.typedData.primaryType, () => {
      const sig = signTypedData(parseTypedData(JSON.stringify(v.typedData)), key);
      const { r, s, v: recId } = v.signature as { r: string; s: string; v: number };
      expect(sig).toBe(
        `0x${r.replace(/^0x/, '').padStart(64, '0')}${s.replace(/^0x/, '').padStart(64, '0')}${recId.toString(16)}`
      );
    });
});

describe('personal_sign', () => {
  it('signs EIP-191 over text and over hex bytes', async () => {
    const key = evmKeyFromMnemonic(TEST_PHRASE, 0);
    const addr = evmAddressOf(key);
    const sig = personalSign('hello tome', key);
    expect(await recoverMessageAddress({ message: 'hello tome', signature: sig })).toBe(addr);
    const hexSig = personalSign('0x68656c6c6f', key);
    expect(await recoverMessageAddress({ message: 'hello', signature: hexSig })).toBe(addr);
    expect(personalText('0x68656c6c6f')).toBe('hello');
    expect(personalText('0x0001')).toBeNull();
  });
});

describe('typed-data summaries', () => {
  const me = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
  it('Hyperliquid approveAgent and approveBuilderFee in plain words', () => {
    const a = summarizeTypedData(parseTypedData(hl.vectors[0].typedData), me);
    expect(a.headline).toBe('Let tome trade for this account');
    expect(a.sections[0].rows[0].value).toMatch(
      /^Lets tome trade for this account\. It cannot withdraw\. Valid until \w{3} \d{1,2}, \d{4}\.$/
    );
    expect(a.warnings).toEqual([]);
    const b = summarizeTypedData(parseTypedData(hl.vectors[1].typedData), me);
    expect(b.headline).toBe('Let 0x2222...2222 charge up to 0.1% per trade');
  });
  it('other Hyperliquid actions warn; unknown typed data lists its fields', () => {
    const withdraw = { ...hl.vectors[0].typedData, primaryType: 'HyperliquidTransaction:Withdraw' };
    expect(summarizeTypedData(parseTypedData(withdraw), me).warnings[0]).toMatch(
      /does not decode in full: it may move funds/
    );
    const permit = {
      domain: { name: 'Token', chainId: 1 },
      types: { Permit: [{ name: 'spender', type: 'address' }] },
      primaryType: 'Permit',
      message: { spender: '0x3333333333333333333333333333333333333333' },
    };
    const s = summarizeTypedData(parseTypedData(permit), me);
    expect(s.headline).toBe('Sign Permit for Token');
    expect(s.sections[0].rows[0].label).toBe('spender');
  });
  it('rejects malformed typed data', () => {
    expect(() => parseTypedData('{}')).toThrow(/types, primaryType and message/);
  });
});
