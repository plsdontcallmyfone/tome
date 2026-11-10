import { test, expect } from "vitest";
// Proves this repo's Hyperliquid signing implementation byte for byte against the vendor's own
// published test vectors, offline, with no network call and no funds anywhere near it.
//
// Source of every expected value below: hyperliquid-dex/hyperliquid-python-sdk,
// `tests/signing_test.py` on master, fetched 2026-09-22. Nothing here is a number this repo
// invented: each assertion is a line from that file. If Hyperliquid changes the scheme, these
// vectors stop matching and this script fails loudly rather than a live order failing with
// "User or API Wallet 0x... does not exist", which is what a wrong signature actually looks
// like (per Hyperliquid's own signing docs).
//
import { actionHash, floatToIntForHashing, floatToWire, signL1Action, signUserSignedAction, USD_SEND_SIGN_TYPES, WITHDRAW_SIGN_TYPES, Action } from "../src/signing";
import { privateKeyToAddress, recoverAddress } from "../src/eip712";
import { l1Digest } from "../src/signing";

const TEST_KEY = "0x0123456789012345678901234567890123456789012345678901234567890123";

let passed = 0;
let failed = 0;

function check(name: string, got: unknown, want: unknown) {
  const g = typeof got === "string" ? got : JSON.stringify(got);
  const w = typeof want === "string" ? want : JSON.stringify(want);
  if (g === w) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}\n        got  ${g}\n        want ${w}`);
  }
}

interface OrderWire {
  a: number;
  b: boolean;
  p: string;
  s: string;
  r: boolean;
  t: any;
  c?: string;
}

function orderAction(wires: OrderWire[]): Action {
  return { type: "order", orders: wires as any, grouping: "na" };
}

function limitOrder(asset: number, isBuy: boolean, px: number, sz: number, tif: string, cloid?: string): OrderWire {
  const w: OrderWire = {
    a: asset,
    b: isBuy,
    p: floatToWire(px),
    s: floatToWire(sz),
    r: false,
    t: { limit: { tif } },
  };
  if (cloid) w.c = cloid;
  return w;
}

function sigTriple(s: { r: string; s: string; v: number }) {
  return `${s.r} ${s.s} ${s.v}`;
}

console.log("Hyperliquid signing vectors (source: hyperliquid-python-sdk tests/signing_test.py)\n");

// test_phantom_agent_creation_matches_production
{
  const action = orderAction([limitOrder(4, true, 1670.1, 0.0147, "Ioc")]);
  const hash = actionHash(action, null, 1677777606040, null);
  check(
    "phantom agent connectionId",
    `0x${hash.toString("hex")}`,
    "0x0fcbeda5ae3c4950a548021552a4fea2226858c4453571bf3f24ba017eac2908"
  );
}

// test_l1_action_signing_matches
{
  const action: Action = { type: "dummy", num: floatToIntForHashing(1000) };
  check(
    "l1 dummy action, mainnet",
    sigTriple(signL1Action(TEST_KEY, action, null, 0, null, true)),
    "0x53749d5b30552aeb2fca34b530185976545bb22d0b3ce6f62e31be961a59298 0x755c40ba9bf05223521753995abb2f73ab3229be8ec921f350cb447e384d8ed8 27"
  );
  check(
    "l1 dummy action, testnet",
    sigTriple(signL1Action(TEST_KEY, action, null, 0, null, false)),
    "0x542af61ef1f429707e3c76c5293c80d01f74ef853e34b76efffcb57e574f9510 0x17b8b32f086e8cdede991f1e2c529f5dd5297cbe8128500e00cbaf766204a613 28"
  );
}

// test_l1_action_signing_order_matches
{
  const action = orderAction([limitOrder(1, true, 100, 100, "Gtc")]);
  check(
    "l1 order, mainnet",
    sigTriple(signL1Action(TEST_KEY, action, null, 0, null, true)),
    "0xd65369825a9df5d80099e513cce430311d7d26ddf477f5b3a33d2806b100d78e 0x2b54116ff64054968aa237c20ca9ff68000f977c93289157748a3162b6ea940e 28"
  );
  check(
    "l1 order, testnet",
    sigTriple(signL1Action(TEST_KEY, action, null, 0, null, false)),
    "0x82b2ba28e76b3d761093aaded1b1cdad4960b3af30212b343fb2e6cdfa4e3d54 0x6b53878fc99d26047f4d7e8c90eb98955a109f44209163f52d8dc4278cbbd9f5 27"
  );
}

// test_l1_action_signing_order_with_cloid_matches
{
  const action = orderAction([
    limitOrder(1, true, 100, 100, "Gtc", "0x00000000000000000000000000000001"),
  ]);
  check(
    "l1 order with cloid, mainnet",
    sigTriple(signL1Action(TEST_KEY, action, null, 0, null, true)),
    "0x41ae18e8239a56cacbc5dad94d45d0b747e5da11ad564077fcac71277a946e3 0x3c61f667e747404fe7eea8f90ab0e76cc12ce60270438b2058324681a00116da 27"
  );
  check(
    "l1 order with cloid, testnet",
    sigTriple(signL1Action(TEST_KEY, action, null, 0, null, false)),
    "0xeba0664bed2676fc4e5a743bf89e5c7501aa6d870bdb9446e122c9466c5cd16d 0x7f3e74825c9114bc59086f1eebea2928c190fdfbfde144827cb02b85bbe90988 28"
  );
}

// test_l1_action_signing_matches_with_vault -- the sub-account path this product depends on
{
  const action: Action = { type: "dummy", num: floatToIntForHashing(1000) };
  const vault = "0x1719884eb866cb12b2287399b15f7db5e7d775ea";
  check(
    "l1 action with vaultAddress, mainnet",
    sigTriple(signL1Action(TEST_KEY, action, vault, 0, null, true)),
    "0x3c548db75e479f8012acf3000ca3a6b05606bc2ec0c29c50c515066a326239 0x4d402be7396ce74fbba3795769cda45aec00dc3125a984f2a9f23177b190da2c 28"
  );
  check(
    "l1 action with vaultAddress, testnet",
    sigTriple(signL1Action(TEST_KEY, action, vault, 0, null, false)),
    "0xe281d2fb5c6e25ca01601f878e4d69c965bb598b88fac58e475dd1f5e56c362b 0x7ddad27e9a238d045c035bc606349d075d5c5cd00a6cd1da23ab5c39d4ef0f60 27"
  );
}

// test_l1_action_signing_tpsl_order_matches
{
  const wire: OrderWire = {
    a: 1,
    b: true,
    p: floatToWire(100),
    s: floatToWire(100),
    r: false,
    t: { trigger: { isMarket: true, triggerPx: floatToWire(103), tpsl: "sl" } },
  };
  const action = orderAction([wire]);
  check(
    "l1 tpsl order, mainnet",
    sigTriple(signL1Action(TEST_KEY, action, null, 0, null, true)),
    "0x98343f2b5ae8e26bb2587daad3863bc70d8792b09af1841b6fdd530a2065a3f9 0x6b5bb6bb0633b710aa22b721dd9dee6d083646a5f8e581a20b545be6c1feb405 27"
  );
  check(
    "l1 tpsl order, testnet",
    sigTriple(signL1Action(TEST_KEY, action, null, 0, null, false)),
    "0x971c554d917c44e0e1b6cc45d8f9404f32172a9d3b3566262347d0302896a2e4 0x206257b104788f80450f8e786c329daa589aa0b32ba96948201ae556d5637eac 28"
  );
}

// test_float_to_int_for_hashing
{
  check("floatToIntForHashing(123123123123)", floatToIntForHashing(123123123123), 12312312312300000000);
  check("floatToIntForHashing(0.00001231)", floatToIntForHashing(0.00001231), 1231);
  check("floatToIntForHashing(1.033)", floatToIntForHashing(1.033), 103300000);
  let threw = false;
  try {
    floatToIntForHashing(0.000012312312);
  } catch {
    threw = true;
  }
  check("floatToIntForHashing(0.000012312312) rejects", threw, true);
}

// test_sign_usd_transfer_action -- user-signed scheme
{
  const { signature } = signUserSignedAction(
    TEST_KEY,
    { destination: "0x5e9ee1089755c3435139848e47e6635505d5a13a", amount: "1", time: 1687816341423 },
    USD_SEND_SIGN_TYPES,
    "HyperliquidTransaction:UsdSend",
    false
  );
  check(
    "usdSend user-signed, testnet",
    sigTriple(signature),
    "0x637b37dd731507cdd24f46532ca8ba6eec616952c56218baeff04144e4a77073 0x11a6a24900e6e314136d2592e2f8d502cd89b7c15b198e1bee043c9589f9fad7 27"
  );
}

// test_sign_withdraw_from_bridge_action
{
  const { signature } = signUserSignedAction(
    TEST_KEY,
    { destination: "0x5e9ee1089755c3435139848e47e6635505d5a13a", amount: "1", time: 1687816341423 },
    WITHDRAW_SIGN_TYPES,
    "HyperliquidTransaction:Withdraw",
    false
  );
  check(
    "withdraw3 user-signed, testnet",
    sigTriple(signature),
    "0x8363524c799e90ce9bc41022f7c39b4e9bdba786e5f9c72b20e43e1462c37cf9 0x58b1411a775938b83e29182e8ef74975f9054c8e97ebf5ec2dc8d51bfc893881 28"
  );
}

// test_create_sub_account_action
{
  const action: Action = { type: "createSubAccount", name: "example" };
  check(
    "createSubAccount, mainnet",
    sigTriple(signL1Action(TEST_KEY, action, null, 0, null, true)),
    "0x51096fe3239421d16b671e192f574ae24ae14329099b6db28e479b86cdd6caa7 0xb71f7d293af92d3772572afb8b102d167a7cef7473388286bc01f52a5c5b423 27"
  );
  check(
    "createSubAccount, testnet",
    sigTriple(signL1Action(TEST_KEY, action, null, 0, null, false)),
    "0xa699e3ed5c2b89628c746d3298b5dc1cca604694c2c855da8bb8250ec8014a5b 0x53f1b8153a301c72ecc655b1c315d64e1dcea3ee58921fd7507e35818fcc1584 28"
  );
}

// test_sub_account_transfer_action
{
  const action: Action = {
    type: "subAccountTransfer",
    subAccountUser: "0x1d9470d4b963f552e6f671a81619d395877bf409",
    isDeposit: true,
    usd: 10,
  };
  check(
    "subAccountTransfer, mainnet",
    sigTriple(signL1Action(TEST_KEY, action, null, 0, null, true)),
    "0x43592d7c6c7d816ece2e206f174be61249d651944932b13343f4d13f306ae602 0x71a926cb5c9a7c01c3359ec4c4c34c16ff8107d610994d4de0e6430e5cc0f4c9 28"
  );
  check(
    "subAccountTransfer, testnet",
    sigTriple(signL1Action(TEST_KEY, action, null, 0, null, false)),
    "0xe26574013395ad55ee2f4e0575310f003c5bb3351b5425482e2969fa51543927 0xefb08999196366871f919fd0e138b3a7f30ee33e678df7cfaf203e25f0a4278 28"
  );
}

// test_schedule_cancel_action -- covers an action with and without an optional field, which is
// where msgpack map-length encoding would go wrong if the encoder were sloppy
{
  check(
    "scheduleCancel (no time), mainnet",
    sigTriple(signL1Action(TEST_KEY, { type: "scheduleCancel" }, null, 0, null, true)),
    "0x6cdfb286702f5917e76cd9b3b8bf678fcc49aec194c02a73e6d4f16891195df9 0x6557ac307fa05d25b8d61f21fb8a938e703b3d9bf575f6717ba21ec61261b2a0 27"
  );
  check(
    "scheduleCancel (no time), testnet",
    sigTriple(signL1Action(TEST_KEY, { type: "scheduleCancel" }, null, 0, null, false)),
    "0xc75bb195c3f6a4e06b7d395acc20bbb224f6d23ccff7c6a26d327304e6efaeed 0x342f8ede109a29f2c0723bd5efb9e9100e3bbb493f8fb5164ee3d385908233df 28"
  );
  check(
    "scheduleCancel (with time), mainnet",
    sigTriple(signL1Action(TEST_KEY, { type: "scheduleCancel", time: 123456789 }, null, 0, null, true)),
    "0x609cb20c737945d070716dcc696ba030e9976fcf5edad87afa7d877493109d55 0x16c685d63b5c7a04512d73f183b3d7a00da5406ff1f8aad33f8ae2163bab758b 28"
  );
  check(
    "scheduleCancel (with time), testnet",
    sigTriple(signL1Action(TEST_KEY, { type: "scheduleCancel", time: 123456789 }, null, 0, null, false)),
    "0x4e4f2dbd4107c69783e251b7e1057d9f2b9d11cee213441ccfa2be63516dc5bc 0x706c656b23428c8ba356d68db207e11139ede1670481a9e01ae2dfcdb0e1a678 27"
  );
}

// Round-trip: recover the signer from one of the vendor's own known-good signatures and check
// it is the address this repo derives from the same key. This closes the loop the vendor's
// vectors leave open (they assert signature bytes, not who they recover to), and it is the
// exact check worth running before any live send, because Hyperliquid reports a bad signature
// only as "User or API Wallet 0x... does not exist" naming whoever it recovered to instead.
{
  const action: Action = { type: "dummy", num: floatToIntForHashing(1000) };
  const sig = signL1Action(TEST_KEY, action, null, 0, null, false);
  const digest = l1Digest(action, null, 0, null, false);
  check(
    "recovered signer == derived address",
    recoverAddress(digest, sig).toLowerCase(),
    privateKeyToAddress(TEST_KEY).toLowerCase()
  );
}


// tome additions: builder fee wiring and wallet-signable typed data must agree with the server-side signer.
import { approveBuilderFeeSpec, orderAction as buildOrderAction } from "../src/actions";
import { userSignedTypedData } from "../src/signing";
import { typedDataDigest } from "../src/eip712";

test("python SDK signing vectors", () => {
  expect(failed).toBe(0);
  expect(passed).toBeGreaterThan(10);
});

test("approveBuilderFee typed data matches the server signer", () => {
  const spec = approveBuilderFeeSpec("0x8C967E73E7B15087c42A10D344cFf4c96D877f1D", "0.1%", 1700000000000);
  const td = userSignedTypedData(spec.action, spec.types, spec.primaryType, false);
  const { signature } = signUserSignedAction(TEST_KEY, spec.action, spec.types, spec.primaryType, false);
  const digest = typedDataDigest(td.domain, td.primaryType, spec.types, td.message);
  expect(recoverAddress(digest, signature).toLowerCase()).toBe(privateKeyToAddress(TEST_KEY).toLowerCase());
  expect(td.message.builder).toBe("0x8c967e73e7b15087c42a10d344cff4c96d877f1d");
  expect(td.message.hyperliquidChain).toBe("Testnet");
});

test("order builder fee is range-checked and lowercased", () => {
  const a = buildOrderAction([], "na", { b: "0xABCDEF0000000000000000000000000000000001", f: 100 }) as any;
  expect(a.builder).toEqual({ b: "0xabcdef0000000000000000000000000000000001", f: 100 });
  expect(Object.keys(a)).toEqual(["type", "orders", "grouping", "builder"]);
  expect(() => buildOrderAction([], "na", { b: "0x1", f: 1001 })).toThrow();
});

// ---- docs/VAULT.md V2: trigger orders built here, and signatures made on another device checked here
import { triggerOrderWire, limitOrderWire } from "../src/actions";
import { recoverL1Signer } from "../src/signing";

test("triggerOrderWire builds the wire of the vendor's tpsl vector, key order included", () => {
  // the order in the python SDK's test_l1_action_signing_tpsl_order_matches: sell 100 of asset 1 at 100, stop at 103
  const w = triggerOrderWire({ asset: 1, isBuy: true, px: 100, sz: 100, triggerPx: 103, tpsl: "sl", isMarket: true, reduceOnly: false });
  expect(JSON.stringify(w)).toBe(JSON.stringify({ a: 1, b: true, p: "100", s: "100", r: false, t: { trigger: { isMarket: true, triggerPx: "103", tpsl: "sl" } } }));
  // a stop is reduce-only unless told otherwise
  expect(triggerOrderWire({ asset: 4, isBuy: false, px: 2400, sz: 0.01, triggerPx: 2450.5, tpsl: "sl" })).toMatchObject({ r: true, t: { trigger: { isMarket: true, triggerPx: "2450.5", tpsl: "sl" } } });
});

test("recoverL1Signer names the key that signed an action, and only for the exact action and nonce", () => {
  const action = buildOrderAction([
    limitOrderWire({ asset: 4, isBuy: true, px: 2500, sz: 0.01, tif: "Ioc" }),
    triggerOrderWire({ asset: 4, isBuy: false, px: 2200, sz: 0.01, triggerPx: 2250, tpsl: "sl" }),
    triggerOrderWire({ asset: 4, isBuy: false, px: 2900, sz: 0.01, triggerPx: 2950, tpsl: "tp" }),
  ], "normalTpsl");
  const nonce = 1731000000000;
  const sig = signL1Action(TEST_KEY, action, null, nonce, null, false);
  const me = privateKeyToAddress(TEST_KEY).toLowerCase();
  expect(recoverL1Signer(action, null, nonce, null, false, sig)).toBe(me);
  // a JSON round trip (how the action travels to the device and back) keeps the hash
  expect(recoverL1Signer(JSON.parse(JSON.stringify(action)), null, nonce, null, false, sig)).toBe(me);
  expect(recoverL1Signer(action, null, nonce + 1, null, false, sig)).not.toBe(me);
  expect(recoverL1Signer(action, null, nonce, null, true, sig)).not.toBe(me);
  expect(() => recoverL1Signer(action, null, nonce, null, false, { r: "zz", s: sig.s, v: 27 })).toThrow(/not a signature/);
  expect(() => recoverL1Signer(action, null, nonce, null, false, { ...sig, v: 1 })).toThrow(/not a signature/);
});
