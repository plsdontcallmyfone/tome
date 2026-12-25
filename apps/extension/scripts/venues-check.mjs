// Live MAINNET trades approved and signed in the extension, end to end, with no model call and no real exchange:
//   fake Hyperliquid (packages/hl/test/fake-hl.ts, free loopback port) <- tome API (12247, tome_test, loops off;
//   apps/web/e2e/hl-to-fake.mjs sends every Hyperliquid request, mainnet included, to the fake) <- this extension
//   built against it (headless Chromium, throwaway profile). EVM: a local anvil fork of Arbitrum One (real
//   Uniswap pools, a throwaway key funded on the fork only, nothing sent to Arbitrum). Live = mainnet
//   (docs/MAINNET.md). Solana mainnet keys are imported and registered; a Solana mainnet swap is not run here
//   (it would need a real mainnet relay). Nothing in this check sends a transaction or an order to a real network.
// Ports and database: E2E_API_PORT, E2E_DB (defaults 12247, postgres:///tome_test); E2E_SHOTS for screenshots.
// The panel creates a vault and imports a throwaway key (registered with tome by signed challenge); a seeded live
// request (services/api/evals/venue-seed.ts) shows up in the panel's waiting list; Approve -> the vault signs on
// this device -> the server checks the signature and relays to the fake -> the request is executed with a fill.
// Every request the extension makes is recorded and searched for the key.
//
//   node scripts/venues-check.mjs      (screenshots in screenshots/venues-*.png)
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchExtension } from './launch.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REPO = path.resolve(ROOT, '../..');
const SHOTS = path.join(ROOT, 'screenshots');
const freePort = () =>
  new Promise((r, j) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => r(p));
    }).on('error', j);
  });
const FAKE_PORT = await freePort(),
  API_PORT = Number(process.env.E2E_API_PORT ?? 12247);
const API = `http://127.0.0.1:${API_PORT}`;
const DB = process.env.E2E_DB ?? 'postgres:///tome_test';
const DBNAME = DB.replace(/^postgres:\/\/\//, '');
if (!/test/.test(DBNAME)) throw new Error('E2E_DB must be a test database');
const PRELOAD = path.join(REPO, 'apps/web/e2e/hl-to-fake.mjs');
const SHOT_DIR = process.env.E2E_SHOTS ?? SHOTS;
const ARB_USDC = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
};
const user = `venues${Date.now().toString(36)}`;
const secret = randomBytes(32).toString('hex');
const secret2 = randomBytes(32).toString('hex');
// a throwaway Solana keypair (64 bytes, base58), only imported and registered, never funded or used to sign a swap
const solSecret = (() => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const bytes = Buffer.concat([seed, pub]);
  const ABC = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = BigInt('0x' + bytes.toString('hex')),
    out = '';
  while (n > 0n) {
    out = ABC[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = '1' + out;
  }
  return out;
})();
const PW = 'correct horse battery 9';

const kids = [];
const run = (cmd, args, opts) => {
  // own process group, so stopping it also stops what npx started under it
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, ...opts });
  let out = '';
  p.stdout.on('data', d => (out += d));
  p.stderr.on('data', d => (out += d));
  kids.push(p);
  return { p, log: () => out };
};
const waitFor = async (url, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await sleep(300);
  }
  return false;
};
const asUser = (p, init = {}) =>
  fetch(API + p, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-tome-user': user, ...(init.headers ?? {}) },
  }).then(r => r.json());

const fake = run(
  'node',
  ['--import', 'tsx', '../../packages/hl/test/fake-hl.ts', String(FAKE_PORT)],
  { cwd: path.join(REPO, 'services/api') }
);
// the test database opens the mainnet venues the way migration 0036 does (switches on; caps, where they still exist, out of the way)
execFileSync('psql', [
  '-d',
  DBNAME,
  '-v',
  'ON_ERROR_STOP=1',
  '-q',
  '-c',
  `update config set value = 'true' where key in ('hl.mainnet_enabled', 'sol.mainnet_enabled', 'evm.mainnet_enabled');
   update config set value = '100000' where key in ('hl.mainnet_max_trade_usd', 'hl.mainnet_max_daily_usd', 'sol.mainnet_max_trade_usd', 'sol.mainnet_max_daily_usd', 'evm.mainnet_max_trade_usd', 'evm.mainnet_max_daily_usd', 'evm.max_per_trade_usd');
   update config set value = value || '["hyperliquid:mainnet"]'::jsonb where key = 'keys.allowed_networks' and not (value @> '["hyperliquid:mainnet"]'::jsonb);
   update config set value = value || '["evm:arbitrum"]'::jsonb where key = 'keys.allowed_networks' and not (value @> '["evm:arbitrum"]'::jsonb);
   update config set value = value || '["solana:mainnet"]'::jsonb where key = 'keys.allowed_networks' and not (value @> '["solana:mainnet"]'::jsonb);`,
]);
// a local fork of Arbitrum One: real Uniswap v3 pools, a funded throwaway key, nothing sent to Arbitrum itself
const FORK_PORT = await freePort();
const fork = run('anvil', [
  '--fork-url',
  process.env.ARBITRUM_UPSTREAM ?? 'https://arb1.arbitrum.io/rpc',
  '--port',
  String(FORK_PORT),
  '--host',
  '127.0.0.1',
  '--silent',
]);
const forkRpc = (method, params) =>
  fetch(`http://127.0.0.1:${FORK_PORT}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }).then(r => r.json());
const baseEnv = { ...process.env };
delete baseEnv.TOME_HL_API_URL;
// HL_ALLOW_MAINNET lets the executor relay a mainnet order, which hl-to-fake.mjs turns into a post to the fake
const hlEnv = { TOME_E2E_HL_FAKE: `http://127.0.0.1:${FAKE_PORT}`, HL_ALLOW_MAINNET: '1' };
const api = run('node', ['--import', 'tsx', '--import', PRELOAD, 'src/server.ts'], {
  cwd: path.join(REPO, 'services/api'),
  env: {
    ...baseEnv,
    ...hlEnv,
    TOME_EVM_RPC_ARBITRUM: `http://127.0.0.1:${FORK_PORT}`,
    TOME_DATABASE_URL: DB,
    TOME_API_PORT: String(API_PORT),
    TOME_DEV_AUTH: '1',
    TOME_ENGINE: '0',
    TOME_IDEAS: '0',
    TOME_COACH: '0',
    TOME_AGENTS: '0',
    TOME_SETTLE: '0',
    TOME_RECEIPTS: '0',
    TOME_TELEGRAM: '0',
    TOME_TELEGRAM_ENV: '/nonexistent/telegram.env',
  },
});
const work = mkdtempSync(path.join(os.tmpdir(), 'tome-venues-'));
let ctx;
try {
  check(
    'fake exchange is up',
    await waitFor(`http://127.0.0.1:${FAKE_PORT}/info`),
    fake.log().slice(0, 200)
  );
  check(
    'tome API is up against the fake',
    await waitFor(`${API}/api/health`),
    api.log().slice(-300)
  );
  // fail closed: without the redirect no live request is raised at all
  if (!api.log().includes('hl-to-fake: Hyperliquid redirected'))
    throw new Error('the API did not load hl-to-fake.mjs; stopping before any order');

  const dist = path.join(work, 'dist');
  execFileSync('npx', ['webpack', '--config', 'webpack/webpack.config.prod.js'], {
    cwd: ROOT,
    env: { ...process.env, TOME_API: API, TOME_DIST: dist },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  mkdirSync(SHOTS, { recursive: true });
  const launched = await launchExtension({
    dist,
    profileDir: path.join(work, 'profile'),
    viewport: { width: 380, height: 900 },
  });
  ctx = launched.ctx;
  const sent = [];
  ctx.on('request', r => sent.push(`${r.method()} ${r.url()} ${r.postData() ?? ''}`));
  const panel = await ctx.newPage();
  const errors = [];
  panel.on('pageerror', e => errors.push(e.message));
  await panel.goto(`chrome-extension://${launched.extensionId}/sidepanel.html`);
  // dev auth: sign in under this run's own test name
  await panel.getByRole('button', { name: 'Test name' }).click();
  await panel.getByLabel('Test name').fill(user);
  await panel.getByLabel('Test name').press('Enter');
  await panel.getByRole('button', { name: 'Settings' }).waitFor({ timeout: 20000 });
  await panel.getByRole('button', { name: 'Settings' }).click();
  await panel.getByLabel('Vault password', { exact: true }).fill(PW);
  await panel.getByLabel('Vault password again').fill(PW);
  await panel.getByRole('button', { name: 'Create the vault' }).click();
  await panel.getByRole('button', { name: 'Import a key' }).click();
  await panel.getByLabel('Kind of key').selectOption('evm_pk');
  await panel.getByLabel('Network').selectOption('hyperliquid:mainnet');
  await panel.getByLabel('Key name').fill('Venues test key');
  await panel.getByLabel('Private key').fill(secret);
  await panel.getByRole('button', { name: 'Import', exact: true }).click();
  const connected = await panel
    .locator('.set-row', { hasText: 'Venues test key' })
    .getByText('Connected')
    .waitFor({ timeout: 20000 })
    .then(
      () => true,
      () => false
    );
  check('key imported into the vault and registered with tome', connected);
  // a registered signer starts off: switch it on the way the Keys page does
  const keys = await asUser('/api/keys/trading');
  const k = keys.keys?.find(x => x.label === 'Venues test key');
  check('it is a Hyperliquid mainnet key', k?.network === 'hyperliquid:mainnet', k?.network ?? '');
  if (k)
    await asUser(`/api/keys/trading/${k.id}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled: true }),
    });
  // a second key for Arbitrum swaps, funded on the fork
  await panel.getByRole('button', { name: 'Import a key' }).click();
  await panel.getByLabel('Kind of key').selectOption('evm_pk');
  await panel.getByLabel('Network').selectOption('evm:arbitrum');
  await panel.getByLabel('Key name').fill('Arbitrum test key');
  await panel.getByLabel('Private key').fill(secret2);
  await panel.getByRole('button', { name: 'Import', exact: true }).click();
  let k2 = null;
  for (let i = 0; i < 40 && !k2; i++) {
    k2 =
      (await asUser('/api/keys/trading')).keys?.find(x => x.label === 'Arbitrum test key') ?? null;
    if (!k2) await sleep(500);
  }
  check(
    'an Arbitrum key is imported and registered',
    k2?.network === 'evm:arbitrum',
    k2 ? `${k2.network}` : ''
  );
  let forkUp = false;
  for (let i = 0; i < 40 && !forkUp; i++) {
    forkUp = await forkRpc('eth_chainId', []).then(
      r => r.result === '0xa4b1',
      () => false
    );
    if (!forkUp) await sleep(500);
  }
  check('the Arbitrum fork is up (chain 42161, local only)', forkUp, fork.log().slice(0, 200));
  if (k2) {
    await asUser(`/api/keys/trading/${k2.id}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled: true }),
    });
    await forkRpc('anvil_setBalance', [k2.address, '0x8ac7230489e80000']); // 10 ETH on the fork only
  }
  // a Solana mainnet key: imported and registered only (a mainnet swap would need a real relay, so none is run)
  {
    await panel.getByRole('button', { name: 'Import a key' }).click();
    await panel.getByLabel('Kind of key').selectOption('sol_pk');
    await panel.getByLabel('Network').selectOption('solana:mainnet');
    await panel.getByLabel('Key name').fill('Solana test key');
    await panel.getByLabel('Private key').fill(solSecret);
    await panel.getByRole('button', { name: 'Import', exact: true }).click();
    let k3 = null;
    for (let i = 0; i < 40 && !k3; i++) {
      k3 =
        (await asUser('/api/keys/trading')).keys?.find(x => x.label === 'Solana test key') ?? null;
      if (!k3) await sleep(500);
    }
    check(
      'a Solana mainnet key is imported and registered',
      k3?.network === 'solana:mainnet',
      k3 ? k3.network : ''
    );
  }
  await panel.screenshot({ path: `${SHOT_DIR}/venues-ext-keys.png`, fullPage: true });
  await panel.getByRole('button', { name: 'Back to chat' }).click();

  /** Raise a live request with no model, then approve it in the panel's waiting list and wait for the fill. */
  const approveSeeded = async (name, args, want = 'Real money on Hyperliquid') => {
    const seed = JSON.parse(
      execFileSync(
        'node',
        ['--import', 'tsx', '--import', PRELOAD, 'evals/venue-seed.ts', user, ...args],
        {
          cwd: path.join(REPO, 'services/api'),
          env: {
            ...baseEnv,
            ...hlEnv,
            TOME_EVM_RPC_ARBITRUM: `http://127.0.0.1:${FORK_PORT}`,
            TOME_DATABASE_URL: DB,
            TOME_TELEGRAM_ENV: '/nonexistent/telegram.env',
          },
          stdio: ['ignore', 'pipe', 'ignore'],
        }
      )
        .toString()
        .trim()
        .split('\n')
        .pop()
    );
    check(`${name}: a live request is raised (no model)`, Boolean(seed.id), seed.error ?? '');
    if (!seed.id) return;
    const strip = panel.locator('.waiting-b');
    const shown = await strip.waitFor({ timeout: 15000 }).then(
      () => true,
      () => false
    );
    check(`${name}: the panel lists the waiting trade above the chat`, shown);
    if ((await strip.getAttribute('aria-expanded')) !== 'true') await strip.click();
    const approve = panel.locator('.waiting-list').getByRole('button', { name: 'Approve' });
    await approve.waitFor({ timeout: 10000 });
    const real =
      (await panel
        .locator('.waiting-list .card.trade .trade-real')
        .first()
        .textContent()
        .catch(() => '')) ?? '';
    check(`${name}: the card says ${want}`, real.trim() === want, real.trim());
    const slug = name.toLowerCase().replace(/[^a-z]+/g, '-');
    await panel.screenshot({ path: `${SHOT_DIR}/venues-${slug}-ask.png` });
    await approve.click();
    let status = '';
    for (let i = 0; i < 60; i++) {
      status = (await asUser(`/api/trades/${seed.id}`)).status;
      if (status === 'executed' || status === 'failed') break;
      await sleep(500);
    }
    await sleep(800);
    await panel.screenshot({ path: `${SHOT_DIR}/venues-${slug}-done.png` });
    const t = await asUser(`/api/trades/${seed.id}`);
    check(
      `${name}: approved in the panel, signed on this device, relayed, filled`,
      status === 'executed',
      `${status} ${JSON.stringify(t.result ?? t.error ?? '').slice(0, 200)}`
    );
    check(
      `${name}: a mainnet order`,
      ['mainnet', 'arbitrum'].includes(t.order?.network),
      String(t.order?.network)
    );
    // close the list so the next request starts from a clean list
    await strip.click();
  };

  await approveSeeded('Hyperliquid perp', ['hyperliquid', 'ETH', 'mainnet']);
  await approveSeeded('Hyperliquid stock', ['hyperliquid', 'xyz:NVDA', 'mainnet']);
  await approveSeeded('Prediction market', ['hyperliquid', 'outcome:9001:yes', 'mainnet', '12']);
  if (forkUp && k2)
    await approveSeeded(
      'Arbitrum swap',
      ['evm', ARB_USDC, 'arbitrum', '5'],
      'Real money on Arbitrum'
    );
  const submit = sent.find(s => /\/api\/trades\/[^/]+\/submit/.test(s)) ?? '';
  check(
    'the panel sent a signature back, not a key',
    /"signature":\{"r":"0x/.test(submit),
    submit.slice(0, 120)
  );
  check(
    'the key never left the browser',
    !sent.some(s => s.includes(secret) || s.includes(secret2) || s.includes(solSecret)),
    `${sent.length} requests checked`
  );
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (e) {
  check('run finished', false, e.message.slice(0, 300));
} finally {
  await ctx?.close().catch(() => {});
  // leave nothing open in tome_test: the engine's watcher prices every open position
  try {
    execFileSync(
      'psql',
      [
        '-d',
        DBNAME,
        '-c',
        `update positions p set closed_at = now(), exit_px = entry_px, pnl_usd = 0 from accounts a join users u on u.id = a.user_id where a.id = p.account_id and p.closed_at is null and u.username = '${user}'`,
      ],
      { stdio: 'ignore' }
    );
  } catch {
    /* the test database is not reachable: nothing to clean */
  }
  for (const k of kids) {
    try {
      k.kill('SIGKILL');
      process.kill(-k.pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
  rmSync(work, { recursive: true, force: true });
}
const bad = results.filter(r => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} passed`);
process.exit(bad ? 1 : 0);
