// Live check against a real Cadre stack (`cd ~/pearl-sol && DEMO_KEEP_UP=1
// scripts/demo.sh`: Solana :10600, agent-chain node :10630). Drives the built extension
// (dist/) through the wallet's own screens in Playwright's headless Chromium with a throwaway
// profile (never the owner's Chrome) and a funded throwaway demo key:
//   onboarding by base58 import, balances on the asset list, send on both chains (native
//   CADRE, SOL, the SPL token) through send / review / sent, bridge in and out through the
//   swap screen (bridge.deposit -> relayer unlock; BridgeLock -> K-deep -> release), a
//   a CADRE buy through the swap screen (cadre-api), a job page, SetRoute and
//   ClearRoute on the payout lien page, window.cadre connect + sign + send from a page,
//   activity and the mining rewards page on the miner's key.
// Env: LIVE_KEY (keypair JSON byte array or base58 file; SOL + SPL token on Solana; default
//      ~/pearl-sol/.demo/keys/user.json), LIVE_EVALUATOR (base58; default the localnet
//      attester), LIVE_JOB_DIR (default ~/pearl-sol/.demo/job), LIVE_MINER_KEY (default
//      ~/pearl-sol/keys/localnet/miner-keypair.json), LIVE_MINE_WAIT_S (default 240).
// Page server for window.cadre: 127.0.0.1:10684 (cadre-wallet block).
import { ed25519 } from '@noble/curves/ed25519';
import { blake3 } from '@noble/hashes/blake3';
import { chromium } from '@playwright/test';
import { base58, hex as hexc } from '@scure/base';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PS = process.env.CADRE_REPO_DIR ?? path.join(os.homedir(), 'pearl-sol');
const DIST = path.join(ROOT, 'dist');
const SHOTS = path.join(ROOT, 'screenshots');
const PROFILE = path.join(ROOT, '.ui-profile-live');
mkdirSync(SHOTS, { recursive: true });
rmSync(PROFILE, { recursive: true, force: true });

const readKey = f => {
  const raw = readFileSync(f, 'utf8').trim();
  return raw.startsWith('[') ? Uint8Array.from(JSON.parse(raw)) : base58.decode(raw);
};
const key = readKey(process.env.LIVE_KEY ?? path.join(PS, '.demo/keys/user.json'));
const SECRET = base58.encode(key);
const ME = base58.encode(key.subarray(32));
const EVAL =
  process.env.LIVE_EVALUATOR ??
  base58.encode(readKey(path.join(PS, 'keys/localnet/attester-keypair.json')).subarray(32));
const JOB_DIR = process.env.LIVE_JOB_DIR ?? path.join(PS, '.demo/job');
const MINER_FILE = process.env.LIVE_MINER_KEY ?? path.join(PS, 'keys/localnet/miner-keypair.json');
const MINER = base58.encode(readKey(MINER_FILE).subarray(32));
const MINE_WAIT = Number(process.env.LIVE_MINE_WAIT_S ?? 240) * 1000;
// LIVE_NETWORK: devnet (default, the public Cadre devnet, ~/pearl-sol/docs/DEVNET.md) or
// localnet (scripts/demo.sh on this machine); LIVE_NODE / LIVE_SOL override the endpoints.
const LIVE_NETWORK = process.env.LIVE_NETWORK ?? 'devnet';
const NODE =
  process.env.LIVE_NODE ??
  (LIVE_NETWORK === 'devnet' ? 'https://rpc.devnet.cadre.ag' : 'http://127.0.0.1:10630');
const SOL =
  process.env.LIVE_SOL ??
  (LIVE_NETWORK === 'devnet' ? 'https://api.devnet.solana.com' : 'http://127.0.0.1:10600');
const CADRE_API =
  process.env.LIVE_CADRE_API ??
  (LIVE_NETWORK === 'devnet' ? 'https://api.devnet.cadre.ag' : 'http://127.0.0.1:10685');
const PASSWORD = 'cadre-live-check-pw-1';
const PAGE_PORT = 10684;
const W = 390;
const H = 600;

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};
const hex = b => Buffer.from(b).toString('hex');
const u64 = n => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function rpc(url, method, params) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
const node = (m, p = {}) => rpc(NODE, m, p);
const sol = (m, p = []) => rpc(SOL, m, p);
/** The account's CADRE on Solana (Token-2022 accounts, base units), or null. */
async function solanaTokenBalance(owner) {
  const r = await sol('getTokenAccountsByOwner', [
    owner,
    { programId: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' },
    { encoding: 'jsonParsed' },
  ]).catch(() => null);
  if (!r) return null;
  return r.value
    .reduce((t, a) => t + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n)
    .toString();
}
async function waitFor(what, fn, ms) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`);
    await sleep(1500);
  }
}

// a plain page for window.cadre
const server = createServer((_, res) => {
  res.setHeader('content-type', 'text/html');
  res.end('<!doctype html><title>Agent page</title><body>agent test page</body>');
}).listen(PAGE_PORT, '127.0.0.1');

const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1200, height: 800 },
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--no-first-run'],
});
const errors = [];
let page;
try {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const EXT = new URL(sw.url()).host;
  await sleep(800);
  for (const p of ctx.pages()) if (p.url().includes(EXT)) await p.close();

  // ---------------- onboarding (onboarding pages, base58 import)
  const onb = await ctx.newPage();
  await onb.goto(`chrome-extension://${EXT}/index.html#/import-key`);
  await onb.getByTestId('import-base58-input').fill(SECRET);
  await onb.getByTestId('import-base58-submit').click();
  await onb.waitForURL('**/set-password', { timeout: 15000 });
  await onb.getByTestId('set-or-enter-password-input').fill(PASSWORD);
  await sleep(200);
  await onb.getByTestId('set-password-btn').click();
  await onb.getByTestId('home-page-container').waitFor({ timeout: 30000 });
  await onb.close();
  // the wallet's built-in network preset for LIVE_NETWORK (LIVE_NODE / LIVE_SOL only move this script's own reads)
  await sw.evaluate(async id => {
    const cur = (await chrome.storage.local.get('cadre:settings'))['cadre:settings'] ?? {};
    await chrome.storage.local.set({ 'cadre:settings': { ...cur, networkId: id } });
  }, LIVE_NETWORK);

  page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.setViewportSize({ width: W, height: H });
  const POPUP = `chrome-extension://${EXT}/popup.html#`;
  const go = async route => {
    await page.goto(`${POPUP}${route}`);
    await page.waitForTimeout(500);
  };
  const shot = async name => {
    await page
      .waitForSelector('[role=status]', { state: 'detached', timeout: 6000 })
      .catch(() => {});
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };
  const text = async sel =>
    ((await page.textContent(sel).catch(() => '')) ?? '').replace(/\s+/g, ' ');
  const swap = async (route, amount) => {
    await go(route);
    await page.getByTestId('swap-amount-input').fill(amount);
    await page.waitForTimeout(400);
    await page.getByTestId('swap-review-btn').click();
    await page.getByTestId('swap-submit-btn').click();
  };
  const send = async (asset, to, amount) => {
    await go(`/send/${asset}`);
    await page.getByTestId('amount-field-input').fill(amount);
    await page.getByTestId('recipient-field-input').fill(to);
    await page.getByTestId('preview-send-tx-btn').click();
    await page.getByTestId('confirm-send-tx-btn').click();
    await page.waitForSelector('[data-testid=sent-transaction-summary]', { timeout: 30000 });
  };

  if (LIVE_NETWORK === 'devnet') {
    // the rebuilt devnet (2026-11, chain_id 1128350803; src/shared/cadre/networks.ts DEVNET_CHAIN_ID)
    const id = (await node('getChainInfo')).chain_id;
    check('live: devnet node reports chain_id 1128350803', id === 1128350803, String(id));
  }
  await go('/');
  await page.waitForSelector('[data-testid=asset-cadre]', { timeout: 30000 });
  await page.waitForTimeout(4000);
  const assets = await text('[data-testid=asset-list]');
  check(
    'live: asset list loads from :10600 + :10630',
    /Agent chain/.test(assets) && /SOL/.test(assets) && !/Unable to load/.test(assets),
    assets.slice(0, 160)
  );
  await shot('live-01-home');

  // ---------------- bridge in through the swap screen
  const before = BigInt((await node('getAccount', { account: ME })).balance);
  await swap('/swap/spl/cadre', '1000');
  await page.waitForURL('**/activity', { timeout: 30000 });
  await page.waitForTimeout(2000);
  await shot('live-02-bridge-in-pending');
  const after = await waitFor(
    'bridge-in unlocked on the agent chain',
    async () => {
      const b = BigInt((await node('getAccount', { account: ME })).balance);
      return b >= before + 1_000_000_000_000n ? b : null;
    },
    180_000
  );
  check(
    'live: bridge in 1000 tokens (swap screen) arrives on the agent chain',
    true,
    `${before} -> ${after}`
  );

  // ---------------- sends on both chains (send flow)
  const to = base58.encode(blake3(Buffer.from(`cadre-wallet-live-${Date.now()}`)));
  await send('cadre', to, '1.5');
  await shot('live-03-sent-native');
  const got = await waitFor(
    'transfer included',
    async () => {
      const a = await node('getAccount', { account: to });
      return BigInt(a.balance) === 1_500_000_000n ? a : null;
    },
    60_000
  ).catch(() => null);
  check('live: native Transfer lands (recipient balance 1.5)', !!got, to);
  await waitFor(
    'sent page shows confirmations',
    async () => /confirmations|Final/.test(await text('[data-testid=sent-status]')),
    30_000
  ).catch(() => {});
  check(
    'live: sent page tracks K-deep confirmations',
    /confirmations|Final/.test(await text('[data-testid=sent-status]')),
    await text('[data-testid=sent-status]')
  );

  const solTo = base58.encode(blake3(Buffer.from(`cadre-wallet-live-sol-${Date.now()}`)));
  await send('sol', solTo, '0.01');
  const solGot = await waitFor(
    'SOL arrives',
    async () => ((await sol('getBalance', [solTo])).value === 10_000_000 ? true : null),
    30_000
  ).catch(() => null);
  check('live: SOL send (system transfer) lands', !!solGot, solTo);
  await send('spl', solTo, '2');
  const splOk = await waitFor(
    'token send confirmed',
    async () => (/confirmed|finalized/.test(await text('[data-testid=sent-status]')) ? true : null),
    30_000
  ).catch(() => null);
  check(
    'live: Solana token send (transferChecked) confirmed',
    !!splOk,
    await text('[data-testid=sent-status]')
  );
  await shot('live-04-sent-token');

  // ---------------- buy CADRE with SOL through the swap screen (cadre-api /v1/tx/pump-buy)
  // Needs the stack's cadre-api (LIVE_CADRE_API, default http://127.0.0.1:10685); skipped
  // (reported) when it does not answer. Posting raw matmul jobs and the storefront AI-job buy
  // left the wallet in the 2026-10-19 page rework.
  const cadreUp = await fetch(`${CADRE_API}/v1/ready`).then(
    r => r.ok,
    () => false
  );
  if (!cadreUp) check('live: buy CADRE (cadre-api not reachable, skipped)', true, CADRE_API);
  else {
    const splBefore = BigInt((await solanaTokenBalance(ME)) ?? '0');
    await go('/swap/sol/spl');
    await page.getByTestId('swap-amount-input').fill('0.05');
    await waitFor(
      'buy quote',
      async () => /\d/.test(await text('[data-testid=swap-amount-quote]')),
      30_000
    ).catch(() => {});
    await page.getByTestId('swap-review-btn').click();
    await page.waitForSelector('[data-testid=swap-submit-btn]', { timeout: 30_000 });
    await shot('live-05-buy-review');
    await page.getByTestId('swap-submit-btn').click();
    const bought = await waitFor(
      'CADRE bought',
      async () => BigInt((await solanaTokenBalance(ME)) ?? '0') > splBefore,
      90_000
    ).catch(() => false);
    check('live: buy CADRE through cadre-api lands on Solana', !!bought);
  }
  const anyJob = (await node('listJobs', { limit: 1 })).jobs?.[0];
  if (anyJob) {
    await go(`/jobs/job/${anyJob.job_id}`);
    await page.waitForSelector('[data-testid=header-check]', { timeout: 30000 }).catch(() => {});
    check(
      'live: job page verifies job_key from header_id',
      /job_key verified/.test(await text('[data-testid=header-check]'))
    );
    await shot('live-06-job-detail');
  }

  // ---------------- payout lien: SetRoute, then ClearRoute with the release key's signature
  const releaseSeed = blake3(Buffer.from(`cadre-wallet-live-release-${Date.now()}`));
  const releaseKey = base58.encode(ed25519.getPublicKey(releaseSeed));
  const lienTo = base58.encode(blake3(Buffer.from('cadre-wallet-live-lien-recipient')));
  const h0 = (await node('getChainInfo')).height;
  await go('/agent/lien');
  await page.waitForSelector('[data-testid=lien-status]', { timeout: 15000 });
  await page.getByTestId('lien-recipient').fill(lienTo);
  await page.getByTestId('lien-bps').fill('2500');
  await page.getByTestId('lien-until').fill(String(h0 + 5000));
  await page.getByTestId('lien-cap').fill('100');
  await page.getByTestId('lien-release').fill(releaseKey);
  await page.getByTestId('lien-submit').click();
  const route = await waitFor(
    'SetRoute included',
    async () => {
      const r = await node('getRoute', { account: ME });
      return r?.active && r.release_key === releaseKey ? r : null;
    },
    90_000
  ).catch(() => null);
  check(
    'live: SetRoute from the lien page lands (getRoute active, 25%)',
    route?.route_bps === 2500 && route?.solana_recipient === lienTo,
    route ? `nonce ${route.route_nonce}` : 'none'
  );
  await page.waitForTimeout(3000);
  await shot('live-09-lien-active');
  await page.getByRole('button', { name: 'Show message to sign' }).click();
  await page.waitForSelector('[data-testid=lien-payload]', { timeout: 10000 });
  const payload = (await page.textContent('[data-testid=lien-payload]')).trim();
  await page
    .getByTestId('lien-sig')
    .fill(hexc.encode(ed25519.sign(hexc.decode(payload), releaseSeed)));
  await page.getByTestId('lien-clear-btn').click();
  const cleared = await waitFor(
    'ClearRoute included',
    async () => {
      const r = await node('getRoute', { account: ME });
      return r?.cleared ? r : null;
    },
    90_000
  ).catch(() => null);
  check('live: ClearRoute (release key signature) clears the lien on chain', !!cleared);
  await page.waitForTimeout(3000);
  await shot('live-10-lien-cleared');

  // ---------------- window.cadre from a page (approval windows)
  const dapp = await ctx.newPage();
  dapp.on('pageerror', e => errors.push(`dapp: ${e.message}`));
  await dapp.goto(`http://127.0.0.1:${PAGE_PORT}/`);
  await waitFor('window.cadre', () => dapp.evaluate(() => !!window.cadre), 8000);
  const approve = async (fn, shotName) => {
    const pending = ctx.waitForEvent('page', { timeout: 20000 });
    const settled = dapp.evaluate(fn).then(
      v => ({ v }),
      e => ({ e })
    );
    const ap = await pending;
    await ap.setViewportSize({ width: W, height: 756 });
    await ap.waitForSelector('[data-testid=approve]', { timeout: 20000 });
    await ap.waitForTimeout(500);
    if (shotName) await ap.screenshot({ path: path.join(SHOTS, `${shotName}.png`) });
    await ap.click('[data-testid=approve]');
    const r = await settled;
    if (r.e) throw r.e;
    return r.v;
  };
  const conn = await approve(
    async () => (await window.cadre.connect()).address,
    'live-11-approve-connect'
  );
  check('live: window.cadre connect', conn === ME);
  const sig = await approve(async () =>
    Array.from((await window.cadre.signMessage('live hello')).signature)
  );
  const framed = new Uint8Array([
    20,
    ...new TextEncoder().encode('pearl-sol:message:v1'),
    ...new TextEncoder().encode('live hello'),
  ]);
  check(
    'live: window.cadre.signMessage verifies',
    ed25519.verify(Uint8Array.from(sig), framed, base58.decode(ME))
  );
  const to2 = base58.encode(blake3(Buffer.from(`cadre-wallet-live-dapp-${Date.now()}`)));
  const txHash = await approve(
    new Function(
      `return window.cadre.signAndSendTransaction({ transaction: { kind: 'Transfer', to: '${to2}', amount: '700000000' } }).then(r => r.txHash)`
    ),
    'live-12-approve-transfer'
  );
  const inc = await waitFor(
    'dApp tx included',
    async () => {
      const t = await node('getTx', { tx_hash: txHash });
      return t?.status === 'included' ? t : null;
    },
    60_000
  ).catch(() => null);
  check(
    'live: window.cadre.signAndSendTransaction included on chain',
    !!inc,
    `${txHash} at ${inc?.height}`
  );
  await dapp.close();

  // ---------------- bridge out through the swap screen, tracked to the Solana release
  await page.bringToFront();
  await swap('/swap/cadre/spl', '10');
  await page.waitForURL('**/activity', { timeout: 30000 });
  await page.waitForTimeout(3000);
  await shot('live-13-bridge-out-pending');
  const pendingOut = () =>
    page.evaluate(async () => {
      const r = await chrome.runtime.sendMessage({ channel: 'cadre-wallet:ui', type: 'pending' });
      return (r?.result ?? []).filter(p => p.direction === 'out');
    });
  const released = await waitFor(
    'bridge out released on Solana',
    async () => {
      const p = (await pendingOut()).find(x => x.amountSpl === '10000000');
      return p?.stage === 'done' ? p : null;
    },
    300_000
  ).catch(async () => (await pendingOut()).find(x => x.amountSpl === '10000000') ?? null);
  check(
    'live: bridge out (BridgeLock) tracked to the Solana release',
    released?.stage === 'done',
    released
      ? `stage ${released.stage}, withdrawal #${released.withdrawalNonce}, ${released.confirmations}/${released.finalityK} conf`
      : 'no pending entry'
  );

  // ---------------- activity
  await go('/activity');
  await page.waitForSelector('[data-testid=chain-finality]', { timeout: 30000 }).catch(() => {});
  const ca = await page.locator('body').innerText();
  check(
    "live: activity lists the wallet's chain txs with finality",
    /Posted a job/.test(ca) &&
      /Bridged in from Solana/.test(ca) &&
      /Sent/.test(ca) &&
      /payout lien/i.test(ca),
    ''
  );
  await shot('live-14-activity');

  // ---------------- mining rewards on the miner's key (imported into the wallet)
  await go('/');
  await page.getByTestId('switch-account-trigger').click();
  await page.getByTestId('import-key-btn').click();
  await page.getByTestId('import-key-input').fill(readFileSync(MINER_FILE, 'utf8').trim());
  await page.getByTestId('import-key-submit').click();
  await page.waitForTimeout(2500);
  await go('/agent/rewards');
  await page.waitForSelector('[data-testid=rewards-summary]', { timeout: 120_000 }).catch(() => {});
  const rw = await text('[data-testid=mining-rewards]');
  const blocks = Number(/Blocks mined\s*(\d+)/.exec(rw)?.[1] ?? 0);
  check(
    "live: mining rewards page shows the miner's blocks and coinbase rewards",
    blocks > 0 && /Matured/.test(rw),
    `${MINER.slice(0, 6)}: ${rw.slice(0, 140)}`
  );
  await shot('live-15-mining-rewards');

  await go('/jobs');
  await page.getByTestId('job-filter-all').click();
  await page.waitForSelector('[data-testid=job-row]', { timeout: 15000 });
  await shot('live-16-jobs');
} catch (e) {
  await page?.screenshot({ path: path.join(SHOTS, 'fail-live.png') }).catch(() => {});
  check(
    'live check ran to the end',
    false,
    String(e?.stack ?? e)
      .split('\n')
      .slice(0, 3)
      .join(' | ')
  );
} finally {
  check('live: no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
  await ctx.close();
  server.close();
  rmSync(PROFILE, { recursive: true, force: true });
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} live checks passed`);
  process.exit(failed ? 1 : 0);
}
