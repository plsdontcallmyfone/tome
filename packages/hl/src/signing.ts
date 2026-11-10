// Hyperliquid's two signing schemes, ported from the vendor's own Python SDK
// (hyperliquid/utils/signing.py, read 2026-09-22) and proven against the vendor's published
// test vectors in `verify-signing.ts`.
//
//   1. L1 actions (order, cancel, updateLeverage, createSubAccount, subAccountTransfer, ...)
//      msgpack the action, append the nonce and an optional vault address, keccak it, then
//      EIP-712 sign a "phantom agent" struct under a FIXED domain: name "Exchange", version
//      "1", chainId 1337, verifyingContract 0x0. The 1337 is not a real chain; it is a
//      constant in the scheme, and the mainnet/testnet split lives in `source` ("a"/"b")
//      instead, which is what stops a testnet signature being replayed on mainnet.
//
//   2. User-signed actions (approveAgent, usdSend, withdraw3, usdClassTransfer, ...)
//      ordinary EIP-712 over the action itself, under domain name
//      "HyperliquidSignTransaction", with the environment carried in the signed
//      `hyperliquidChain` field ("Mainnet" / "Testnet").
import { packb, MsgpackValue } from "./msgpack";
import { keccak, recoverAddress, signDigest, typedDataDigest, Eip712Domain, Signature, TypedField } from "./eip712";

export type Action = { [key: string]: MsgpackValue };

export const MAINNET_API_URL = "https://api.hyperliquid.xyz";
/** From the vendor's own `hyperliquid/utils/constants.py` (`TESTNET_API_URL`) and restated in
 *  the docs: "All example API calls use the mainnet url (https://api.hyperliquid.xyz), but you
 *  can make the same requests against testnet using the corresponding url
 *  (https://api.hyperliquid-testnet.xyz)". */
export const TESTNET_API_URL = "https://api.hyperliquid-testnet.xyz";

export function addressToBytes(address: string): Buffer {
  const h = address.startsWith("0x") ? address.slice(2) : address;
  const b = Buffer.from(h, "hex");
  if (b.length !== 20) throw new Error(`not a 20-byte address: ${address}`);
  return b;
}

/** `action_hash` in signing.py. `vaultAddress` is the sub-account or vault being acted for. */
export function actionHash(
  action: Action,
  vaultAddress: string | null,
  nonce: number | bigint,
  expiresAfter: number | bigint | null
): Buffer {
  const parts: Buffer[] = [packb(action)];
  const nonceBuf = Buffer.alloc(8);
  nonceBuf.writeBigUInt64BE(BigInt(nonce));
  parts.push(nonceBuf);
  if (vaultAddress === null) {
    parts.push(Buffer.from([0x00]));
  } else {
    parts.push(Buffer.from([0x01]));
    parts.push(addressToBytes(vaultAddress));
  }
  if (expiresAfter !== null && expiresAfter !== undefined) {
    // Yes, a 0x00 byte and then the value. That is what the vendor's code does; it is not a
    // typo mirrored by accident. Changing it would break every signature with an expiry.
    parts.push(Buffer.from([0x00]));
    const expBuf = Buffer.alloc(8);
    expBuf.writeBigUInt64BE(BigInt(expiresAfter));
    parts.push(expBuf);
  }
  return keccak(Buffer.concat(parts));
}

const L1_DOMAIN: Eip712Domain = {
  name: "Exchange",
  version: "1",
  chainId: 1337,
  verifyingContract: "0x0000000000000000000000000000000000000000",
};

const AGENT_FIELDS: TypedField[] = [
  { name: "source", type: "string" },
  { name: "connectionId", type: "bytes32" },
];

/** The exact 32-byte digest an L1 action is signed over. Exposed separately so a caller can
 *  recover the signer locally before sending (see `recoverAddress`). */
export function l1Digest(
  action: Action,
  vaultAddress: string | null,
  nonce: number | bigint,
  expiresAfter: number | bigint | null,
  isMainnet: boolean
): Buffer {
  const hash = actionHash(action, vaultAddress, nonce, expiresAfter);
  const phantomAgent = { source: isMainnet ? "a" : "b", connectionId: hash };
  return typedDataDigest(L1_DOMAIN, "Agent", AGENT_FIELDS, phantomAgent);
}

export function signL1Action(
  privateKeyHex: string,
  action: Action,
  vaultAddress: string | null,
  nonce: number | bigint,
  expiresAfter: number | bigint | null,
  isMainnet: boolean
): Signature {
  return signDigest(l1Digest(action, vaultAddress, nonce, expiresAfter, isMainnet), privateKeyHex);
}

/**
 * Who signed an L1 action: the address the {r, s, v} recovers to over the same digest `signL1Action`
 * signs. This is how a server that holds no key checks a signature made on the user's device before it
 * relays the action. Lowercase 0x address. Throws on a malformed signature.
 */
export function recoverL1Signer(
  action: Action,
  vaultAddress: string | null,
  nonce: number | bigint,
  expiresAfter: number | bigint | null,
  isMainnet: boolean,
  sig: Signature
): string {
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(String(sig?.r)) || !/^0x[0-9a-fA-F]{1,64}$/.test(String(sig?.s)) || (sig.v !== 27 && sig.v !== 28)) {
    throw new Error("not a signature: expected { r, s, v } with hex r and s and v of 27 or 28");
  }
  return recoverAddress(l1Digest(action, vaultAddress, nonce, expiresAfter, isMainnet), sig).toLowerCase();
}

/** The chain id the wallet signs under for user-signed actions. The vendor's SDK hardcodes
 *  "0x66eee" (421614, Arbitrum Sepolia) and the docs note it "can be any chain": it is part of
 *  the signed domain, not a network the transaction touches. Nothing is submitted to Arbitrum
 *  by any of these actions. */
export const USER_SIGNED_CHAIN_ID_HEX = "0x66eee";

export function signUserSignedAction(
  privateKeyHex: string,
  action: Action,
  payloadTypes: TypedField[],
  primaryType: string,
  isMainnet: boolean
): { signature: Signature; action: Action } {
  const enriched: Action = {
    ...action,
    signatureChainId: USER_SIGNED_CHAIN_ID_HEX,
    hyperliquidChain: isMainnet ? "Mainnet" : "Testnet",
  };
  const domain: Eip712Domain = {
    name: "HyperliquidSignTransaction",
    version: "1",
    chainId: parseInt(USER_SIGNED_CHAIN_ID_HEX, 16),
    verifyingContract: "0x0000000000000000000000000000000000000000",
  };
  const signature = signDigest(
    typedDataDigest(domain, primaryType, payloadTypes, enriched as Record<string, unknown>),
    privateKeyHex
  );
  return { signature, action: enriched };
}

// Sign-type tables, copied field for field from signing.py. The field ORDER is part of the
// EIP-712 type string, so reordering any of these silently changes the digest.
export const APPROVE_AGENT_SIGN_TYPES: TypedField[] = [
  { name: "hyperliquidChain", type: "string" },
  { name: "agentAddress", type: "address" },
  { name: "agentName", type: "string" },
  { name: "nonce", type: "uint64" },
];

export const APPROVE_BUILDER_FEE_SIGN_TYPES: TypedField[] = [
  { name: "hyperliquidChain", type: "string" },
  { name: "maxFeeRate", type: "string" },
  { name: "builder", type: "address" },
  { name: "nonce", type: "uint64" },
];

/** EIP-712 typed data for a user-signed action, in the JSON shape `eth_signTypedData_v4`, viem and
 *  Privy's `signTypedData` take. The user's own wallet (Privy embedded or the tome extension) signs
 *  this; the server only relays the signature. */
export function userSignedTypedData(
  action: Action,
  payloadTypes: TypedField[],
  primaryType: string,
  isMainnet: boolean
): { domain: Eip712Domain; types: Record<string, TypedField[]>; primaryType: string; message: Record<string, unknown>; action: Action } {
  const enriched: Action = {
    ...action,
    signatureChainId: USER_SIGNED_CHAIN_ID_HEX,
    hyperliquidChain: isMainnet ? "Mainnet" : "Testnet",
  };
  const domain: Eip712Domain = {
    name: "HyperliquidSignTransaction",
    version: "1",
    chainId: parseInt(USER_SIGNED_CHAIN_ID_HEX, 16),
    verifyingContract: "0x0000000000000000000000000000000000000000",
  };
  const message: Record<string, unknown> = {};
  for (const f of payloadTypes) message[f.name] = (enriched as Record<string, unknown>)[f.name];
  return {
    domain,
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      [primaryType]: payloadTypes,
    },
    primaryType,
    message,
    action: enriched,
  };
}

export const USD_SEND_SIGN_TYPES: TypedField[] = [
  { name: "hyperliquidChain", type: "string" },
  { name: "destination", type: "string" },
  { name: "amount", type: "string" },
  { name: "time", type: "uint64" },
];

export const WITHDRAW_SIGN_TYPES: TypedField[] = [
  { name: "hyperliquidChain", type: "string" },
  { name: "destination", type: "string" },
  { name: "amount", type: "string" },
  { name: "time", type: "uint64" },
];

export const USD_CLASS_TRANSFER_SIGN_TYPES: TypedField[] = [
  { name: "hyperliquidChain", type: "string" },
  { name: "amount", type: "string" },
  { name: "toPerp", type: "bool" },
  { name: "nonce", type: "uint64" },
];

// ------------------------------------------------------------------ wire number formatting

/** `float_to_wire` in signing.py: at most 8 decimals, trailing zeroes stripped, no "-0".
 *  Hyperliquid's signing docs call out trailing zeroes as a common cause of bad signatures. */
export function floatToWire(x: number): string {
  const rounded = x.toFixed(8);
  if (Math.abs(Number(rounded) - x) >= 1e-12) {
    throw new Error(`float_to_wire causes rounding: ${x}`);
  }
  let out = rounded === "-0.00000000" ? "0" : rounded;
  if (out.includes(".")) {
    out = out.replace(/0+$/, "").replace(/\.$/, "");
  }
  if (out === "-0") out = "0";
  return out;
}

/** `float_to_int(x, 8)`, used for integer-valued fields inside hashed actions. */
export function floatToIntForHashing(x: number): number {
  const withDecimals = x * 1e8;
  if (Math.abs(Math.round(withDecimals) - withDecimals) >= 1e-3) {
    throw new Error(`float_to_int causes rounding: ${x}`);
  }
  return Math.round(withDecimals);
}
