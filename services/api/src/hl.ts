// Where a user's Hyperliquid trading stands. Since docs/KEYS.md N4 the way in is an imported key on the
// Keys page (trade-keys.ts): a Hyperliquid API key or an EVM private key, switched on by the user.
// The older connect flow below (the server makes an agent key, the user's own wallet signs approveAgent
// and approveBuilderFee) is kept for accounts made with it; the web app no longer offers it.
import { z } from "zod";
import { one, q, config } from "@tome/db";
import { approveAgentSpec, approveBuilderFeeSpec, baseUrlFor, ExchangeClient, InfoClient, userSignedTypedData, type Network } from "@tome/hl";
import { KeyError, keyState, liveAccount, newEvmAgent, noKeyMessage, seal } from "@tome/executor";

const AGENT_DAYS = 170; // Hyperliquid allows at most 180; renew before then

export async function hlStatus(userId: string) {
  const net = await config<Network>("hl.network");
  // the account live orders would use: an imported key that is on, else an older agent connection
  let a: any;
  try { a = await liveAccount(userId, "hyperliquid", net); } catch (e) {
    if (!(e instanceof KeyError)) throw e;
    return { network: net, connected: true, ready: false, why: e.message };
  }
  // an older connection that was started but never approved still shows, as not ready
  a ??= await one<any>("select * from accounts where user_id = $1 and venue = 'hyperliquid' and network = $2 and address <> 'practice' and trade_key_id is null and agent_address is not null order by created_at desc limit 1", [userId, net]);
  if (!a) return { network: net, connected: false, ready: false, why: noKeyMessage("hyperliquid") };
  let accountValueUsd: number | null = null;
  try {
    const st = await InfoClient.forNetwork(net).clearinghouseState(a.address);
    accountValueUsd = Number(st?.marginSummary?.accountValue ?? 0);
  } catch { /* venue unreachable: report unknown, not zero */ }
  if (keyState(a) === "on") {
    return { network: net, connected: true, address: a.address, agent: a.agent_address, agentValidUntil: a.agent_valid_until, builderFee: a.builder_fee_approved, accountValueUsd, ready: true, why: null, key: { id: a.trade_key_id, label: a.key_label, kind: a.key_kind } };
  }
  const agentOk = Boolean(a.agent_key_enc && a.agent_valid_until && new Date(a.agent_valid_until) > new Date());
  const ready = agentOk && Boolean(a.builder_fee_approved);
  return { network: net, connected: true, address: a.address, agent: a.agent_address, agentValidUntil: a.agent_valid_until, builderFee: a.builder_fee_approved, accountValueUsd, ready, why: ready ? null : noKeyMessage("hyperliquid") };
}

export async function hlConnectStart(userId: string, address: string) {
  const net = await config<Network>("hl.network");
  const isMainnet = net === "mainnet";
  const agent = newEvmAgent();
  const validUntil = Date.now() + AGENT_DAYS * 86400e3;
  const agentName = `tome valid_until ${validUntil}`;
  const nonce = Date.now();
  const builder = await config<string>("fees.builder_address");
  const perpTenthsBp = await config<number>("fees.hl_perp_builder_tenths_bp");
  const maxFeeRate = `${perpTenthsBp / 1000}%`; // 100 tenths of a bp = 0.1%
  await q(
    `insert into accounts (user_id, venue, network, address, agent_address, agent_key_enc, agent_name, agent_valid_until)
     values ($1,'hyperliquid',$2,$3,$4,$5,$6,to_timestamp($7 / 1000.0))
     on conflict (user_id, venue, network, address) do update set agent_address = excluded.agent_address, agent_key_enc = excluded.agent_key_enc,
       agent_name = excluded.agent_name, agent_valid_until = null, builder_fee_approved = null`,
    [userId, net, address.toLowerCase(), agent.address, seal(agent.privateKey), agentName, validUntil],
  );
  const aa = approveAgentSpec(agent.address, agentName, nonce);
  const bf = approveBuilderFeeSpec(builder, maxFeeRate, nonce + 1);
  return {
    network: net,
    agentAddress: agent.address,
    approveAgent: { nonce, ...userSignedTypedData(aa.action, aa.types, aa.primaryType, isMainnet) },
    approveBuilderFee: { nonce: nonce + 1, maxFeeRate, ...userSignedTypedData(bf.action, bf.types, bf.primaryType, isMainnet) },
  };
}

const Signed = z.object({ action: z.record(z.unknown()), nonce: z.number().int(), signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/) });
const Finish = z.object({ approveAgent: Signed, approveBuilderFee: Signed });

function splitSig(hex: string) {
  const h = hex.slice(2);
  let v = parseInt(h.slice(128, 130), 16);
  if (v < 27) v += 27;
  return { r: "0x" + h.slice(0, 64), s: "0x" + h.slice(64, 128), v };
}

export async function hlConnectFinish(userId: string, raw: unknown) {
  const b = Finish.parse(raw);
  const net = await config<Network>("hl.network");
  const a = await one<any>("select * from accounts where user_id = $1 and venue = 'hyperliquid' and network = $2 and agent_address is not null order by created_at desc limit 1", [userId, net]);
  if (!a) throw new Error("start the connection first");
  // relay only exactly what we issued
  if (String(b.approveAgent.action.agentAddress).toLowerCase() !== a.agent_address) throw new Error("agent address mismatch");
  if (b.approveAgent.action.type !== "approveAgent" || b.approveBuilderFee.action.type !== "approveBuilderFee") throw new Error("unexpected action");
  const builder = await config<string>("fees.builder_address");
  if (String(b.approveBuilderFee.action.builder).toLowerCase() !== builder.toLowerCase()) throw new Error("builder mismatch");
  const url = baseUrlFor(net);
  const r1 = await ExchangeClient.relayUserSigned(url, b.approveAgent.action as any, b.approveAgent.nonce, splitSig(b.approveAgent.signature) as any);
  if (r1.status !== "ok") return { ok: false, step: "approveAgent", response: r1 };
  await q("update accounts set agent_valid_until = to_timestamp($2 / 1000.0) where id = $1", [a.id, Number(String(a.agent_name).split("valid_until ")[1])]);
  const r2 = await ExchangeClient.relayUserSigned(url, b.approveBuilderFee.action as any, b.approveBuilderFee.nonce, splitSig(b.approveBuilderFee.signature) as any);
  if (r2.status !== "ok") return { ok: false, step: "approveBuilderFee", response: r2 };
  await q("update accounts set builder_fee_approved = $2 where id = $1", [a.id, String(b.approveBuilderFee.action.maxFeeRate)]);
  return { ok: true, status: await hlStatus(userId) };
}
