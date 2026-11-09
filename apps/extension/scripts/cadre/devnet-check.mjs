// Read-only live check of the rework's pages against the Cadre public devnet
// (~/pearl-sol/docs/DEVNET.md): a fresh throwaway key (random, never printed, holds nothing)
// on the "Cadre Devnet" preset, headless Chromium with a throwaway profile. Nothing is sent: the buy
// and the sell stop at the empty wallet (the sell route is probed directly), Jobs I evaluate reads
// the evaluator index, and the AI pages read the devnet gateway (prepaid balance, wallet-signed
// GET /v1/keys; signing a read moves nothing).
// TESTBOX=1 adds one write against the test box's cadre-api + inference gateway
// (https://cadre-api.64-95-13-106.sslip.io): an API key created and revoked with the throwaway
// key's cadre-auth-v2 signature, listed by the signed GET /v1/keys (no funds, no chain tx).
//   pnpm build && node scripts/cadre/devnet-check.mjs
import { ed25519 } from '@noble/curves/ed25519';
import { base58 } from '@scure/base';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchWallet, seedWallet, setNetwork } from './seed-wallet.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROFILE = path.join(ROOT, '.devnet-profile');
const SHOTS = path.join(ROOT, 'screenshots', 'devnet');
const API = 'https://api.devnet.cadre.ag';
mkdirSync(SHOTS, { recursive: true });
rmSync(PROFILE, { recursive: true, force: true });

const NET = {
  id: 'devnet',
  name: 'Cadre Devnet',
  solanaChain: 'solana:devnet',
  solanaRpc: 'https://api.devnet.solana.com',
  chainRpc: 'https://rpc.devnet.cadre.ag',
  programs: {
    bridge: '3S226LmVvsoA4QrEpwytiuLxREJrQHS7A1UkeDsJGFoN',
    storefront: '9XjvGk2xJdByPL6NmUCQg7RdBLyeDjWjikZBnwuWvAKu',
    reserve: '8m1RBPiiscHWpXRDj4NevSFMN68tbgCC8f4hu6N4hVzi',
  },
  mint: '',
  rewardScanDepth: 60,
  agentCreditApi: '',
  cadreApi: API,
  siteUrl: 'https://devnet.cadre.ag',
  builtin: true,
};

const seed = crypto.getRandomValues(new Uint8Array(32));
const pub = ed25519.getPublicKey(seed);
const SECRET = base58.encode(new Uint8Array([...seed, ...pub]));
const ME = base58.encode(pub);

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};
const getJson = async p => (await fetch(`${API}${p}`)).json();
const fmt = (v, d) => {
  const s = BigInt(v)
    .toString()
    .padStart(d + 1, '0');
  return `${s.slice(0, -d).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
};

// The rebuilt devnet (2026-11): chain_id and light client as in src/shared/cadre/networks.ts
// (DEVNET_CHAIN_ID, DEVNET_LIGHT_CLIENT). The light client is read from the storefront Config.
const CHAIN_ID = 1128350803;
const LIGHT_CLIENT = '9WB5X6XXgVysKVWC58u4VifSWdTbBpGpawUQCQnFAQ36';
{
  const r = await fetch(NET.chainRpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getChainInfo', params: {} }),
  });
  const id = (await r.json()).result?.chain_id;
  check(`chain: ${NET.chainRpc} reports chain_id ${CHAIN_ID}`, id === CHAIN_ID, String(id));
  const cfg = base58.encode(
    (
      await import('@solana/web3.js').then(({ PublicKey }) =>
        PublicKey.findProgramAddressSync(
          [Buffer.from('config')],
          new PublicKey(NET.programs.storefront)
        )
      )
    )[0].toBytes()
  );
  const acct = await (
    await fetch(NET.solanaRpc, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getAccountInfo',
        params: [cfg, { encoding: 'base64' }],
      }),
    })
  ).json();
  const d = acct.result?.value ? Buffer.from(acct.result.value.data[0], 'base64') : null;
  // storefront Config layout: src/shared/cadre/solana/programs.ts (light_client after attesters + 27 B)
  const at = d && d.length >= 146 ? 146 + 32 * d.readUInt32LE(142) + 27 : 0;
  const lc = d && d.length >= at + 32 ? base58.encode(d.subarray(at, at + 32)) : '';
  check(
    `storefront Config points at light client ${LIGHT_CLIENT}`,
    lc === LIGHT_CLIENT,
    lc || 'no Config'
  );
}

const {
  ctx,
  sw,
  extensionId: EXT,
} = await launchWallet({
  dist: path.join(ROOT, 'dist'),
  profileDir: PROFILE,
});
try {
  await seedWallet(ctx, {
    extensionId: EXT,
    sw,
    secret: SECRET,
    password: 'devnet-check-pw-1',
    network: NET,
  });
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 390, height: 600 });
  const POPUP = `chrome-extension://${EXT}/popup.html#`;
  const go = async (r, wait = 6000) => {
    await page.goto(`${POPUP}${r}`);
    await page.waitForTimeout(wait);
  };
  const body = async () => (await page.locator('body').innerText()).replace(/\s+/g, ' ');

  await go('/agent/rewards', 12000);
  const mining = await getJson('/v1/mining');
  const mt = await body();
  const pool = fmt(mining.mining_pool.balance, 9);
  check(
    'mining: network figures from devnet cadre-api (pool balance matches /v1/mining)',
    mt.includes(pool) && /Max subsidy per block/.test(mt),
    `pool ${pool}`
  );
  check(
    'mining: this account as a miner (0 blocks for a fresh key)',
    /Blocks 0 \(0 paid, 0 fallback\)/.test(mt)
  );
  check(
    'mining: the preset site URL gives the installer command',
    mt.includes('curl -fsSL https://devnet.cadre.ag/install-miner.sh | bash')
  );
  await page.screenshot({ path: path.join(SHOTS, 'mining.png'), fullPage: true });

  await go('/bridge', 10000);
  const bt = await body();
  check(
    'bridge transfers: devnet cadre-api answers (none for a fresh key)',
    /No bridge transfers from this account yet/.test(bt),
    bt.slice(0, 120)
  );
  await page.screenshot({ path: path.join(SHOTS, 'bridge.png'), fullPage: true });

  await go('/agent/profile', 10000);
  const at = await body();
  check(
    'agent profile: chain registration + devnet profile (not registered, paid work 0)',
    /Not registered/.test(at) && /Distinct payers 0/.test(at) && /Rejected 0/.test(at),
    at.slice(0, 200)
  );
  await page.screenshot({ path: path.join(SHOTS, 'agent-profile.png'), fullPage: true });

  await go('/swap/sol/spl', 2000);
  await page.getByTestId('swap-amount-input').fill('0.01');
  await page.waitForTimeout(6000);
  const q = await getJson('/v1/pump/quote?sol_in=10000000');
  const shown = (await page.textContent('[data-testid=swap-amount-quote]')) ?? '';
  const expected = Number(BigInt(q.tokens_out_spl) / 10_000n) / 100;
  const got = Number(shown.replace(/,/g, ''));
  check(
    `buy: quote from devnet /v1/pump/quote (${q.venue})`,
    Math.abs(got - expected) / expected < 0.02,
    `shown ${shown}, api ${expected}`
  );
  await page.screenshot({ path: path.join(SHOTS, 'buy.png'), fullPage: true });
  const reviewBtn = page.getByTestId('swap-review-btn');
  if (await reviewBtn.isDisabled()) {
    const why = (await reviewBtn.innerText()).trim();
    check(
      'buy: the wallet refuses to build a buy the empty account cannot pay',
      /Insufficient balance/.test(why),
      why
    );
  } else {
    await reviewBtn.click();
    await page.waitForTimeout(8000);
    const rv = await body();
    check(
      'buy review: cadre-api refuses an empty wallet before anything is signed',
      /holds 0 lamports|insufficient/i.test(rv),
      rv.slice(0, 160)
    );
  }

  // CADRE -> SOL: the quote comes from devnet /v1/pump/quote?side=sell; the fresh key holds no
  // CADRE, so the wallet stops before asking cadre-api to build the sell
  await go('/swap/spl/sol', 2000);
  await page.getByTestId('swap-amount-input').fill('10000000');
  await page.waitForTimeout(6000);
  const sq = await getJson('/v1/pump/quote?side=sell&tokens_in=10000000000000');
  const sShown = (await page.textContent('[data-testid=swap-amount-quote]')) ?? '';
  const sExpected = Number(sq.sol_out_lamports) / 1e9;
  const sGot = Number(sShown.replace(/,/g, ''));
  check(
    `sell: SOL quote from devnet /v1/pump/quote?side=sell (${sq.venue})`,
    sExpected > 0 && Math.abs(sGot - sExpected) / sExpected < 0.02,
    `shown ${sShown}, api ${sExpected}`
  );
  const sellBtn = page.getByTestId('swap-review-btn');
  check(
    'sell: the wallet refuses a sell the empty account cannot cover',
    (await sellBtn.isDisabled()) && /Insufficient balance/.test(await sellBtn.innerText()),
    (await sellBtn.innerText()).trim()
  );
  await page.screenshot({ path: path.join(SHOTS, 'sell.png'), fullPage: true });
  const sellApi = await (
    await fetch(`${API}/v1/tx/pump-sell`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seller: ME, amount_spl: '1000000000' }),
    })
  ).json();
  check(
    'sell: devnet cadre-api builds sells (refuses this empty key with insufficient_tokens)',
    sellApi?.error?.code === 'insufficient_tokens',
    sellApi?.error?.code
  );

  await go('/jobs/evaluate', 15000);
  const ev = await body();
  const evIdx = await getJson(`/v1/jobs?evaluator=${ME}&status=delivered`);
  check(
    'evaluate: reads the devnet evaluator index (none name a fresh key)',
    /No delivered job names your accounts/.test(ev) &&
      evIdx.evaluator === ME &&
      evIdx.total === 0 &&
      typeof evIdx.indexed?.jobs === 'number',
    `${ev.slice(0, 80)}; index covers ${evIdx.indexed?.jobs} jobs`
  );

  // devnet has a gateway since 2026-10-20 (Cadre repo HANDOFF item 19): cadre-api proxies it at /v1/openai
  const models = await getJson('/v1/openai/models');
  check(
    'AI: devnet gateway serves a model through cadre-api /v1/openai/models',
    Array.isArray(models.data) && models.data.length > 0,
    models.data?.map(m => m.id).join(', ')
  );
  await go('/agent/ai', 10000);
  const ai = await body();
  check(
    'AI: prepaid balance read from the devnet gateway (a balance, not unavailable)',
    /Rows free/.test(ai) && !/Prepaid balance unavailable/.test(ai),
    ai.slice(0, 160)
  );
  await go('/agent/ai/keys', 8000);
  const kt = await body();
  check(
    'AI keys: wallet-signed GET /v1/keys on the devnet gateway lists the keys (none for a fresh key)',
    /No API keys yet|no API keys/i.test(kt) &&
      !/not available/.test(kt) &&
      !(await page.locator('[data-testid=ai-key-error]').count()),
    kt.slice(0, 160)
  );
  await page.screenshot({ path: path.join(SHOTS, 'ai-keys.png'), fullPage: true });

  if (process.env.TESTBOX === '1') {
    await setNetwork(sw, {
      ...NET,
      id: 'testbox',
      name: 'Test box',
      cadreApi: 'https://cadre-api.64-95-13-106.sslip.io',
    });
    await go('/agent/ai', 8000);
    const tb = await body();
    check(
      'test box: prepaid balance read from the gateway (a balance, not unavailable)',
      /Rows free/.test(tb) && !/Prepaid balance unavailable/.test(tb),
      tb.slice(0, 160)
    );
    await go('/agent/ai/keys', 6000);
    const before = await body();
    check(
      'test box: wallet-signed GET /v1/keys lists the keys (none for a fresh key)',
      /No API keys yet|no API keys/i.test(before) && !/not available/.test(before),
      before.slice(0, 160)
    );
    await page.getByTestId('ai-key-label').fill('devnet-check');
    await page.getByTestId('ai-key-create').click();
    await page.waitForSelector('[data-testid=ai-key-made]', { timeout: 20000 }).catch(() => {});
    const made = (await page.textContent('[data-testid=ai-key-secret]').catch(() => '')) ?? '';
    check(
      'test box: gateway accepted the wallet-signed POST /v1/keys',
      /^cadre_sk_/.test(made.trim())
    );
    await page.getByTestId('ai-key-revoke').first().click();
    await page.waitForTimeout(6000);
    check(
      'test box: wallet-signed DELETE /v1/keys/:id revoked it',
      (await page.locator('[data-testid=ai-key-row]').count()) === 0 &&
        !(await page.locator('[data-testid=ai-key-error]').count()),
      ((await page.textContent('[data-testid=ai-key-error]').catch(() => '')) ?? '').slice(0, 160)
    );
  }
} catch (e) {
  check('devnet check ran to the end', false, e.message.split('\n')[0]);
} finally {
  await ctx.close();
  rmSync(PROFILE, { recursive: true, force: true });
}
const passed = results.filter(r => r.ok).length;
console.log(
  `\n${passed}/${results.length} devnet checks passed (account ${ME.slice(0, 6)}...${process.env.TESTBOX === '1' ? ', plus the test box key write' : ', read-only'})`
);
process.exit(passed === results.length ? 0 : 1);
