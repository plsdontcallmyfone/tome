// Headless Chromium check of the Mining page's "Mine on this computer" panel against the REAL
// native host (~/pearl-sol services/miner cadre-miner-host, CADRE_MINER_HOST to override) and a
// fake pearl-miner beside it that prints the miner's JSON log lines. Throwaway profile in
// .miner-profile/ (its NativeMessagingHosts/ holds the host manifest) and a copy of dist/ with
// nativeMessaging granted up front (Chrome's permission prompt cannot be clicked headless; the
// optional-permission path is covered by the "Connect the miner" check on plain dist/).
// No ports, no network: the wallet's network points at an unreachable RPC.
import { ed25519 } from '@noble/curves/ed25519';
import { base58 } from '@scure/base';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchWallet, seedWallet } from './seed-wallet.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIST = path.join(ROOT, 'dist');
const GRANTED = path.join(ROOT, '.miner-dist');
const PROFILE = path.join(ROOT, '.miner-profile');
const HOME = path.join(ROOT, '.miner-home');
const SHOTS = path.join(ROOT, 'screenshots');
const HOST_SRC =
  process.env.CADRE_MINER_HOST ??
  path.join(homedir(), 'pearl-sol/crates/target/release/cadre-miner-host');
const PASSWORD = 'pearl-miner-check-pw-1';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const seed = new Uint8Array(32).map((_, i) => (i * 41 + 3) & 0xff);
const pub = ed25519.getPublicKey(seed);
const ME = base58.encode(pub);
const SECRET = base58.encode(new Uint8Array([...seed, ...pub]));
const NET = {
  id: 'miner-check',
  name: 'Miner check',
  solanaChain: 'solana:localnet',
  solanaRpc: 'http://127.0.0.1:9',
  chainRpc: 'http://127.0.0.1:9',
  programs: {
    bridge: '7LgyoRiKjNXD1AkMQUePb7TzTvRewEXKKLVzXB5vEjc8',
    storefront: 'DxuuzbuTX32Na4yVDpjo7ZBZQWufFGjzGZASMRpPgXkr',
  },
  mint: '',
  rewardScanDepth: 50,
  siteUrl: 'https://cadre.example',
};
const JOB = 'ab'.repeat(32);

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` | ${detail}`}`);
};

if (!existsSync(HOST_SRC)) {
  console.error(
    `no cadre-miner-host at ${HOST_SRC}: cargo build --release -p pearl-miner in ~/pearl-sol/crates`
  );
  process.exit(1);
}

// fake CADRE_HOME: bin/cadre-miner-host (real) + bin/pearl-miner (fake, node)
for (const d of [GRANTED, PROFILE, HOME]) rmSync(d, { recursive: true, force: true });
mkdirSync(path.join(HOME, 'bin'), { recursive: true });
const HOST = path.join(HOME, 'bin/cadre-miner-host');
copyFileSync(HOST_SRC, HOST);
chmodSync(HOST, 0o755);
const FAKE = path.join(HOME, 'bin/pearl-miner');
writeFileSync(
  FAKE,
  `#!/usr/bin/env node
const a = process.argv.slice(2);
const arg = n => a[a.indexOf(n) + 1];
const out = v => console.log(JSON.stringify(v));
out({ event: 'start', miner: arg('--payout-address'), threads: Number(arg('--threads')), deliver: false, pid: process.pid, rpc: arg('--rpc') });
out({ event: 'job_loaded', job: '${JOB}', kind: 'segment', m: 48, n: 8192, k: 2048 });
let n = 0;
setInterval(() => {
  n++;
  out({ event: 'stats', height: 100 + n, nonces_per_s: 1.5, nonces: n * 2, found: n > 1 ? 1 : 0, accepted: n > 1 ? 1 : 0, threads: Number(arg('--threads')) });
  if (n === 2) out({ event: 'block_accepted', height: 101, block_hash: 'cd'.repeat(32), nonce: 7, job: '${JOB}' });
}, 700);
process.on('SIGTERM', () => process.exit(0));
`
);
chmodSync(FAKE, 0o755);

// dist copy with the permission granted at install
cpSync(DIST, GRANTED, { recursive: true });
const mf = JSON.parse(readFileSync(path.join(GRANTED, 'manifest.json'), 'utf8'));
mf.permissions = [...mf.permissions, 'nativeMessaging'];
mf.optional_permissions = (mf.optional_permissions ?? []).filter(p => p !== 'nativeMessaging');
writeFileSync(path.join(GRANTED, 'manifest.json'), JSON.stringify(mf, null, 2));

function writeHostManifest(extensionId) {
  const dir = path.join(PROFILE, 'NativeMessagingHosts');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'ag.cadre.miner.json'),
    JSON.stringify({
      name: 'ag.cadre.miner',
      description: 'Cadre miner control (miner-check)',
      path: HOST,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${extensionId}/`],
    })
  );
}

const minerPid = () => {
  try {
    return Number(readFileSync(path.join(HOME, 'wallet-miner.pid'), 'utf8')) || null;
  } catch {
    return null;
  }
};
const alive = pid => {
  try {
    execFileSync('ps', ['-p', String(pid)], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

const { ctx, sw, extensionId } = await launchWallet({
  dist: GRANTED,
  profileDir: PROFILE,
  viewport: { width: 390, height: 600 },
});
try {
  await seedWallet(ctx, { extensionId, sw, secret: SECRET, password: PASSWORD, network: NET });
  const page = await ctx.newPage();
  const go = async route => {
    await page.goto(`chrome-extension://${extensionId}/popup.html#${route}`);
    await page.waitForLoadState('domcontentloaded');
  };
  const panel = () => page.locator('[data-testid=miner-control]').innerText();

  // 1. no host manifest yet: install command with this wallet's id
  await go('/agent/rewards');
  await page.waitForSelector('[data-testid=miner-install]', { timeout: 20000 });
  const cmd = await page.locator('[data-testid=miner-command]').innerText();
  check(
    'no host: installer command with --wallet-only and this extension id',
    cmd ===
      `curl -fsSL ${NET.siteUrl}/install-miner.sh | bash -s -- --wallet-only --extension-id ${extensionId}`,
    cmd
  );
  await page.screenshot({ path: path.join(SHOTS, '30a-miner-install.png') });

  // 2. host registered: "I ran it, check again" finds it, stopped, threads default half the cores
  writeHostManifest(extensionId);
  await page.getByTestId('miner-check-again').click();
  await page.waitForSelector('[data-testid=miner-stopped]', { timeout: 15000 });
  const stopped = await panel();
  check(
    'host found: stopped, pays this account',
    /Stopped/.test(stopped) && stopped.includes(`${ME.slice(0, 4)}…${ME.slice(-4)}`),
    stopped
  );
  await page.getByTestId('miner-threads-down').click();
  const threads = await page.locator('[data-testid=miner-threads]').innerText();
  await page.screenshot({ path: path.join(SHOTS, '30b-miner-stopped.png') });

  // 3. start: the host spawns the miner with this account's ADDRESS only
  await page.getByTestId('miner-start').click();
  await page.waitForSelector('[data-testid=miner-running]', { timeout: 15000 });
  const pid = minerPid();
  const cfg = JSON.parse(readFileSync(path.join(HOME, 'wallet-miner.json'), 'utf8'));
  check(
    'start: miner runs with --payout-address of this account, chosen threads, network RPC',
    !!pid &&
      alive(pid) &&
      cfg.payout === ME &&
      `${cfg.threads} of` === threads.split(' ').slice(0, 2).join(' ') &&
      cfg.rpc[0] === NET.chainRpc &&
      cfg.pool === null,
    JSON.stringify(cfg)
  );
  const log = readFileSync(path.join(HOME, 'wallet-miner.log'), 'utf8');
  check(
    'start: no key material passed to the miner',
    !log.includes(SECRET) && !/secret|seed/i.test(log)
  );

  // 4. live numbers: speed, height, the block it found and the job it works on
  await page.waitForSelector('[data-testid=miner-block]', { timeout: 15000 });
  await sleep(3500);
  const running = await panel();
  check(
    'running: speed, height, blocks this run, current job',
    /Mining/.test(running) &&
      /1\.50 nonces\/s/.test(running) &&
      /Blocks this run\s*1/.test(running) &&
      /Block 101: paid job abababab/.test(running) &&
      /inference segment abababab/.test(running),
    running
  );
  await page.screenshot({ path: path.join(SHOTS, '30c-miner-running.png') });

  // 5. Agent tab shows it is on
  await go('/agent');
  await page.waitForSelector('[data-testid=agent-rewards-row]', { timeout: 15000 });
  await sleep(1500);
  const row = await page.locator('[data-testid=agent-rewards-row]').innerText();
  check(
    'agent tab: Mining row says it is on',
    /Mining on this computer/.test(row) && /On/.test(row),
    row
  );

  // 6. the job link opens the wallet's Job page
  await go('/agent/rewards');
  await page.waitForSelector('[data-testid=miner-job]', { timeout: 15000 });
  await page.getByTestId('miner-job').click();
  await page.waitForTimeout(800);
  check('job link opens the Job page', page.url().includes(`/jobs/job/${JOB}`), page.url());

  // 7. closing the wallet does not stop the miner; Stop does
  await page.close();
  await sleep(1000);
  check('miner keeps running with the wallet closed', alive(pid));
  const page2 = await ctx.newPage();
  await page2.goto(`chrome-extension://${extensionId}/popup.html#/agent/rewards`);
  await page2.waitForSelector('[data-testid=miner-stop]', { timeout: 15000 });
  await page2.getByTestId('miner-stop').click();
  await page2.waitForSelector('[data-testid=miner-stopped]', { timeout: 15000 });
  await sleep(500);
  check('stop: the miner process is gone and the panel says Stopped', !alive(pid));
  await page2.screenshot({ path: path.join(SHOTS, '30d-miner-after-stop.png') });
} catch (e) {
  check('miner-check ran to the end', false, String(e?.message ?? e).split('\n')[0]);
} finally {
  const pid = minerPid();
  if (pid && alive(pid)) {
    // only the fake miner this run started (path checked)
    const cmdline = execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
    });
    if (cmdline.includes(FAKE)) process.kill(pid, 'SIGTERM');
  }
  await ctx.close();
}

// The plain build asks for the permission on click ("Connect the miner").
const plain = await launchWallet({
  dist: DIST,
  profileDir: `${PROFILE}-plain`,
  viewport: { width: 390, height: 600 },
});
try {
  await seedWallet(plain.ctx, {
    extensionId: plain.extensionId,
    sw: plain.sw,
    secret: SECRET,
    password: PASSWORD,
    network: NET,
  });
  const p = await plain.ctx.newPage();
  await p.goto(`chrome-extension://${plain.extensionId}/popup.html#/agent/rewards`);
  await p.waitForSelector('[data-testid=miner-connect]', { timeout: 20000 });
  check('plain build: nativeMessaging is optional, panel offers Connect the miner', true);
  const mfPlain = JSON.parse(readFileSync(path.join(DIST, 'manifest.json'), 'utf8'));
  check(
    'manifest: nativeMessaging only in optional_permissions',
    !mfPlain.permissions.includes('nativeMessaging') &&
      mfPlain.optional_permissions?.includes('nativeMessaging')
  );
  await p.screenshot({ path: path.join(SHOTS, '30e-miner-connect.png') });
} catch (e) {
  check('plain build check ran', false, String(e?.message ?? e).split('\n')[0]);
} finally {
  await plain.ctx.close();
  rmSync(`${PROFILE}-plain`, { recursive: true, force: true });
}

const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} miner checks passed`);
process.exit(failed ? 1 : 0);
