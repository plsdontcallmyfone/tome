// LiteSVM flow and exploit tests for the tome mandate program, with the test exchange
// (programs/testamm) as the allowlisted venue. The exchange has hostile modes on purpose; every
// one of them must be stopped by the mandate's own checks, never by trusting the venue.
// Run: cd programs && anchor build && cd tests && npm install && npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PublicKey, Keypair, Transaction, SystemProgram, ComputeBudgetProgram, LAMPORTS_PER_SOL, Connection } = require('@solana/web3.js');
const { LiteSVM, Clock } = require('./litesvm-web3.cjs');
const anchor = require('@coral-xyz/anchor');
const BN = require('bn.js');
const spl = require('@solana/spl-token');

const TARGET = path.resolve(__dirname, '../target');
const WSOL = spl.NATIVE_MINT, TOK = spl.TOKEN_PROGRAM_ID, ATAP = spl.ASSOCIATED_TOKEN_PROGRAM_ID;
const pda = (seeds, prog) => PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === 'string' ? Buffer.from(s) : Buffer.isBuffer(s) ? s : s.toBuffer())), prog)[0];
const ata = (owner, mint, tp = TOK) => spl.getAssociatedTokenAddressSync(mint, owner, true, tp);
const le = (n, bytes) => { const b = Buffer.alloc(bytes); if (bytes === 8) b.writeBigUInt64LE(BigInt(n)); else b.writeUInt32LE(Number(n)); return b; };
const bn = (x) => new BN(x.toString());
const SOL = BigInt(LAMPORTS_PER_SOL);
const VAULT_RENT = 890_880n;

const idl = JSON.parse(fs.readFileSync(path.join(TARGET, 'idl/mandate.json')));
const ammIdl = JSON.parse(fs.readFileSync(path.join(TARGET, 'idl/testamm.json')));
const MP = new PublicKey(idl.address), AMM = new PublicKey(ammIdl.address);
const CONFIG = pda(['mconfig'], MP), POOLR = pda(['royalty'], MP);

const svm = new LiteSVM();
const admin = Keypair.generate(), user = Keypair.generate(), agent = Keypair.generate(), stranger = Keypair.generate();
const attestor = Keypair.generate(), buyback = Keypair.generate(), feeTo = Keypair.generate(), mintAuth = Keypair.generate();
const payeeA = Keypair.generate(), payeeB = Keypair.generate(), attacker = Keypair.generate();
const MINT = Keypair.generate().publicKey, MINT2 = Keypair.generate().publicKey;
const provider = new anchor.AnchorProvider(new Connection('http://127.0.0.1:1'), new anchor.Wallet(admin), {});
const mp = new anchor.Program(idl, provider);
const amm = new anchor.Program(ammIdl, provider);

let now = BigInt(Math.floor(Date.now() / 1000));
function setTime(t) { now = t; const c = svm.getClock(); svm.setClock(new Clock(c.slot + 10n, c.epochStartTimestamp, c.epoch, c.leaderScheduleEpoch, t)); }
async function send(ixs, signers) {
  ixs = await Promise.all(ixs);
  const tx = new Transaction();
  tx.recentBlockhash = svm.latestBlockhash();
  tx.feePayer = signers[0].publicKey;
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs);
  tx.sign(...signers);
  const r = svm.sendTransaction(tx);
  svm.expireBlockhash();
  if (typeof r.err === 'function') return { ok: false, err: String(r.err()), logs: r.meta().logs() };
  return { ok: true, logs: r.logs() };
}
async function ok(ixs, signers, label) {
  const r = await send(ixs, signers);
  if (!r.ok) assert.fail(`${label} failed: ${r.err}\n  ${r.logs.slice(-15).join('\n  ')}`);
  return r;
}
async function fails(ixs, signers, pattern, label) {
  const r = await send(ixs, signers);
  assert.equal(r.ok, false, `${label} should fail`);
  const text = r.logs.join('\n') + '\n' + r.err;
  if (pattern) assert.match(text, pattern, `${label}: expected ${pattern}\n${r.logs.slice(-10).join('\n')}`);
}
const tokenAmount = (k) => { const a = svm.getAccount(k); return a && a.data.length >= 72 ? Buffer.from(a.data).readBigUInt64LE(64) : 0n; };
const lamports = (k) => BigInt(svm.getBalance(k) ?? 0n);

// ---- raw account crafting (setup only; everything under test goes through real instructions)
function setMint(mint, decimals = 6) {
  const d = Buffer.alloc(spl.MINT_SIZE);
  spl.MintLayout.encode({ mintAuthorityOption: 1, mintAuthority: mintAuth.publicKey, supply: 10n ** 18n, decimals, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, d);
  svm.setAccount(mint, { lamports: Number(svm.minimumBalanceForRentExemption(BigInt(spl.MINT_SIZE))), data: d, owner: TOK, executable: false, rentEpoch: 0 });
}
const TA_RENT = 2_039_280n;
function setTokenAccount(addr, mint, owner, amount) {
  const native = mint.equals(WSOL);
  const d = Buffer.alloc(spl.ACCOUNT_SIZE);
  spl.AccountLayout.encode({ mint, owner, amount, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: native ? 1 : 0, isNative: native ? TA_RENT : 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, d);
  svm.setAccount(addr, { lamports: Number(TA_RENT + (native ? amount : 0n)), data: d, owner: TOK, executable: false, rentEpoch: 0 });
}

// ---- pool and mandate fixtures
const POOL = pda(['pool', MINT], AMM);
const POOL_BASE = ata(POOL, MINT), POOL_QUOTE = ata(POOL, WSOL);
function setPool(base, quote) { setTokenAccount(POOL_BASE, MINT, POOL, base); setTokenAccount(POOL_QUOTE, WSOL, POOL, quote); }

const ID = 1n;
const M = pda(['mandate', user.publicKey, le(ID, 8)], MP);
const V = pda(['vault', M], MP);
const VBASE = ata(V, MINT), VWSOL = ata(V, WSOL);

function limits(o = {}) {
  return {
    venues: 1, anyMint: false, nMints: 1, mints: [MINT, PublicKey.default, PublicKey.default, PublicKey.default],
    maxInPerTrade: bn(5n * SOL), windowCap: bn(30n * SOL), windowSecs: 3600, maxTradesPerWindow: 20, expiryTs: bn(0), paused: false, ...o,
  };
}
const terms = (o = {}) => ({ perfFeeBps: 1000, royaltyBps: 1000, settleIntervalSecs: 0, ...o });

function ammIx(dir, mode, amountIn, minOut, extra) {
  const data = amm.coder.instruction.encode('swap', { dir, mode, amountIn: bn(amountIn), minOut: bn(minOut) });
  const keys = [
    [V, true], [MINT, false], [VBASE, true], [VWSOL, true], [POOL, false], [POOL_BASE, true], [POOL_QUOTE, true],
    [TOK, false], [SystemProgram.programId, false], [extra ?? AMM, !!extra],
  ];
  return { data, rem: [{ pubkey: AMM, isWritable: false, isSigner: false }, ...keys.map(([pubkey, isWritable]) => ({ pubkey, isWritable, isSigner: false }))] };
}
function swapIx(side, amountIn, minOut, o = {}) {
  const { data, rem } = o.amm ?? ammIx(side, o.mode ?? 0, o.ammIn ?? amountIn, o.ammMinOut ?? 1, o.extra);
  return mp.methods.swap(o.venue ?? 0, side, bn(amountIn), bn(minOut), data).accountsStrict({
    agent: (o.signer ?? agent).publicKey, config: CONFIG, mandate: M, vault: V, mint: o.mint ?? MINT, baseAta: o.baseAta ?? VBASE, wsolAta: VWSOL,
    wsolMint: WSOL, baseTokenProgram: TOK, tokenProgram: TOK, associatedTokenProgram: ATAP, systemProgram: SystemProgram.programId,
  }).remainingAccounts(o.rem ?? rem).instruction();
}
const userOp = (name, amt, signer = user) => mp.methods[name](bn(amt)).accountsStrict({ user: signer.publicKey, mandate: M, vault: V, systemProgram: SystemProgram.programId }).instruction();
const userOnly = (name, args = [], signer = user) => mp.methods[name](...args).accountsStrict({ user: signer.publicKey, mandate: M }).instruction();
function settleIx(attributedBps, att = null) {
  return mp.methods.settle(attributedBps).accountsStrict({
    config: CONFIG, mandate: M, vault: V, pool: POOLR, buybackVault: buyback.publicKey, feeTo: feeTo.publicKey,
    attestor: att ? att.publicKey : null, systemProgram: SystemProgram.programId,
  }).instruction();
}
const decodeMandate = () => mp.coder.accounts.decode('mandate', Buffer.from(svm.getAccount(M).data));
const decodePool = () => mp.coder.accounts.decode('royaltyPool', Buffer.from(svm.getAccount(POOLR).data));

// ---- merkle (sorted-pair sha256, leaf = sha256("tome-royalty" || epoch || index || payee || amount))
const sha = (...b) => crypto.createHash('sha256').update(Buffer.concat(b)).digest();
const leaf = (epoch, index, payee, amount) => sha(Buffer.from('tome-royalty'), le(epoch, 8), le(index, 4), payee.toBuffer(), le(amount, 8));
const pair = (a, b) => (Buffer.compare(a, b) <= 0 ? sha(a, b) : sha(b, a));
function tree(leaves) {
  const layers = [leaves];
  while (layers.at(-1).length > 1) {
    const l = layers.at(-1), next = [];
    for (let i = 0; i < l.length; i += 2) next.push(i + 1 < l.length ? pair(l[i], l[i + 1]) : l[i]);
    layers.push(next);
  }
  const proof = (i) => { const p = []; for (let d = 0; d < layers.length - 1; d++) { const l = layers[d], j = i ^ 1; if (j < l.length) p.push(l[j]); i >>= 1; } return p; };
  return { root: layers.at(-1)[0], proof };
}

test('setup: config, pool, mandate, add_mint', async () => {
  svm.addProgramFromFile(MP, path.join(TARGET, 'deploy/mandate.so'));
  svm.addProgramFromFile(AMM, path.join(TARGET, 'deploy/testamm.so'));
  for (const k of [admin, user, agent, stranger, attestor, payeeA, payeeB, attacker]) svm.airdrop(k.publicKey, 100n * SOL);
  svm.airdrop(buyback.publicKey, SOL); svm.airdrop(feeTo.publicKey, SOL);
  setTime(now);
  setMint(MINT); setMint(MINT2); setMint(WSOL, 9); // native mint exists on every real cluster
  setPool(1_000_000_000_000n, 100n * SOL); // 1M tokens (6 dp) : 100 SOL
  const venues = [AMM, PublicKey.default, PublicKey.default, PublicKey.default];
  await ok([mp.methods.initConfig({ protocolBps: 1000, buybackVault: buyback.publicKey, attestor: attestor.publicKey, venues, maxRoyaltyBps: 2000, challengeSecs: 100 })
    .accountsStrict({ admin: admin.publicKey, config: CONFIG, pool: POOLR, systemProgram: SystemProgram.programId }).instruction()], [admin], 'init_config');
  await fails([mp.methods.open(bn(ID), agent.publicKey, feeTo.publicKey, limits(), terms({ royaltyBps: 2500 }), bn(10n * SOL))
    .accountsStrict({ user: user.publicKey, config: CONFIG, mandate: M, vault: V, systemProgram: SystemProgram.programId }).instruction()], [user], /BadTerms/, 'royalty above config cap');
  await ok([mp.methods.open(bn(ID), agent.publicKey, feeTo.publicKey, limits(), terms(), bn(10n * SOL))
    .accountsStrict({ user: user.publicKey, config: CONFIG, mandate: M, vault: V, systemProgram: SystemProgram.programId }).instruction()], [user], 'open');
  assert.equal(lamports(V), VAULT_RENT + 10n * SOL);
  await ok([mp.methods.addMint().accountsStrict({ payer: user.publicKey, mandate: M, vault: V, mint: MINT, vaultAta: VBASE, tokenProgram: TOK, associatedTokenProgram: ATAP, systemProgram: SystemProgram.programId }).instruction()], [user], 'add_mint');
  await fails([mp.methods.addMint().accountsStrict({ payer: user.publicKey, mandate: M, vault: V, mint: MINT2, vaultAta: ata(V, MINT2), tokenProgram: TOK, associatedTokenProgram: ATAP, systemProgram: SystemProgram.programId }).instruction()], [user], /MintNotAllowed/, 'add_mint for a mint outside the limits');
});

test('agent buys and sells inside the limits', async () => {
  const l0 = lamports(V);
  await ok([swapIx(0, 2n * SOL, 1n)], [agent], 'buy');
  const got = tokenAmount(VBASE);
  assert.ok(got > 0n, 'tokens bought');
  assert.equal(l0 - lamports(V), 2n * SOL, 'spent exactly amount_in (wSOL account rent came back)');
  assert.equal(svm.getAccount(VWSOL), null, 'wSOL account closed');
  const l1 = lamports(V);
  await ok([swapIx(1, got / 2n, 1n)], [agent], 'sell half');
  assert.ok(lamports(V) > l1, 'SOL came back');
  assert.equal(tokenAmount(VBASE), got - got / 2n);
  assert.equal(decodeMandate().trades.toNumber(), 2);
});

test('hostile venue: output routed to an attacker fails MinOut', async () => {
  const evil = ata(attacker.publicKey, MINT);
  setTokenAccount(evil, MINT, attacker.publicKey, 0n);
  await fails([swapIx(0, SOL, 1n, { mode: 1, extra: evil })], [agent], /MinOut/, 'output to attacker');
  assert.equal(tokenAmount(evil), 0n);
});

test('hostile venue: taking twice the input fails Overspent', async () => {
  await fails([swapIx(1, 1_000_000n, 1n, { mode: 2 })], [agent], /Overspent/, 'sell takes 2x');
});

test('hostile venue: a delegate left on the vault token account fails', async () => {
  await fails([swapIx(0, SOL, 1n, { mode: 3, extra: attacker.publicKey })], [agent], /Accounting/, 'delegate approved');
});

test('hostile venue: SOL pulled from the vault fails Overspent', async () => {
  await fails([swapIx(0, SOL, 1n, { mode: 4, extra: attacker.publicKey })], [agent], /Overspent/, 'system transfer out of vault');
});

test('venue and account allowlists', async () => {
  const { data, rem } = ammIx(0, 0, SOL, 1);
  const fake = [{ pubkey: SystemProgram.programId, isWritable: false, isSigner: false }, ...rem.slice(1)];
  await fails([swapIx(0, SOL, 1n, { amm: { data, rem: fake } })], [agent], /BadVenue/, 'non-allowlisted venue');
  await fails([swapIx(0, SOL, 1n, { venue: 1 })], [agent], /VenueNotAllowed/, 'venue bit not set');
  const other = ata(V, MINT2);
  setTokenAccount(other, MINT2, V, 5n);
  const rem2 = [...rem, { pubkey: other, isWritable: true, isSigner: false }];
  await fails([swapIx(0, SOL, 1n, { amm: { data, rem: rem2 } })], [agent], /ForeignVaultAccount/, 'extra vault token account passed');
  await fails([swapIx(0, SOL, 1n, { signer: stranger })], [stranger], /NotAgent/, 'stranger as agent');
});

test('limits: per-trade size, window trades, pause, expiry, kill switch', async () => {
  await fails([swapIx(0, 6n * SOL, 1n)], [agent], /TradeTooLarge/, 'above max_in_per_trade');
  await ok([userOnly('setLimits', [limits({ maxTradesPerWindow: 2 })])], [user], 'tighten window');
  await fails([swapIx(0, SOL / 10n, 1n)], [agent], /TooManyTrades/, 'third trade in the window');
  await ok([userOnly('setLimits', [limits({ paused: true })])], [user], 'pause');
  await fails([swapIx(0, SOL / 10n, 1n)], [agent], /Paused/, 'paused');
  await ok([userOnly('setLimits', [limits({ expiryTs: bn(now - 1n) })])], [user], 'expire');
  await fails([swapIx(0, SOL / 10n, 1n)], [agent], /Expired/, 'expired');
  await ok([userOnly('setLimits', [limits({ windowSecs: 1 })])], [user], 'restore');
  setTime(now + 5n);
  await ok([mp.methods.setConfig({ protocolBps: null, buybackVault: null, swapsPaused: true, attestor: null, venues: null, maxRoyaltyBps: null, challengeSecs: null, admin: null }).accountsStrict({ admin: admin.publicKey, config: CONFIG }).instruction()], [admin], 'kill switch on');
  await fails([swapIx(0, SOL / 10n, 1n)], [agent], /SwapsPaused/, 'kill switch');
  // withdrawals still work with everything off
  const before = lamports(user.publicKey);
  await ok([userOp('withdrawSol', SOL / 10n)], [user], 'withdraw while killed');
  assert.ok(lamports(user.publicKey) > before);
  await ok([mp.methods.setConfig({ protocolBps: null, buybackVault: null, swapsPaused: false, attestor: null, venues: null, maxRoyaltyBps: null, challengeSecs: null, admin: null }).accountsStrict({ admin: admin.publicKey, config: CONFIG }).instruction()], [admin], 'kill switch off');
});

test('only the user moves money out', async () => {
  await fails([userOp('withdrawSol', SOL, agent)], [agent], /Unauthorized|ConstraintSeeds|ConstraintHasOne/, 'agent withdraw');
  await fails([userOp('withdrawSol', SOL, stranger)], [stranger], /Unauthorized|ConstraintSeeds|ConstraintHasOne/, 'stranger withdraw');
  await fails([userOnly('setAgent', [stranger.publicKey], agent)], [agent], /Unauthorized|ConstraintSeeds|ConstraintHasOne/, 'agent rotates itself');
  await fails([mp.methods.setConfig({ protocolBps: 0, buybackVault: null, swapsPaused: null, attestor: null, venues: null, maxRoyaltyBps: null, challengeSecs: null, admin: null }).accountsStrict({ admin: stranger.publicKey, config: CONFIG }).instruction()], [stranger], /Unauthorized|ConstraintHasOne/, 'stranger edits config');
});

let royaltyPaid = 0n;
test('settle: performance fee and royalty on profit above the high-water mark', async () => {
  // baseline settle with no profit pays nothing
  // this mandate owes royalties (royalty_bps 1000), so even a 0-attributed settle needs the attestor:
  // otherwise the owner could settle at 0 first and erase the royalty on a gain
  await fails([settleIx(0)], [stranger], /Unauthorized/, 'settle(0) on a royalty mandate without the attestor');
  await fails([settleIx(0, stranger)], [stranger, stranger], /Unauthorized/, 'settle(0) on a royalty mandate signed by a stranger');
  await fails([settleIx(0)], [user], /Unauthorized/, 'the owner cannot settle a royalty mandate either');
  await ok([settleIx(0, attestor)], [attestor], 'attestor settles at a loss with 0 attributed');
  const m0 = decodeMandate();
  // make a profit: buy, then the pool's price doubles, then sell
  setTime(now + 10n);
  await ok([userOnly('setLimits', [limits({ maxInPerTrade: bn(50n * SOL), windowCap: bn(200n * SOL), windowSecs: 1 })])], [user], 'room for the profitable sell');
  await ok([swapIx(0, 4n * SOL, 1n)], [agent], 'buy before the move');
  setPool(tokenAmount(POOL_BASE), tokenAmount(POOL_QUOTE) * 4n);
  setTime(now + 20n);
  await ok([swapIx(1, tokenAmount(VBASE), 1n, { })], [agent], 'sell after the move');
  const m1 = decodeMandate();
  const eq = lamports(V) - VAULT_RENT;
  const pnl = eq + BigInt(m1.withdrawn) + BigInt(m1.feesAgent) + BigInt(m1.feesProtocol) + BigInt(m1.feesRoyalty) - BigInt(m1.deposited);
  const gain = pnl - BigInt(m0.hwm);
  assert.ok(gain > 0n, 'profitable');
  await fails([settleIx(5000)], [stranger], /Unauthorized/, 'attributed share without the attestor');
  await fails([settleIx(5000, stranger)], [stranger, stranger], /Unauthorized/, 'attributed share signed by a stranger');
  const pool0 = lamports(POOLR), bb0 = lamports(buyback.publicKey), ft0 = lamports(feeTo.publicKey);
  await ok([settleIx(5000, attestor)], [attestor], 'settle with half the profit attributed to ideas');
  const fee = gain * 1000n / 10000n, proto = fee * 1000n / 10000n, royalty = gain * 1000n * 5000n / 100000000n;
  assert.equal(lamports(POOLR) - pool0, royalty, 'royalty = 10% x 50% of the gain');
  assert.equal(lamports(buyback.publicKey) - bb0, proto, 'protocol share of the fee');
  assert.equal(lamports(feeTo.publicKey) - ft0, fee - proto, 'agent fee');
  assert.equal(BigInt(decodePool().totalIn), royalty);
  assert.equal(BigInt(decodeMandate().hwm), pnl, 'high-water mark moved to the old pnl');
  royaltyPaid = royalty;
  // settling again right away charges nothing (no new gain)
  const pool1 = lamports(POOLR);
  await ok([settleIx(5000, attestor)], [attestor], 'second settle');
  assert.equal(lamports(POOLR), pool1);
});

test('royalty epochs: allocation cap, challenge window, claims, no double claim', async () => {
  const a = royaltyPaid * 6n / 10n, b = royaltyPaid - a;
  const leaves = [leaf(0, 0, payeeA.publicKey, a), leaf(0, 1, payeeB.publicKey, b)];
  const local = tree(leaves);
  // parity: the root and proofs used for every claim below come from the service's own helper
  // (packages/sol/src/royalty.ts), so what tome posts and hands to authors is what the program accepts
  const ts = await import('../../packages/sol/src/royalty.ts');
  const built = ts.royaltyTree(0n, [{ index: 0, payee: payeeA.publicKey.toBytes(), amount: a }, { index: 1, payee: payeeB.publicKey.toBytes(), amount: b }]);
  assert.ok(built.root.equals(local.root), 'service root equals the reference tree');
  assert.equal(built.total, royaltyPaid);
  const t = { root: built.root, proof: (i) => built.proofs[i] };
  // an odd number of leaves (a carried node) must agree too
  const three = [0, 1, 2].map((i) => ({ index: i, payee: [payeeA, payeeB, stranger][i].publicKey.toBytes(), amount: BigInt(i + 1) }));
  const ref3 = tree(three.map((e) => leaf(7, e.index, new PublicKey(e.payee), e.amount)));
  const got3 = ts.royaltyTree(7n, three);
  assert.ok(got3.root.equals(ref3.root));
  for (const e of three) assert.ok(ts.verifyRoyaltyProof(got3.root, 7n, e, got3.proofs[e.index]));
  const E0 = pda(['epoch', le(0, 8)], MP);
  const post = (id, root, total) => mp.methods.postEpoch(bn(id), [...root], bn(total)).accountsStrict({ attestor: attestor.publicKey, config: CONFIG, pool: POOLR, epoch: pda(['epoch', le(id, 8)], MP), systemProgram: SystemProgram.programId }).instruction();
  await fails([post(0, t.root, royaltyPaid + 1n)], [attestor], /OverAllocated/, 'allocate more than came in');
  await fails([mp.methods.postEpoch(bn(0), [...t.root], bn(royaltyPaid)).accountsStrict({ attestor: stranger.publicKey, config: CONFIG, pool: POOLR, epoch: E0, systemProgram: SystemProgram.programId }).instruction()], [stranger], /Unauthorized/, 'stranger posts');
  await ok([post(0, t.root, royaltyPaid)], [attestor], 'post epoch 0');
  const claim = (index, payee, amount, proof, payer = stranger) => mp.methods.claim(bn(0), index, bn(amount), proof.map((p) => [...p])).accountsStrict({
    payer: payer.publicKey, pool: POOLR, epoch: E0, receipt: pda(['claim', le(0, 8), le(index, 4)], MP), payee, systemProgram: SystemProgram.programId,
  }).instruction();
  await fails([claim(0, payeeA.publicKey, a, t.proof(0))], [stranger], /WindowOpen/, 'claim inside the challenge window');
  setTime(now + 200n);
  await fails([claim(0, payeeA.publicKey, a + 1n, t.proof(0))], [stranger], /BadProof/, 'claim a larger amount');
  await fails([claim(0, stranger.publicKey, a, t.proof(0))], [stranger], /BadProof/, 'claim to the wrong payee');
  const pa = lamports(payeeA.publicKey);
  await ok([claim(0, payeeA.publicKey, a, t.proof(0))], [stranger], 'claim A');
  assert.equal(lamports(payeeA.publicKey) - pa, a);
  await fails([claim(0, payeeA.publicKey, a, t.proof(0))], [stranger], /already in use|0x0/, 'double claim');
  await ok([claim(1, payeeB.publicKey, b, t.proof(1))], [stranger], 'claim B');
  assert.equal(BigInt(decodePool().totalClaimed), royaltyPaid);
});

test('settle stays permissionless on a mandate with no royalty rate', async () => {
  const ID2 = 2n;
  const M2 = pda(['mandate', user.publicKey, le(ID2, 8)], MP);
  const V2 = pda(['vault', M2], MP);
  await ok([mp.methods.open(bn(ID2), agent.publicKey, feeTo.publicKey, limits(), terms({ royaltyBps: 0 }), bn(2n * SOL))
    .accountsStrict({ user: user.publicKey, config: CONFIG, mandate: M2, vault: V2, systemProgram: SystemProgram.programId }).instruction()], [user], 'open a zero-royalty mandate');
  const settle2 = (bps, att = null) => mp.methods.settle(bps).accountsStrict({
    config: CONFIG, mandate: M2, vault: V2, pool: POOLR, buybackVault: buyback.publicKey, feeTo: feeTo.publicKey,
    attestor: att ? att.publicKey : null, systemProgram: SystemProgram.programId,
  }).instruction();
  const pool0 = lamports(POOLR);
  await ok([settle2(0)], [stranger], 'anyone settles a zero-royalty mandate');
  await fails([settle2(5000)], [stranger], /Unauthorized/, 'attributed share still needs the attestor');
  setTime(now + 400n);
  await ok([settle2(5000, attestor)], [attestor], 'attestor settle on a zero-royalty mandate pays no royalty');
  assert.equal(lamports(POOLR), pool0);
});

test('user revokes; agent is dead; withdrawals still work', async () => {
  await ok([userOnly('revoke')], [user], 'revoke');
  await fails([swapIx(0, SOL / 10n, 1n)], [agent], /Revoked/, 'swap after revoke');
  const eq = lamports(V) - VAULT_RENT;
  await ok([userOp('withdrawSol', eq)], [user], 'withdraw everything');
  assert.equal(lamports(V), VAULT_RENT);
});
