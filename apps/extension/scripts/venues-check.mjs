// Live trades approved and signed in the extension, end to end, with no model call and no real exchange:
//   fake Hyperliquid testnet (packages/hl/test/fake-hl.ts, 12240) <- tome API (12247, tome_test, loops off,
//   TOME_HL_API_URL) <- this extension built against it (headless Chromium, throwaway profile).
// The panel creates a vault and imports a throwaway key (registered with tome by signed challenge); a seeded live
// request (services/api/evals/venue-seed.ts) shows up in the panel's waiting list; Approve -> the vault signs on
// this device -> the server checks the signature and relays to the fake -> the request is executed with a fill.
// Every request the extension makes is recorded and searched for the key.
//
//   node scripts/venues-check.mjs      (screenshots in screenshots/venues-*.png)
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchExtension } from './launch.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REPO = path.resolve(ROOT, '../..');
const SHOTS = path.join(ROOT, 'screenshots');
const FAKE_PORT = 12240,
  API_PORT = 12247;
const API = `http://127.0.0.1:${API_PORT}`;
const DB = 'postgres:///tome_test';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
};
const user = `venues${Date.now().toString(36)}`;
const secret = randomBytes(32).toString('hex');
const secret2 = randomBytes(32).toString('hex');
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
// a local fork of Sepolia: real Uniswap v3 pools, a funded throwaway key, nothing sent to the real testnet
const FORK_PORT = 12241;
const fork = run('anvil', [
  '--fork-url',
  process.env.SEPOLIA_UPSTREAM ?? 'https://ethereum-sepolia-rpc.publicnode.com',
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
const api = run('node', ['--import', 'tsx', 'src/server.ts'], {
  cwd: path.join(REPO, 'services/api'),
  env: {
    ...process.env,
    TOME_EVM_RPC_SEPOLIA: `http://127.0.0.1:${FORK_PORT}`,
    TOME_DATABASE_URL: DB,
    TOME_API_PORT: String(API_PORT),
    TOME_DEV_AUTH: '1',
    TOME_HL_API_URL: `http://127.0.0.1:${FAKE_PORT}`,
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
let solWallet = null;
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
  if (k)
    await asUser(`/api/keys/trading/${k.id}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled: true }),
    });
  // a second key for Sepolia swaps, funded on the fork
  await panel.getByRole('button', { name: 'Import a key' }).click();
  await panel.getByLabel('Kind of key').selectOption('evm_pk');
  await panel.getByLabel('Network').selectOption('evm:sepolia');
  await panel.getByLabel('Key name').fill('Sepolia test key');
  await panel.getByLabel('Private key').fill(secret2);
  await panel.getByRole('button', { name: 'Import', exact: true }).click();
  let k2 = null;
  for (let i = 0; i < 40 && !k2; i++) {
    k2 =
      (await asUser('/api/keys/trading')).keys?.find(x => x.label === 'Sepolia test key') ?? null;
    if (!k2) await sleep(500);
  }
  check('a Sepolia key is imported and registered', Boolean(k2), k2 ? `${k2.network}` : '');
  const forkUp = await forkRpc('eth_chainId', []).then(
    r => r.result === '0xaa36a7',
    () => false
  );
  check('the Sepolia fork is up', forkUp, fork.log().slice(0, 200));
  if (k2) {
    await asUser(`/api/keys/trading/${k2.id}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled: true }),
    });
    await forkRpc('anvil_setBalance', [k2.address, '0x8ac7230489e80000']); // 10 ETH on the fork only
  }
  // a Solana devnet key, funded from tome's devnet deployer (swept back at the end)
  try {
    solWallet = JSON.parse(
      execFileSync('npx', ['tsx', 'evals/devnet-wallet.ts', 'make', '0.05'], {
        cwd: path.join(REPO, 'services/api'),
      })
        .toString()
        .trim()
        .split('\n')
        .pop()
    );
  } catch (e) {
    check('a devnet wallet is funded', false, String(e.message).slice(0, 160));
  }
  let k3 = null;
  if (solWallet) {
    await panel.getByRole('button', { name: 'Import a key' }).click();
    await panel.getByLabel('Kind of key').selectOption('sol_pk');
    await panel.getByLabel('Network').selectOption('solana:devnet');
    await panel.getByLabel('Key name').fill('Devnet test key');
    await panel.getByLabel('Private key').fill(solWallet.secret);
    await panel.getByRole('button', { name: 'Import', exact: true }).click();
    for (let i = 0; i < 40 && !k3; i++) {
      k3 =
        (await asUser('/api/keys/trading')).keys?.find(x => x.label === 'Devnet test key') ?? null;
      if (!k3) await sleep(500);
    }
    check('a Solana devnet key is imported and registered', Boolean(k3), k3 ? k3.network : '');
    if (k3)
      await asUser(`/api/keys/trading/${k3.id}/toggle`, {
        method: 'POST',
        body: JSON.stringify({ enabled: true }),
      });
  }
  await panel.getByRole('button', { name: 'Back to chat' }).click();

  /** Raise a live request with no model, then approve it in the panel's waiting list and wait for the fill. */
  const approveSeeded = async (name, args) => {
    const seed = JSON.parse(
      execFileSync('npx', ['tsx', 'evals/venue-seed.ts', user, ...args], {
        cwd: path.join(REPO, 'services/api'),
        env: {
          ...process.env,
          TOME_DATABASE_URL: DB,
          TOME_HL_API_URL: `http://127.0.0.1:${FAKE_PORT}`,
          TOME_TELEGRAM_ENV: '/nonexistent/telegram.env',
        },
      })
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
    const slug = name.toLowerCase().replace(/[^a-z]+/g, '-');
    await panel.screenshot({ path: `${SHOTS}/venues-${slug}-ask.png` });
    await approve.click();
    let status = '';
    for (let i = 0; i < 60; i++) {
      status = (await asUser(`/api/trades/${seed.id}`)).status;
      if (status === 'executed' || status === 'failed') break;
      await sleep(500);
    }
    await sleep(800);
    await panel.screenshot({ path: `${SHOTS}/venues-${slug}-done.png` });
    const t = await asUser(`/api/trades/${seed.id}`);
    check(
      `${name}: approved in the panel, signed on this device, relayed, filled`,
      status === 'executed',
      `${status} ${JSON.stringify(t.result ?? t.error ?? '').slice(0, 200)}`
    );
    // close the list so the next request starts from a clean list
    await strip.click();
  };

  await approveSeeded('Hyperliquid perp', ['hyperliquid', 'ETH']);
  await approveSeeded('Hyperliquid stock', ['hyperliquid', 'xyz:NVDA']);
  await approveSeeded('Prediction market', ['hyperliquid', 'outcome:9001:yes', '', '12']);
  if (solWallet)
    await approveSeeded('Solana devnet swap', [
      'solana',
      '6A7QCBjhurACYXLw1wmxjTpJz7gpH8S3Dn4rTSxqLjHP',
      'devnet',
      '2',
    ]);
  if (forkUp && k2)
    await approveSeeded('Sepolia swap', [
      'evm',
      '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
      'sepolia',
      '5',
    ]);
  const submit = sent.find(s => /\/api\/trades\/[^/]+\/submit/.test(s)) ?? '';
  check(
    'the panel sent a signature back, not a key',
    /"signature":\{"r":"0x/.test(submit),
    submit.slice(0, 120)
  );
  check(
    'the key never left the browser',
    !sent.some(
      s => s.includes(secret) || s.includes(secret2) || (solWallet && s.includes(solWallet.secret))
    ),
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
        'tome_test',
        '-c',
        `update positions p set closed_at = now(), exit_px = entry_px, pnl_usd = 0 from accounts a join users u on u.id = a.user_id where a.id = p.account_id and p.closed_at is null and u.username = '${user}'`,
      ],
      { stdio: 'ignore' }
    );
  } catch {
    /* the test database is not reachable: nothing to clean */
  }
  if (solWallet)
    try {
      execFileSync('npx', ['tsx', 'evals/devnet-wallet.ts', 'sweep', solWallet.secret], {
        cwd: path.join(REPO, 'services/api'),
      });
    } catch {
      console.log('note: the devnet test wallet could not be swept back');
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
