// EVM testnet swaps through Uniswap v3 (lane 2c), end to end on local anvil forks of Sepolia (port 12241) and
// Base Sepolia (port 12242): request, approve (prepare the exact transactions), sign with the REAL device vault
// (packages/vault signEvmTx), verify, relay to the fork, record the fill from the Transfer logs; then close
// (sell back) through the approve pre-transaction. A throwaway key is made in memory here and funded with
// anvil_setBalance; nothing touches a real network except the forks reading public testnet state.
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/executor test (needs anvil on PATH)
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import net from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { createPublicClient, http, parseAbi, parseTransaction, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { q, one, config } from "@tome/db";
import type { Action, Limits } from "@tome/core";
import { createVault, memoryStorage } from "@tome/vault";
import {
  requestTrade, approveTrade, submitTrade, requestClose, needsSignature, verifySubmission, SubmitError, setEvmEthUsd, evmNet, evmQuote, evmTokens, execute, markFor,
  type SignRequest, type TradeView, type EvmSign, type Prepared,
} from "../src/index.ts";

// several public upstreams per network: a fork that does not come up on one is retried on the next
const FORKS = {
  sepolia: { port: 12241, upstreams: ["https://ethereum-sepolia-rpc.publicnode.com", "https://sepolia.gateway.tenderly.co", "https://1rpc.io/sepolia"], env: "TOME_EVM_RPC_SEPOLIA" },
  "base-sepolia": { port: 12242, upstreams: ["https://sepolia.base.org", "https://base-sepolia-rpc.publicnode.com"], env: "TOME_EVM_RPC_BASE_SEPOLIA" },
} as const;
type Net = keyof typeof FORKS;
const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const ETH_USD = 3000;
const limits: Limits = { budgetUsd: 200, maxPerTradeUsd: 50, maxLeverage: 1, maxRuns: 1 };

const hasAnvil = (() => { try { execFileSync("anvil", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const procs: ChildProcess[] = [];
const portFree = (port: number) => new Promise<boolean>((res) => {
  const s = net.connect(port, "127.0.0.1");
  s.once("connect", () => { s.destroy(); res(false); });
  s.once("error", () => res(true));
});
async function rpc(port: number, method: string, params: unknown[]) {
  const r = await fetch(`http://127.0.0.1:${port}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j: any = await r.json();
  if (j.error) throw new Error(JSON.stringify(j.error));
  return j.result;
}

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  if (!hasAnvil) return;
  for (const [name, f] of Object.entries(FORKS)) {
    // ports are owned: never take one something else is listening on
    if (!(await portFree(f.port))) throw new Error(`port ${f.port} is in use; the EVM fork test needs it`);
    let up = false;
    for (const upstream of f.upstreams) {
      const p = spawn("anvil", ["--fork-url", upstream, "--port", String(f.port), "--host", "127.0.0.1", "--silent"], { stdio: "ignore" });
      procs.push(p);
      for (let i = 0; i < 60 && p.exitCode === null && !up; i++) {
        try { await rpc(f.port, "eth_chainId", []); await rpc(f.port, "eth_getBalance", ["0x0000000000000000000000000000000000000001", "latest"]); up = true; } catch { await new Promise((r) => setTimeout(r, 500)); }
      }
      if (up) break;
      if (p.pid && p.exitCode === null) process.kill(p.pid, "SIGTERM"); // our own child, by PID
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!up) throw new Error(`no anvil fork of ${name} came up on port ${f.port}`);
    process.env[f.env] = `http://127.0.0.1:${f.port}`;
  }
  setEvmEthUsd(async () => ETH_USD);
}, 180_000);

afterAll(() => {
  setEvmEthUsd(null);
  for (const p of procs) if (p.pid && p.exitCode === null) process.kill(p.pid, "SIGTERM"); // our own children, by PID
});

/** A user with one registered EVM signer for `network` (what services/api/src/trade-keys.ts stores) and a vault on the "device". */
async function setup(network: Net) {
  const userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`ev${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  const secret = `0x${Buffer.from(secp256k1.utils.randomPrivateKey()).toString("hex")}`;
  const vault = createVault(memoryStorage());
  await vault.create("correct horse battery");
  const pub = await vault.importKey({ kind: "evm_pk", secret, label: "Fork key", network: `evm:${network}` });
  const address = pub.address.toLowerCase();
  const keyId = (await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled, proven_at) values ($1,'evm_pk','Fork key',$2,$3,'extension',true,now()) returning id", [userId, `evm:${network}`, address]))!.id;
  const accountId = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'evm',$2,$3,$3,$4) returning id", [userId, network, address, keyId]))!.id;
  await rpc(FORKS[network].port, "anvil_setBalance", [address, "0x8ac7230489e80000"]); // 10 ETH
  // a second key in the same vault, never registered: it must not be able to sign for this account
  const other = await vault.importKey({ kind: "evm_pk", secret: `0x${Buffer.from(secp256k1.utils.randomPrivateKey()).toString("hex")}`, label: "Other", network: `evm:${network}` });
  return { userId, vault, keyId: pub.id, otherKeyId: other.id, address, accountId };
}

const buy = (network: Net, token: string, usd: number, over: Partial<Action> = {}): Action => ({
  id: `e-${Math.random().toString(36).slice(2)}`, venue: "evm", network, kind: "buy", market: token, size: { usd }, stopPct: 10, targetPct: 20, label: `Buy $${usd}`, ...over,
});
const approve = async (id: string, userId: string) => {
  const r = await approveTrade(id, userId);
  if (!needsSignature(r)) throw new Error(`expected a payload to sign, got ${r.status}: ${JSON.stringify((r as TradeView).result)}`);
  return r as SignRequest;
};
const client = (network: Net) => createPublicClient({ transport: http(`http://127.0.0.1:${FORKS[network].port}`) });

describe.skipIf(!hasAnvil)("EVM through Uniswap v3 on anvil forks", () => {
  test("allowlisted chains only: an unknown network or a config chain id that is not the network's is refused", async () => {
    await expect(evmNet("mainnet")).rejects.toThrow(/Arbitrum, Base and Ethereum only/);
    await expect(evmNet("optimism")).rejects.toThrow(/Arbitrum, Base and Ethereum only/);
    const was = await config<number>("evm.sepolia.chain_id");
    await q("update config set value = '1' where key = 'evm.sepolia.chain_id'");
    try { await expect(evmNet("sepolia")).rejects.toThrow(/refusing/); } finally { await q("update config set value = $1 where key = 'evm.sepolia.chain_id'", [JSON.stringify(was)]); }
  });

  test("tokens and quotes for the chat tools", async () => {
    // with no network named only the mainnets are offered (Live = mainnet); a testnet still answers when named
    const t = await evmTokens();
    expect(t.map((n) => n.chainId)).toEqual([42161, 8453, 1]);
    expect((await evmTokens("sepolia")).map((n) => n.chainId)).toEqual([11155111]);
    const sep = await evmNet("sepolia");
    const qd = await evmQuote({ network: "sepolia", token: sep.usdc, side: "buy", usd: 10 });
    expect(qd.tokens).toBeGreaterThan(0);
    expect(qd.pay).toBe("ETH");
    const base = await evmNet("base-sepolia");
    const qb = await evmQuote({ network: "base-sepolia", token: base.usdc, side: "buy", usd: 10 });
    expect(qb.feeTier).toBe(3000); // the dust tiers are dropped
  }, 60_000);

  test("practice: a quote-only fill and close, no key", async () => {
    const { userId } = await setup("sepolia");
    const sep = await evmNet("sepolia");
    const r = await requestTrade({ userId, source: "chat", mode: "practice", action: buy("sepolia", sep.usdc, 10), limits, plan: "practice buy" });
    expect(r.order).toMatchObject({ venue: "evm", network: "sepolia", plugin: "uniswap", mode: "practice" });
    const done = (await approveTrade(r.id, userId)) as TradeView;
    expect(done.status).toBe("executed");
    const pos = await one<any>("select * from positions where id = $1", [done.result.positionId]);
    expect(pos).toMatchObject({ venue: "evm", network: "sepolia", mode: "practice" });
    expect(await markFor(pos)).toBeGreaterThan(0);
    const c = await requestClose({ userId, source: "chat", positionIds: [pos.id], reason: "test", plan: "close" });
    const closed = (await approveTrade(c!.id, userId)) as TradeView;
    expect(closed.status).toBe("executed");
    const after = await one<any>("select closed_at, pnl_usd from positions where id = $1", [pos.id]);
    expect(after.closed_at).not.toBeNull();
    // practice USDC: $10 out on the open, cost + P&L back on the close; the pool fee is inside the quote, so no fee rows
    const l = await q<any>("select kind, amount_usd::float8 as amt from practice_ledger where user_id = $1 and position_id = $2 order by id", [userId, pos.id]);
    expect(l.map((x) => x.kind)).toEqual(["open", "close"]);
    expect(l[0].amt).toBe(-10);
    expect(l[1].amt).toBeCloseTo(Math.max(0, 10 + Number(after.pnl_usd)), 5);
  }, 90_000);

  for (const network of ["sepolia", "base-sepolia"] as const) {
    test(`${network}: buy USDC with ETH, refuse a wrong signer and a tampered tx, then sell it back through the approve`, async () => {
      const s = await setup(network);
      const n = await evmNet(network);
      const c = client(network);
      const r = await requestTrade({ userId: s.userId, source: "chat", mode: "live", action: buy(network, n.usdc, 20), limits, plan: "fork test buy" });
      expect(r.order).toMatchObject({ venue: "evm", network, plugin: "uniswap", key_address: s.address, account_id: s.accountId });
      expect(r.quote.route).toContain("ETH -> USDC");

      const a = await approve(r.id, s.userId);
      const sign = a.sign as unknown as EvmSign;
      expect(sign).toMatchObject({ venue: "evm", network, keyAddress: s.address, chainId: n.chainId });
      expect(sign.txs).toHaveLength(1); // ETH in: no approve
      expect(sign.txs[0]!.to.toLowerCase()).toBe(n.router.toLowerCase());
      expect(sign.txs[0]!.data.slice(0, 10)).toBe("0x5ae401dc"); // multicall(deadline, bytes[])
      expect(sign.txs[0]!.data).toContain("04e45aaf"); // exactInputSingle without deadline
      expect(BigInt(sign.txs[0]!.value)).toBeGreaterThan(0n);
      expect(a.summary.join(" ")).toContain("only fire while a device");

      // the vault will not sign this swap with another key (its output goes to the registered key, not to it)
      await expect(s.vault.signEvmTx({ keyId: s.otherKeyId, network, txs: sign.txs })).rejects.toThrow(/another address/);
      // a key the account does not know signs the exact fields anyway (outside the vault): refused, nothing changes
      const stranger = privateKeyToAccount(`0x${Buffer.from(secp256k1.utils.randomPrivateKey()).toString("hex")}`);
      const wrong = await Promise.all(sign.txs.map((t) => stranger.signTransaction({ type: "eip1559", chainId: t.chainId, nonce: t.nonce, to: t.to, data: t.data, value: BigInt(t.value), gas: BigInt(t.gas), maxFeePerGas: BigInt(t.maxFeePerGas), maxPriorityFeePerGas: BigInt(t.maxPriorityFeePerGas) })));
      await expect(submitTrade(r.id, s.userId, { signedTxs: wrong })).rejects.toThrow(/was not signed by/);
      // the right key signs something else (more gas): refused
      const tampered = await s.vault.signEvmTx({ keyId: s.keyId, network, txs: sign.txs.map((t) => ({ ...t, gas: `0x${(BigInt(t.gas) + 1n).toString(16)}` })) });
      await expect(submitTrade(r.id, s.userId, { signedTxs: tampered })).rejects.toThrow(/not the one tome prepared/);
      await expect(submitTrade(r.id, s.userId, { signedTxs: [] })).rejects.toThrow(SubmitError);
      expect((await one<any>("select status, submitted_at from trade_requests where id = $1", [r.id]))).toMatchObject({ status: "approved", submitted_at: null });

      const signed = await s.vault.signEvmTx({ keyId: s.keyId, network, txs: sign.txs });
      const done = await submitTrade(r.id, s.userId, { signedTxs: signed });
      expect(done.status).toBe("executed");
      const pos = await one<any>("select * from positions where id = $1", [done.result.positionId]);
      expect(pos).toMatchObject({ venue: "evm", network, mode: "live", side: "long", market: n.usdc.toLowerCase() });
      const held = await c.readContract({ address: n.usdc, abi: ERC20, functionName: "balanceOf", args: [s.address as Hex] });
      expect(held).toBe(BigInt(Math.round(Number(pos.size) * 1e6)));
      expect(Number(pos.stop_px)).toBeCloseTo(Number(pos.entry_px) * 0.9, 9);
      const order = await one<any>("select * from orders where account_id = $1 and status = 'filled'", [s.accountId]);
      expect(order.venue).toBe("evm");

      // sell it back: the USDC needs an approve of the router first, then the swap unwraps WETH to the wallet
      const ethBefore = await c.getBalance({ address: s.address as Hex });
      const cr = await requestClose({ userId: s.userId, source: "chat", positionIds: [pos.id], reason: "fork test close", plan: "close it" });
      expect(cr!.order).toMatchObject({ plugin: "uniswap", network });
      const ca = await approve(cr!.id, s.userId);
      const cs = ca.sign as unknown as EvmSign;
      expect(cs.txs.map((t) => t.kind)).toEqual(["approve", "swap"]);
      expect(cs.txs[0]!.to.toLowerCase()).toBe(n.usdc.toLowerCase());
      expect(cs.txs[0]!.data.slice(0, 10)).toBe("0x095ea7b3");
      expect(cs.txs[1]!.nonce).toBe(cs.txs[0]!.nonce + 1);
      expect(cs.txs[1]!.data).toContain("49404b7c"); // unwrapWETH9
      const csigned = await s.vault.signEvmTx({ keyId: s.keyId, network, txs: cs.txs });
      expect(parseTransaction(csigned[0] as Hex).chainId).toBe(n.chainId);
      const cdone = await submitTrade(cr!.id, s.userId, { signedTxs: csigned });
      expect(cdone.status).toBe("executed");
      const after = await one<any>("select * from positions where id = $1", [pos.id]);
      expect(after.closed_at).not.toBeNull();
      expect(Number(after.exit_px)).toBeGreaterThan(0);
      expect(await c.readContract({ address: n.usdc, abi: ERC20, functionName: "balanceOf", args: [s.address as Hex] })).toBe(0n);
      // the wallet got ETH back (more than the gas it paid)
      expect(await c.getBalance({ address: s.address as Hex })).toBeGreaterThan(ethBefore);
    }, 180_000);
  }

  test("sepolia: buy WETH with USDC goes through the approve pre-transaction on the open", async () => {
    const s = await setup("sepolia");
    const n = await evmNet("sepolia");
    const c = client("sepolia");
    // first get some USDC
    const r1 = await requestTrade({ userId: s.userId, source: "chat", mode: "live", action: buy("sepolia", n.usdc, 30), limits, plan: "get USDC" });
    const a1 = await approve(r1.id, s.userId);
    expect((await submitTrade(r1.id, s.userId, { signedTxs: await s.vault.signEvmTx({ keyId: s.keyId, network: "sepolia", txs: (a1.sign as any).txs }) })).status).toBe("executed");
    // then spend USDC on WETH: approve first, swap second, the WETH lands in the wallet (no unwrap)
    const r2 = await requestTrade({ userId: s.userId, source: "chat", mode: "live", action: buy("sepolia", n.weth, 10), limits, plan: "buy WETH with USDC" });
    expect(r2.quote.route).toContain("USDC -> WETH");
    const a2 = await approve(r2.id, s.userId);
    const t2 = (a2.sign as unknown as EvmSign).txs;
    expect(t2.map((t) => t.kind)).toEqual(["approve", "swap"]);
    expect(BigInt(t2[1]!.value)).toBe(0n);
    const done = await submitTrade(r2.id, s.userId, { signedTxs: await s.vault.signEvmTx({ keyId: s.keyId, network: "sepolia", txs: t2 }) });
    expect(done.status).toBe("executed");
    const pos = await one<any>("select * from positions where id = $1", [done.result.positionId]);
    expect(pos.market).toBe(n.weth.toLowerCase());
    const weth = await c.readContract({ address: n.weth, abi: ERC20, functionName: "balanceOf", args: [s.address as Hex] });
    expect(weth).toBe(BigInt(Math.round(Number(pos.size) * 1e18)));
    // the price recorded is in USD per WETH near the mark the test set (the fork pools are testnet-priced)
    expect(Number(pos.entry_px)).toBeGreaterThan(ETH_USD * 0.9);
    expect(Number(pos.entry_px)).toBeLessThan(ETH_USD * 1.1);
  }, 180_000);

  test("verify refuses extra, unreadable and missing signed transactions", async () => {
    const s = await setup("sepolia");
    const n = await evmNet("sepolia");
    const r = await requestTrade({ userId: s.userId, source: "chat", mode: "live", action: buy("sepolia", n.usdc, 5), limits, plan: "verify test" });
    const a = await approve(r.id, s.userId);
    const p = { sign: a.sign, summary: a.summary, ctx: { plugin: "uniswap" } } as unknown as Prepared;
    const good = await s.vault.signEvmTx({ keyId: s.keyId, network: "sepolia", txs: (a.sign as any).txs });
    expect(() => verifySubmission(p, { signedTxs: good })).not.toThrow();
    expect(() => verifySubmission(p, { signedTxs: [...good, ...good] })).toThrow(SubmitError);
    expect(() => verifySubmission(p, { signedTxs: ["0xdeadbeef"] })).toThrow(SubmitError);
    expect(() => verifySubmission(p, {})).toThrow(SubmitError);
  }, 90_000);
});

// leave nothing open in tome_test: the engine's watcher prices every open position, and these need a network each
afterAll(async () => {
  await q(
    `update positions p set closed_at = now(), exit_px = entry_px, pnl_usd = 0 from accounts a join users u on u.id = a.user_id
      where a.id = p.account_id and p.closed_at is null and u.username like 'ev%'`,
  );
});
