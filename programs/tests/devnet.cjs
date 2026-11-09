// Devnet setup and a real mandate round trip. Idempotent: reuses keys in ~/.config/tome/devnet/.
// Run: node devnet.cjs setup   (config, test token, pool)
//      node devnet.cjs cycle   (open, add_mint, buy, sell, settle, withdraw with a fresh user)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Connection, Keypair, PublicKey, SystemProgram, Transaction, ComputeBudgetProgram, LAMPORTS_PER_SOL, sendAndConfirmTransaction } = require('@solana/web3.js');
const anchor = require('@coral-xyz/anchor');
const BN = require('bn.js');
const spl = require('@solana/spl-token');

const RPC = process.env.TOME_SOL_RPC ?? 'https://api.devnet.solana.com';
const conn = new Connection(RPC, 'confirmed');
const DIR = path.join(os.homedir(), '.config/tome/devnet');
fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
const kp = (name) => {
  const f = path.join(DIR, name + '.json');
  if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600, flag: 'wx' });
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, 'utf8'))));
};
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(os.homedir(), '.config/tome/devnet-deployer.json'), 'utf8'))));
const attestor = kp('attestor'), treasury = kp('treasury'), mintKp = kp('test-mint');
const TARGET = path.resolve(__dirname, '../target');
const idl = JSON.parse(fs.readFileSync(path.join(TARGET, 'idl/mandate.json')));
const ammIdl = JSON.parse(fs.readFileSync(path.join(TARGET, 'idl/testamm.json')));
const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(deployer), { commitment: 'confirmed' });
const mp = new anchor.Program(idl, provider), amm = new anchor.Program(ammIdl, provider);
const MP = mp.programId, AMM = amm.programId, WSOL = spl.NATIVE_MINT, TOK = spl.TOKEN_PROGRAM_ID, ATAP = spl.ASSOCIATED_TOKEN_PROGRAM_ID;
const pda = (seeds, prog) => PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === 'string' ? Buffer.from(s) : Buffer.isBuffer(s) ? s : s.toBuffer())), prog)[0];
const ata = (o, m) => spl.getAssociatedTokenAddressSync(m, o, true, TOK);
const le64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const CONFIG = pda(['mconfig'], MP), POOLR = pda(['royalty'], MP);
const MINT = mintKp.publicKey, POOL = pda(['pool', MINT], AMM), POOL_BASE = ata(POOL, MINT), POOL_QUOTE = ata(POOL, WSOL);
const SOL = LAMPORTS_PER_SOL;

async function send(ixs, signers, label) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1000 }), ...ixs);
  const sig = await sendAndConfirmTransaction(conn, tx, signers, { commitment: 'confirmed' });
  console.log(label.padEnd(28), sig);
  return sig;
}

async function setup() {
  if (!(await conn.getAccountInfo(CONFIG))) {
    const venues = [AMM, PublicKey.default, PublicKey.default, PublicKey.default];
    await send([await mp.methods.initConfig({ protocolBps: 1000, buybackVault: treasury.publicKey, attestor: attestor.publicKey, venues, maxRoyaltyBps: 2000, challengeSecs: 600 })
      .accountsStrict({ admin: deployer.publicKey, config: CONFIG, pool: POOLR, systemProgram: SystemProgram.programId }).instruction()], [deployer], 'init_config');
  } else console.log('config exists'.padEnd(28), CONFIG.toBase58());
  if (!(await conn.getAccountInfo(MINT))) {
    const rent = await spl.getMinimumBalanceForRentExemptMint(conn);
    await send([
      SystemProgram.createAccount({ fromPubkey: deployer.publicKey, newAccountPubkey: MINT, lamports: rent, space: spl.MINT_SIZE, programId: TOK }),
      spl.createInitializeMint2Instruction(MINT, 6, deployer.publicKey, null, TOK),
    ], [deployer, mintKp], 'create test mint');
  }
  if (!(await conn.getAccountInfo(POOL_BASE))) {
    await send([
      spl.createAssociatedTokenAccountIdempotentInstruction(deployer.publicKey, POOL_BASE, POOL, MINT, TOK, ATAP),
      spl.createAssociatedTokenAccountIdempotentInstruction(deployer.publicKey, POOL_QUOTE, POOL, WSOL, TOK, ATAP),
      spl.createMintToInstruction(MINT, POOL_BASE, deployer.publicKey, 1_000_000_000_000n, [], TOK),
      SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: POOL_QUOTE, lamports: 10 * SOL }),
      spl.createSyncNativeInstruction(POOL_QUOTE, TOK),
    ], [deployer], 'seed pool 1M : 10 SOL');
  }
  const out = { network: 'devnet', mandate: MP.toBase58(), testamm: AMM.toBase58(), config: CONFIG.toBase58(), royaltyPool: POOLR.toBase58(), attestor: attestor.publicKey.toBase58(), treasury: treasury.publicKey.toBase58(), testMint: MINT.toBase58(), pool: POOL.toBase58(), poolBase: POOL_BASE.toBase58(), poolQuote: POOL_QUOTE.toBase58() };
  fs.writeFileSync(path.join(__dirname, '..', 'devnet.json'), JSON.stringify(out, null, 2) + '\n');
  console.log(out);
}

async function cycle() {
  const user = Keypair.generate(), agent = Keypair.generate();
  await send([SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: user.publicKey, lamports: 1.5 * SOL }), SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: agent.publicKey, lamports: 0.05 * SOL })], [deployer], 'fund test user + agent');
  const id = BigInt(Date.now());
  const M = pda(['mandate', user.publicKey, le64(id)], MP), V = pda(['vault', M], MP), VBASE = ata(V, MINT), VWSOL = ata(V, WSOL);
  const limits = { venues: 1, anyMint: false, nMints: 1, mints: [MINT, PublicKey.default, PublicKey.default, PublicKey.default], maxInPerTrade: new BN(0.5 * SOL), windowCap: new BN(5 * SOL), windowSecs: 3600, maxTradesPerWindow: 20, expiryTs: new BN(0), paused: false };
  await send([await mp.methods.open(new BN(id.toString()), agent.publicKey, treasury.publicKey, limits, { perfFeeBps: 1000, royaltyBps: 1000, settleIntervalSecs: 0 }, new BN(1 * SOL))
    .accountsStrict({ user: user.publicKey, config: CONFIG, mandate: M, vault: V, systemProgram: SystemProgram.programId }).instruction()], [user], 'open mandate (1 SOL)');
  await send([await mp.methods.addMint().accountsStrict({ payer: user.publicKey, mandate: M, vault: V, mint: MINT, vaultAta: VBASE, tokenProgram: TOK, associatedTokenProgram: ATAP, systemProgram: SystemProgram.programId }).instruction()], [user], 'add_mint');
  const swap = async (side, amountIn, label) => {
    const data = amm.coder.instruction.encode('swap', { dir: side, mode: 0, amountIn: new BN(amountIn.toString()), minOut: new BN(1) });
    const keys = [[V, true], [MINT, false], [VBASE, true], [VWSOL, true], [POOL, false], [POOL_BASE, true], [POOL_QUOTE, true], [TOK, false], [SystemProgram.programId, false], [AMM, false]];
    const rem = [{ pubkey: AMM, isWritable: false, isSigner: false }, ...keys.map(([pubkey, isWritable]) => ({ pubkey, isWritable, isSigner: false }))];
    return send([await mp.methods.swap(0, side, new BN(amountIn.toString()), new BN(1), data).accountsStrict({
      agent: agent.publicKey, config: CONFIG, mandate: M, vault: V, mint: MINT, baseAta: VBASE, wsolAta: VWSOL, wsolMint: WSOL, baseTokenProgram: TOK, tokenProgram: TOK, associatedTokenProgram: ATAP, systemProgram: SystemProgram.programId,
    }).remainingAccounts(rem).instruction()], [agent], label);
  };
  await swap(0, 0.2 * SOL, 'agent buys 0.2 SOL');
  const bal = BigInt((await conn.getTokenAccountBalance(VBASE)).value.amount);
  await swap(1, bal / 2n, 'agent sells half');
  await send([await mp.methods.settle(0).accountsStrict({ config: CONFIG, mandate: M, vault: V, pool: POOLR, buybackVault: treasury.publicKey, feeTo: treasury.publicKey, attestor: attestor.publicKey, systemProgram: SystemProgram.programId }).instruction()], [user, attestor], 'settle (attestor signed: this mandate has a royalty rate)');
  const eq = (await conn.getBalance(V)) - 890_880;
  await send([await mp.methods.withdrawSol(new BN(eq)).accountsStrict({ user: user.publicKey, mandate: M, vault: V, systemProgram: SystemProgram.programId }).instruction()], [user], 'user withdraws all SOL');
  const m = await mp.account.mandate.fetch(M);
  console.log({ mandate: M.toBase58(), trades: m.trades.toString(), deposited: m.deposited.toString(), withdrawn: m.withdrawn.toString(), tokensLeftInVault: (await conn.getTokenAccountBalance(VBASE)).value.uiAmountString });
}

(process.argv[2] === 'cycle' ? cycle() : setup()).catch((e) => { console.error(e.message ?? e); if (e.logs) console.error(e.logs.slice(-12).join('\n')); process.exit(1); });
