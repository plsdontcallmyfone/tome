// REAL MONEY. The owner's capped mainnet test (2026-11-29). Drives the extension headless against a tome API that may
// reach mainnet (HL_ALLOW_MAINNET=1, switches and caps in config: migrations 0024, 0028, 0029). The real test keys
// (~/.config/tome/mainnet-test) are imported into a throwaway vault in a throwaway browser profile, deleted afterwards;
// they are never printed. Each stage buys a small amount from the panel's waiting list (tome asks, the vault signs on
// this device, the server checks and relays to the real venue), then closes it the same way.
//
//   node scripts/mainnet-check.mjs <stage> [<stage> ...]
//   stages: jupiter (Solana mainnet: buy JUP with $USD of SOL, sell it back)
//           arbitrum (buy WETH with USDC on Arbitrum, sell it back)
//           hl-perp (Hyperliquid mainnet: long ETH 2x with $10 margin, close)
//           hl-outcome (Hyperliquid mainnet prediction market: buy $10 of a side, sell it back)
import { execFileSync, spawn } from 'node:child_process';
import fs, { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchExtension } from './launch.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REPO = path.resolve(ROOT, '../..');
const SHOTS = path.join(ROOT, 'screenshots');
const KEYS = path.join(os.homedir(), '.config/tome/mainnet-test');
const API_PORT = 12247;
const API = `http://127.0.0.1:${API_PORT}`;
const DB = 'postgres:///tome_test';
const stages = process.argv.slice(2);
if (stages.length === 0) throw new Error('name the stages: jupiter arbitrum hl-perp hl-outcome');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
};
const user = 'mainnettest';
const solSecret = fs.readFileSync(path.join(KEYS, 'solana.json'), 'utf8').trim();
const evmSecret = fs.readFileSync(path.join(KEYS, 'evm.key'), 'utf8').trim();
const PW = `vault ${Date.now()} throwaway`;
const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const WETH_ARB = '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1';

const kids = [];
const run = (cmd, args, opts) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, ...opts });
  let out = '';
  p.stdout.on('data', d => (out += d));
  p.stderr.on('data', d => (out += d));
  kids.push(p);
  return { p, log: () => out };
};
const asUser = (p, init = {}) =>
  fetch(API + p, { ...init, headers: { 'content-type': 'application/json', 'x-tome-user': user, ...(init.headers ?? {}) } }).then(r => r.json());
const env = { ...process.env, TOME_DATABASE_URL: DB, TOME_TELEGRAM_ENV: '/nonexistent/telegram.env' };
// Real money is off by default (migration 0031). The owner's go for this run is the stages named on the command
// line: the switches are turned on in tome_test (never the production database) for the run and off again after.
const SWITCHES = ['sol.mainnet_enabled', 'hl.mainnet_enabled', 'evm.mainnet_enabled'];
const setSwitches = on =>
  execFileSync('psql', [DB, '-qAtc', `update config set value = '${on}'::jsonb where key in (${SWITCHES.map(k => `'${k}'`).join(',')})`]);
setSwitches(true);

const api = run('node', ['--import', 'tsx', 'src/server.ts'], {
  cwd: path.join(REPO, 'services/api'),
  env: {
    ...env, HL_ALLOW_MAINNET: '1', TOME_API_PORT: String(API_PORT), TOME_DEV_AUTH: '1',
    TOME_ENGINE: '0', TOME_IDEAS: '0', TOME_COACH: '0', TOME_AGENTS: '0', TOME_SETTLE: '0', TOME_RECEIPTS: '0', TOME_TELEGRAM: '0',
  },
});
const work = mkdtempSync(path.join(os.tmpdir(), 'tome-mainnet-'));
let ctx;
try {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${API}/api/health`)).ok) break; } catch { /* not up */ }
    await sleep(500);
  }
  const dist = path.join(work, 'dist');
  execFileSync('npx', ['webpack', '--config', 'webpack/webpack.config.prod.js'], { cwd: ROOT, env: { ...process.env, TOME_API: API, TOME_DIST: dist }, stdio: ['ignore', 'ignore', 'inherit'] });
  mkdirSync(SHOTS, { recursive: true });
  const launched = await launchExtension({ dist, profileDir: path.join(work, 'profile'), viewport: { width: 380, height: 900 } });
  ctx = launched.ctx;
  const sent = [];
  ctx.on('request', r => sent.push(`${r.url()} ${r.postData() ?? ''}`));
  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${launched.extensionId}/sidepanel.html`);
  await panel.getByRole('button', { name: 'Test name' }).click();
  await panel.getByLabel('Test name').fill(user);
  await panel.getByLabel('Test name').press('Enter');
  await panel.getByRole('button', { name: 'Settings' }).click();
  await panel.getByLabel('Vault password', { exact: true }).fill(PW);
  await panel.getByLabel('Vault password again').fill(PW);
  await panel.getByRole('button', { name: 'Create the vault' }).click();

  const importKey = async (kind, network, label, secret) => {
    const listed = (await asUser('/api/keys/trading')).keys ?? [];
    const old = listed.find(x => x.network === network && x.label === label);
    await panel.getByRole('button', { name: 'Import a key' }).click();
    await panel.getByLabel('Kind of key').selectOption(kind);
    await panel.getByLabel('Network').selectOption(network);
    await panel.getByLabel('Key name').fill(label);
    await panel.getByLabel('Private key').fill(secret);
    await panel.getByRole('button', { name: 'Import', exact: true }).click();
    let k = null;
    for (let i = 0; i < 40 && !k; i++) {
      k = ((await asUser('/api/keys/trading')).keys ?? []).find(x => x.network === network && x.label === label && x.id !== old?.id) ?? null;
      if (!k) await sleep(500);
    }
    if (k) await asUser(`/api/keys/trading/${k.id}/toggle`, { method: 'POST', body: JSON.stringify({ enabled: true }) });
    check(`key for ${network} imported, registered and switched on`, Boolean(k));
    return k;
  };
  if (stages.includes('jupiter')) await importKey('sol_pk', 'solana:mainnet', 'Mainnet SOL', solSecret);
  if (stages.includes('arbitrum')) await importKey('evm_pk', 'evm:arbitrum', 'Mainnet Arbitrum', evmSecret);
  if (stages.some(s => s.startsWith('hl-'))) await importKey('evm_pk', 'hyperliquid:mainnet', 'Mainnet Hyperliquid', evmSecret);
  await panel.getByRole('button', { name: 'Back to chat' }).click();

  /** Approve whatever is waiting in the panel's list and wait for it to finish. */
  const approveWaiting = async (id, name) => {
    const strip = panel.locator('.waiting-b');
    await strip.waitFor({ timeout: 20000 });
    if ((await strip.getAttribute('aria-expanded')) !== 'true') await strip.click();
    const approve = panel.locator('.waiting-list').getByRole('button', { name: 'Approve' });
    await approve.waitFor({ timeout: 15000 });
    const slug = name.toLowerCase().replace(/[^a-z]+/g, '-');
    await panel.screenshot({ path: `${SHOTS}/mainnet-${slug}-ask.png` });
    await approve.click();
    let t = null;
    for (let i = 0; i < 180; i++) {
      t = await asUser(`/api/trades/${id}`);
      if (t.status === 'executed' || t.status === 'failed') break;
      await sleep(1000);
    }
    await sleep(1000);
    await panel.screenshot({ path: `${SHOTS}/mainnet-${slug}-done.png` });
    await strip.click().catch(() => {});
    check(`${name}: executed on mainnet`, t?.status === 'executed', `${t?.status} ${JSON.stringify(t?.result ?? t?.error ?? '').slice(0, 260)}`);
    return t;
  };
  const buyThenClose = async (name, args) => {
    const seed = JSON.parse(execFileSync('npx', ['tsx', 'evals/venue-seed.ts', user, ...args], { cwd: path.join(REPO, 'services/api'), env }).toString().trim().split('\n').pop());
    check(`${name}: request raised`, Boolean(seed.id), seed.error ?? '');
    if (!seed.id) return;
    const t = await approveWaiting(seed.id, `${name} buy`);
    const positionId = t?.result?.positionId;
    if (!positionId) return;
    const c = await asUser(`/api/positions/${positionId}/close`, { method: 'POST', body: '{}' });
    check(`${name}: close request raised`, Boolean(c.trade?.id), JSON.stringify(c).slice(0, 200));
    if (c.trade?.id) await approveWaiting(c.trade.id, `${name} close`);
  };

  if (stages.includes('jupiter')) await buyThenClose('Jupiter JUP', ['solana', JUP, 'mainnet', process.env.JUP_USD ?? '3', 'SOL']);
  if (stages.includes('arbitrum')) await buyThenClose('Arbitrum WETH', ['evm', WETH_ARB, 'arbitrum', process.env.ARB_USD ?? '3']);
  if (stages.includes('hl-perp')) await buyThenClose('Hyperliquid ETH perp', ['hyperliquid', 'ETH', 'mainnet', process.env.HL_USD ?? '6']);
  if (stages.includes('hl-outcome')) {
    const m = await asUser(`/api/outcomes/search?q=${encodeURIComponent(process.env.OUTCOME_Q ?? 'BTC')}&limit=5&network=mainnet`);
    const pick = (m.markets ?? []).find(x => x.sides?.[0]?.mid > 0.15 && x.sides?.[0]?.mid < 0.85);
    check('a live mainnet prediction market is found', Boolean(pick), pick?.question ?? JSON.stringify(m).slice(0, 160));
    if (pick) await buyThenClose('Prediction market', ['hyperliquid', `outcome:${pick.id}:yes`, 'mainnet', process.env.OUTCOME_USD ?? '10']);
  }
  check('no key appeared in any request', !sent.some(s => s.includes(solSecret) || s.includes(evmSecret.replace(/^0x/, ''))), `${sent.length} requests`);
} catch (e) {
  check('run finished', false, String(e.message).slice(0, 300));
} finally {
  await ctx?.close().catch(() => {});
  for (const p of kids) { try { process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* gone */ } } }
  rmSync(work, { recursive: true, force: true });
  setSwitches(false);
}
const bad = results.filter(r => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} passed`);
process.exit(bad ? 1 : 0);
