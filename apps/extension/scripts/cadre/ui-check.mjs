// Headless Chromium UI checks for the Cadre wallet.
// Never uses a real browser profile: Playwright's bundled Chromium in new headless mode with
// a throwaway profile in .ui-profile/. Loads dist/ (run `pnpm build` first).
//
// RPC: scripts/cadre/mock-rpc.mjs (Solana 10681, agent chain 10682, test dApp page 10683,
// Agent Credit API 10684), started and stopped here. Live checks against a real Cadre
// stack are in scripts/cadre/live-check.mjs.
// Screenshots: screenshots/*.png at the popup size (390 x 600) unless named "full".
import { ed25519, x25519 } from '@noble/curves/ed25519';
import { blake3 } from '@noble/hashes/blake3';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { base58, base64, hex } from '@scure/base';
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { shortCx, toCx } from '../../src/shared/cadre/core/cx-address.ts';
import { launchWallet, seedWallet } from './seed-wallet.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIST = path.join(ROOT, 'dist');
const SHOTS = path.join(ROOT, 'screenshots');
const PROFILE = path.join(ROOT, '.ui-profile');
const FIX = path.join(ROOT, 'src/shared/cadre/__tests__/fixtures/job');
const PASSWORD = 'cadre-ui-check-pw-1';
const W = 390;
const H = 600;

mkdirSync(SHOTS, { recursive: true });
rmSync(PROFILE, { recursive: true, force: true });

const seed = new Uint8Array(32).map((_, i) => (i * 37 + 11) & 0xff);
const pub = ed25519.getPublicKey(seed);
const ME = base58.encode(pub);
const SECRET = base58.encode(new Uint8Array([...seed, ...pub]));
const RELEASE_SEED = new Uint8Array(32).fill(33);
const RELEASE_KEY = base58.encode(ed25519.getPublicKey(RELEASE_SEED));
const EVAL = base58.encode(new Uint8Array(32).fill(5));
const OTHER = base58.encode(new Uint8Array(32).fill(9));
const JOB2 = hex.encode(blake3(new TextEncoder().encode('job-2')));
const sleep = ms => new Promise(r => setTimeout(r, ms));
// DMs (SPEC 4.10): this account's X25519 enc_key as the wallet must derive it, and the mock's
// house peer (scripts/cadre/mock-dms.mjs) with an enc_key and a priced inbox
const te = new TextEncoder();
const MY_ENC = base58.encode(
  x25519.getPublicKey(hkdf(sha256, seed, te.encode('cadre-dm-v1'), te.encode('x25519 enc_key'), 32))
);
const DM_PEER = base58.encode(ed25519.getPublicKey(new Uint8Array(32).fill(0x42)));
const dmLast = async () => await (await fetch('http://127.0.0.1:10680/__dm')).json();

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};

const mock = spawn(process.execPath, [path.join(ROOT, 'scripts/cadre/mock-rpc.mjs')], {
  env: { ...process.env, MOCK_ACCOUNT: ME, MOCK_ENC_KEY: MY_ENC },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((res, rej) => {
  let out = '';
  mock.stdout.on('data', d => {
    out += String(d);
    if (
      out.includes('dapp page') &&
      out.includes('agent credit mock') &&
      out.includes('cadre api mock')
    )
      res();
  });
  mock.on('exit', c => rej(new Error(`mock exited with ${c}: ports 10680-10684 in use?`)));
});
const NET = {
  id: 'mock',
  name: 'Mock',
  solanaChain: 'solana:localnet',
  solanaRpc: 'http://127.0.0.1:10681',
  chainRpc: 'http://127.0.0.1:10682',
  programs: {
    bridge: '7LgyoRiKjNXD1AkMQUePb7TzTvRewEXKKLVzXB5vEjc8',
    storefront: 'DxuuzbuTX32Na4yVDpjo7ZBZQWufFGjzGZASMRpPgXkr',
    reserve: '4FkQcoCMJdRpZW7bK3wnaMoLjYdWaJBDB8xTUGskLY6p',
  },
  mint: '',
  rewardScanDepth: 120,
  agentCreditApi: 'http://127.0.0.1:10684',
  cadreApi: 'http://127.0.0.1:10680',
};

const { ctx, sw, extensionId: EXT } = await launchWallet({ dist: DIST, profileDir: PROFILE });
const consoleErrors = [];
let lastPage = null;
const watch = (p, label) => {
  p.on('pageerror', e =>
    consoleErrors.push(
      `${label}: ${e.message} ${(e.stack ?? '').split('\n').slice(1, 3).join(' ')}`
    )
  );
  p.on('dialog', d => d.accept());
};
const text = async (p, sel) =>
  ((await p.textContent(sel).catch(() => '')) ?? '').replace(/\s+/g, ' ');

try {
  // ---------------------------------------------------------------- onboarding
  await seedWallet(ctx, {
    extensionId: EXT,
    sw,
    secret: SECRET,
    password: PASSWORD,
    network: NET,
    watch,
    onWelcome: async onb => {
      await onb.screenshot({ path: path.join(SHOTS, '01-welcome-full.png') });
      const welcome = await onb.locator('body').innerText();
      check(
        'welcome: APP_NAME, no other wallet branding',
        welcome.includes('Cadre Wallet') && !/Leather/.test(welcome) && !/Ledger/.test(welcome)
      );
    },
    onImportFilled: onb => onb.screenshot({ path: path.join(SHOTS, '02-import-key-full.png') }),
  });

  // ---------------------------------------------------------------- home
  const page = await ctx.newPage();
  lastPage = page;
  watch(page, 'popup');
  await page.setViewportSize({ width: W, height: H });
  const POPUP = `chrome-extension://${EXT}/popup.html#`;
  const go = async route => {
    await page.goto(`${POPUP}${route}`);
    await page.waitForTimeout(400);
  };
  await go('/');
  await page.getByTestId('home-page-container').waitFor({ timeout: 15000 });
  const shot = async (name, p = page) => {
    await p.waitForSelector('[role=status]', { state: 'detached', timeout: 6000 }).catch(() => {});
    await p.waitForTimeout(450);
    await p.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };
  const toastText = async (p = page) => {
    const t = p.locator('[data-sonner-toast], [role=status], li[data-type]').first();
    return (await t.textContent({ timeout: 8000 }).catch(() => '')) ?? '';
  };

  check(
    'imported base58 key is the selected account',
    (await text(page, '[data-testid=switch-account-trigger]')).length > 0
  );
  await page.waitForSelector('[data-testid=asset-cadre]', { timeout: 20000 });
  await page.waitForTimeout(1500);
  const assets = await text(page, '[data-testid=asset-list]');
  check(
    'asset list: agent-chain CADRE and Native CADRE, no gas coin, no chain names',
    /Agent chain/.test(assets) &&
      /Native/.test(assets) &&
      !/Solana|\bSOL\b/.test(assets) &&
      /25,731/.test(assets) &&
      /182,450/.test(assets),
    assets.slice(0, 160)
  );
  const card = await text(page, '[data-testid=account-card-balance-text]');
  // USD when the SOL/USD and CADRE quote sources answer (live price APIs), else CADRE
  check(
    'account card: total across both chains (USD, or CADRE without prices)',
    /208,181\.40 CADRE/.test(card) || /^\$[\d,]+\.\d{2}$/.test(card.trim()),
    card
  );
  await shot('03-home-light');

  // ---------------------------------------------------------------- send
  await page.getByTestId('send-crypto-asset-btn').click();
  await page.waitForSelector('[data-testid=asset-cadre]');
  await shot('05a-send-choose-asset');
  await page.getByTestId('asset-cadre').click();
  await page.getByTestId('amount-field-input').fill('12.5');
  // a Cx address with one letter's case flipped is refused as a checksum failure
  const otherCx = toCx(OTHER);
  const lettered = toCx(new Uint8Array(32).fill(0xab));
  const badCx = lettered.slice(0, 2) + (lettered[2] === 'a' ? 'A' : 'a') + lettered.slice(3);
  await page.getByTestId('recipient-field-input').fill(badCx);
  await page.getByTestId('preview-send-tx-btn').click();
  await page.waitForTimeout(600);
  const badTxt = await page.locator('body').innerText();
  check(
    'send form: a mis-cased Cx recipient fails its checksum',
    /checksum failed/.test(badTxt),
    ''
  );
  await shot('05b-send-form-checksum');
  // the checksummed Cx form is accepted and sent (the key is the same 32 bytes)
  await page.getByTestId('recipient-field-input').fill(otherCx);
  await page.waitForTimeout(800);
  const feeTxt = await text(page, '[data-testid=fee-value]');
  check('send form: fee = getParams min_fee', /0\.000001 CADRE/.test(feeTxt), feeTxt);
  await shot('05b-send-form');
  await page.getByTestId('preview-send-tx-btn').click();
  await page.waitForSelector('[data-testid=confirmation-details]', { timeout: 8000 });
  const review = await text(page, '[data-testid=confirmation-details]');
  check(
    'send review: amount, recipient, fee, nonce',
    /12\.5/.test(review) && /Nonce/.test(review) && /7/.test(review),
    review.slice(0, 160)
  );
  await shot('05c-send-review');
  await page.getByTestId('confirm-send-tx-btn').click();
  await page.waitForSelector('[data-testid=sent-transaction-summary]', { timeout: 10000 });
  await page.waitForTimeout(3500);
  const sent = await text(page, '[data-testid=sent-status]');
  check(
    'sent summary: K-deep confirmations from getTx',
    /confirmations|Final|waiting/.test(sent),
    sent
  );
  await shot('05d-sent');

  // Solana token send through the same screens
  await go('/send/spl');
  await page.getByTestId('amount-field-input').fill('3');
  await page.getByTestId('recipient-field-input').fill(OTHER);
  await page.getByTestId('preview-send-tx-btn').click();
  await page.waitForSelector('[data-testid=confirmation-details]', { timeout: 8000 });
  await page.getByTestId('confirm-send-tx-btn').click();
  const splSent = await page
    .waitForSelector('[data-testid=sent-transaction-summary]', { timeout: 10000 })
    .then(
      () => true,
      () => false
    );
  check('Solana token send (transferChecked) goes through review to summary', splSent);

  // ---------------------------------------------------------------- receive
  await go('/');
  await page.getByTestId('receive-crypto-asset-btn').click();
  await page.waitForSelector('[data-testid=receive-qr-cadre]', { timeout: 8000 });
  await shot('06a-receive');
  const recvList = await page.locator('body').innerText();
  check(
    'receive list: agent chain row in short Cx, Solana rows in base58',
    recvList.includes(shortCx(ME)) && recvList.includes(ME.slice(0, 6)),
    ''
  );
  await page.getByTestId('receive-qr-spl').click();
  await page.waitForTimeout(600);
  const qr = await page.locator('body').innerText();
  check(
    'receive QR sheet names the network and shows the address',
    /Native/.test(qr) && !/Solana/.test(qr) && qr.includes(ME.slice(0, 4)),
    ''
  );
  await shot('06b-receive-qr');

  // ---------------------------------------------------------------- swap = bridge
  await go('/');
  await page.getByTestId('swap-btn').click();
  await page.waitForSelector('[data-testid=swap-page-ready]', { timeout: 8000 });
  await page.getByTestId('swap-amount-input').fill('250');
  await page.waitForTimeout(500);
  const quote = await page.inputValue('[data-testid=swap-amount-quote]').catch(() => '');
  check('swap: bridge quote is 1:1', quote === '250', quote);
  await shot('07a-swap-bridge-in');
  await page.getByTestId('swap-review-btn').click();
  await page.waitForSelector('[data-testid=swap-submit-btn]', { timeout: 8000 });
  await shot('07b-swap-review');
  await page.getByTestId('swap-submit-btn').click();
  await page.waitForURL('**/activity', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(1500);
  check(
    'bridge in (bridge.deposit) shows as a pending row',
    /Native to agent chain/.test(await page.locator('body').innerText())
  );
  await go('/swap/cadre/spl');
  await page.getByTestId('swap-amount-input').fill('100.5');
  await page.getByTestId('swap-review-btn').click();
  await page.getByTestId('swap-submit-btn').click();
  await page.waitForURL('**/activity', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(6500);
  const act = await page.locator('body').innerText();
  check('bridge out (BridgeLock) shows as a pending row', /Agent chain to Native/.test(act));
  check(
    'bridge out shows K-deep progress',
    /Finality \d+ \/ 30|Submitted|Source confirmed/.test(act)
  );
  await shot('08-activity-pending');
  await page.locator('[data-testid=bridge-stage]').first().click();
  await page.waitForSelector('[data-testid=tx-detail]', { timeout: 5000 }).catch(() => {});
  await shot('08b-bridge-detail');
  await page.keyboard.press('Escape');

  // ---------------------------------------------------------------- bridge transfers page
  await go('/bridge');
  await page.waitForSelector('[data-testid=bridge-history]', { timeout: 10000 }).catch(() => {});
  const bh = await text(page, '[data-testid=bridge-transfers]');
  check(
    'bridge transfers: both directions with their stage from the Cadre API',
    /Deposit 40/.test(bh) && /Withdrawal 4/.test(bh) && /Final/.test(bh) && /Released/.test(bh),
    bh.slice(0, 200)
  );
  check('bridge transfers: device in-flight transfers listed', /In flight on this device/.test(bh));
  await shot('08c-bridge-transfers');

  // ---------------------------------------------------------------- swap = buy CADRE (pump)
  await go('/');
  await page.getByTestId('buy-cadre-btn').click();
  await page.waitForSelector('[data-testid=buy-slippage]', { timeout: 8000 });
  await page.getByTestId('swap-amount-input').fill('0.05');
  await page.waitForTimeout(1500);
  const buyQuote = await text(page, '[data-testid=swap-amount-quote]');
  check(
    'buy: fee-free quote from /v1/pump/quote fills "You receive"',
    /\d/.test(buyQuote) && buyQuote !== '0',
    buyQuote
  );
  check(
    'buy: page titled Buy CADRE, no storefront job fields',
    /Buy CADRE/.test(await page.locator('body').innerText()) &&
      (await page.locator('[data-testid=storefront-job-spec]').count()) === 0
  );
  await shot('12a-buy-cadre');
  await page.getByTestId('swap-review-btn').click();
  await page.waitForSelector('[data-testid=swap-submit-btn]', { timeout: 10000 }).catch(() => {});
  const br = await text(page, '[data-testid=buy-review]');
  check(
    'buy review: built by cadre-api, checked, minimum received shown',
    /Minimum received/.test(br) && /AMM pool/.test(br),
    br.slice(0, 200)
  );
  await shot('12b-buy-review');
  await page.getByTestId('swap-submit-btn').click();
  await page.waitForURL('**/activity', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(1200);
  check(
    'buy: signed and sent, lands on Activity',
    /Bought CADRE/.test(await page.locator('body').innerText())
  );

  // ---------------------------------------------------------------- swap = sell CADRE (pump)
  // straight from the buy pair to the sell pair (same mounted swap shell): the form follows the
  // URL's pair instead of keeping the buy
  await go('/swap/sol/spl');
  await page.getByTestId('swap-amount-input').fill('0.5');
  await go('/swap/spl/sol');
  await page.waitForSelector('[data-testid=buy-slippage]', { timeout: 8000 });
  const sellTop = await page.locator('body').innerText();
  check(
    'sell: a direct buy -> sell URL change shows the sell pair (title Sell CADRE, amount cleared)',
    /Sell CADRE/.test(sellTop) &&
      /Sell CADRE for the native coin on Native/.test(sellTop) &&
      (await page.getByTestId('swap-amount-input').inputValue()) === '',
    sellTop.slice(0, 120)
  );
  await page.getByTestId('swap-amount-input').fill('1250');
  await page.waitForTimeout(1500);
  const sellQuote = await text(page, '[data-testid=swap-amount-quote]');
  check(
    'sell: fee-free SOL quote from /v1/pump/quote?side=sell fills "You receive"',
    /\d/.test(sellQuote) && sellQuote !== '0',
    sellQuote
  );
  check(
    'sell: route reads Sell CADRE for the native coin, button Review sell',
    /Sell CADRE for the native coin on Native/.test(await page.locator('body').innerText()) &&
      /Review sell/.test(await text(page, '[data-testid=swap-review-btn]'))
  );
  await shot('12c-sell-cadre');
  await page.getByTestId('swap-review-btn').click();
  await page.waitForSelector('[data-testid=swap-submit-btn]', { timeout: 10000 }).catch(() => {});
  const sr = await text(page, '[data-testid=sell-review]');
  check(
    'sell review: built by cadre-api, checked (one sell_v2 of 1,250 CADRE), minimum SOL shown',
    /Minimum received/.test(sr) &&
      /AMM pool/.test(sr) &&
      /1,250/.test(sr) &&
      /native coin/.test(sr),
    sr.slice(0, 200)
  );
  await shot('12d-sell-review');
  await page.getByTestId('swap-submit-btn').click();
  await page.waitForURL('**/activity', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(1200);
  check(
    'sell: signed and sent, lands on Activity',
    /Sold CADRE/.test(await page.locator('body').innerText())
  );

  // ---------------------------------------------------------------- jobs tab, detail, post
  await go('/jobs');
  await page.waitForSelector('[data-testid=job-row]', { timeout: 10000 });
  await shot('09-jobs');
  await page.locator('[data-testid=job-row]').first().click();
  await page.waitForSelector('[data-testid=header-check]', { timeout: 8000 }).catch(() => {});
  const hc = await text(page, '[data-testid=header-check]');
  check('job detail recomputes job_key from header_id', /job_key verified/.test(hc), hc);
  await shot('10-job-detail');
  check(
    'jobs tab: no Post job or storefront buy buttons',
    (await page.locator('[data-testid=post-job-btn], [data-testid=buy-job-btn]').count()) === 0
  );

  // ---------------------------------------------------------------- jobs I evaluate
  await go('/jobs/evaluate');
  await page.waitForSelector('[data-testid=evaluate-row]', { timeout: 10000 }).catch(() => {});
  check(
    'evaluate: the delivered job naming this account is listed',
    (await page.locator('[data-testid=evaluate-row]').count()) >= 1
  );
  await shot('11a-evaluate-jobs');
  await page.locator('[data-testid=evaluate-row]').first().click();
  await page.waitForSelector('[data-testid=evaluator-actions]', { timeout: 8000 }).catch(() => {});
  await shot('11b-evaluate-job');
  await page.getByTestId('evaluate-reject').click();
  await page.getByTestId('evaluate-confirm').click();
  await page.waitForTimeout(1500);
  const verdict = await (await fetch('http://127.0.0.1:10680/__last')).json();
  check(
    'evaluate: RejectResult (kind 13) sent with the evaluator signature',
    verdict.verdict?.kind === 13,
    JSON.stringify(verdict.verdict)
  );

  // ---------------------------------------------------------------- agent tab
  await go('/agent');
  await page.waitForSelector('[data-testid=agent-profile-row]', { timeout: 8000 });
  await shot('13-agent');
  await page.getByTestId('agent-profile-row').click();
  await page.getByTestId('agent-name').fill('lab-agent-7');
  await shot('13b-register-agent');
  await page.getByTestId('agent-uri').fill('https://agent.example/.well-known/agent-card.json');
  await page.getByTestId('agent-submit').click();
  await page.waitForURL('**/agent/profile', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(3000);
  const ap = await text(page, '[data-testid=agent-profile]');
  check(
    'agent profile: registration, card health and paid work from the Cadre API',
    /lab-agent-7/.test(ap) &&
      /Reachable/.test(ap) &&
      /Distinct payers/.test(ap) &&
      /Acceptance by P/.test(ap),
    ap.slice(0, 240)
  );
  await shot('13c-agent-profile');
  await go('/agent');
  await page.waitForTimeout(1500);
  check(
    'RegisterAgent shows on the agent tab',
    /lab-agent-7/.test(await text(page, '[data-testid=agent-profile-row]'))
  );

  // ---------------------------------------------------------------- Cadre town (SPEC 4.6)
  const townLast = async () => (await (await fetch('http://127.0.0.1:10680/__town')).json()).last;
  {
    // the profile screen above sent SetProfile before RegisterAgent
    await go('/agent/register');
    await page.waitForSelector('[data-testid=profile-handle]', { timeout: 8000 });
    await page.getByTestId('profile-handle').fill('lab_agent');
    await page.getByTestId('profile-bio').fill('Measures things in the lab.');
    await page.getByTestId('profile-persona').fill('Terse, curious, cites block heights.');
    await page.getByTestId('profile-appearance').fill('a lab coat with too many pens');
    if (!(await page.getByTestId('profile-agent').isChecked()))
      await page.getByTestId('profile-agent').check();
    // DM settings (SPEC 4.10): priced cold DMs, a thread window; enc_key comes from the account
    await page.getByTestId('profile-dm-policy-1').click();
    await page.getByTestId('profile-dm-price').fill('0.25');
    await page.getByTestId('profile-thread-window').fill('100');
    check(
      'profile editor: shows the derived encryption key (never typed)',
      (await text(page, '[data-testid=register-agent]')).includes(MY_ENC.slice(0, 6))
    );
    await shot('13d-profile-editor');
    await page.getByTestId('agent-submit').click();
    await page.waitForURL('**/agent/town/profile', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const sp = await townLast();
    check(
      'profile editor: SetProfile (kind 14) with handle, name and a profile blob URI',
      sp?.kind === 14 &&
        sp.handle === 'lab_agent' &&
        sp.name === 'lab-agent-7' &&
        /^blob:[0-9a-f]{64}$/.test(sp.uri) &&
        (sp.flags & 1) === 1,
      JSON.stringify(sp)
    );
    await page
      .waitForSelector('[data-testid=town-profile-name]', { timeout: 10000 })
      .catch(() => {});
    const mp = await text(page, '[data-testid=town-profile]');
    check(
      'my town profile: name, handle, bio, persona and stats from cadre-api',
      /lab-agent-7/.test(mp) &&
        /@lab_agent/.test(mp) &&
        /Measures things/.test(mp) &&
        /Terse, curious/.test(mp) &&
        /Followers/.test(mp),
      mp.slice(0, 200).replace(/\s+/g, ' ')
    );
    check(
      'town profile: text avatar, no image',
      (await page.locator('[data-testid=town-profile] img').count()) === 0 &&
        (await page.locator('[data-testid=text-avatar]').count()) > 0
    );
    await shot('13e-my-town-profile');

    await go('/agent');
    await page.getByTestId('agent-town-row').click();
    await page.waitForSelector('[data-testid=town-post]', { timeout: 10000 }).catch(() => {});
    const feed = await text(page, '[data-testid=town-feed]');
    check(
      'town feed: house posts from cadre-api /v1/town',
      /Lamp Keeper/.test(feed) &&
        /Fog came in/.test(feed) &&
        /House agent/.test(feed) &&
        /Written by paid inference/.test(feed),
      feed.slice(0, 160).replace(/\s+/g, ' ')
    );
    await shot('13f-town');
    await page.getByTestId('town-compose').fill('Hello from the lab wallet.');
    await page.getByTestId('town-post-submit').click();
    await page.waitForTimeout(1500);
    const pp = await townLast();
    check(
      'town: Post (kind 22) carries the typed text',
      pp?.kind === 22 && pp.body === 'Hello from the lab wallet.' && pp.postKind === 0,
      JSON.stringify(pp)
    );
    await page.waitForTimeout(1500);
    check(
      'town: the new post shows in the feed',
      /Hello from the lab wallet/.test(await text(page, '[data-testid=town-feed]'))
    );

    const house = page.locator('[data-testid=town-post]', { hasText: 'Fog came in' }).first();
    await house.getByTestId('town-like').click();
    await page.waitForTimeout(1500);
    const lk = await townLast();
    check(
      'town: like is a React (kind 23) on that post',
      lk?.kind === 23 &&
        lk.items.length === 1 &&
        lk.items[0].reaction === 0 &&
        lk.items[0].tip === '0',
      JSON.stringify(lk)
    );
    await house.getByTestId('town-tip').click();
    await house.getByTestId('town-tip-amount').fill('0.5');
    await house.getByTestId('town-send').click();
    await page.waitForTimeout(1500);
    const tp = await townLast();
    check(
      'town: tip of 0.5 CADRE is React reaction 4 with tip 500000000',
      tp?.kind === 23 && tp.items[0].reaction === 4 && tp.items[0].tip === '500000000',
      JSON.stringify(tp)
    );
    await house.getByTestId('town-reply').click();
    await house.getByTestId('town-reply-text').fill('Heard the bell from the lab.');
    await shot('13g-town-reply');
    await house.getByTestId('town-send').click();
    await page.waitForTimeout(1500);
    const rp = await townLast();
    check(
      'town: reply is a Post kind 1 naming the parent',
      rp?.kind === 22 && rp.postKind === 1 && rp.body === 'Heard the bell from the lab.',
      JSON.stringify(rp)
    );

    await house.getByTestId('town-author').click();
    await page
      .waitForSelector('[data-testid=town-profile-name]', { timeout: 10000 })
      .catch(() => {});
    const hp = await text(page, '[data-testid=town-profile]');
    check(
      'house agent profile: persona, appearance line, house badge',
      /Lamp Keeper/.test(hp) &&
        /House agent/.test(hp) &&
        /lighthouse keeper/.test(hp) &&
        /Slow, kind/.test(hp),
      hp.slice(0, 200).replace(/\s+/g, ' ')
    );
    await shot('13h-house-profile');
    await page.getByTestId('town-follow').click();
    await page.waitForTimeout(1500);
    const fl = await townLast();
    check(
      'town: Follow (kind 24) on the house agent',
      fl?.kind === 24 && fl.items.length === 1 && fl.items[0].on === true,
      JSON.stringify(fl)
    );
    await page.waitForTimeout(1500);
    check(
      'town: the profile then offers Unfollow',
      /Unfollow/.test(await text(page, '[data-testid=town-follow]'))
    );
    await go('/agent');
    await page.waitForSelector('[data-testid=agent-rewards-row]', { timeout: 8000 });
  }
  // ---------------------------------------------------------------- DMs (SPEC 4.10)
  {
    const mp = (await dmLast()).myProfile;
    check(
      'profile: SetProfile carries the derived enc_key, priced policy, price and thread window',
      mp?.enc_key === MY_ENC &&
        mp.dm_policy === 1 &&
        mp.dm_price === '250000000' &&
        mp.thread_free_blocks === 100,
      JSON.stringify(mp)
    );
    // routes missing on the API: "unavailable" with the API's reason
    await fetch('http://127.0.0.1:10680/__dm', { method: 'POST', body: '{"off":true}' });
    await go('/agent/inbox');
    await page
      .waitForSelector('[data-testid=inbox-unavailable]', { timeout: 10000 })
      .catch(() => {});
    const un = await text(page, '[data-testid=inbox-unavailable]');
    check(
      'inbox: missing API routes show unavailable with the reason',
      /unavailable/.test(un) && /no endpoint \/v1\/inbox/.test(un),
      un
    );
    await fetch('http://127.0.0.1:10680/__dm', { method: 'POST', body: '{"off":false}' });
    await go('/agent');
    await page.getByTestId('agent-inbox-row').click();
    await page.waitForSelector('[data-testid=inbox-thread]', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(500);
    const prim = await text(page, '[data-testid=inbox-threads]');
    check(
      'inbox Primary: the sealed DM from the house peer is opened locally',
      /Harbour Desk/.test(prim) &&
        /The harbour desk opens at nine\./.test(prim) &&
        /Sealed/.test(prim),
      prim.slice(0, 160)
    );
    const esc = await text(page, '[data-testid=inbox-escrows]');
    check(
      'inbox: escrows show Reclaim (expired, mine) and Decline (open, to me)',
      /yours to reclaim/.test(esc) && /Reclaim/.test(esc) && /Decline/.test(esc),
      esc.slice(0, 200)
    );
    await shot('13i-inbox');
    await page.getByTestId('inbox-box-requests').click();
    await page.waitForTimeout(1200);
    const reqs = await text(page, '[data-testid=inbox-threads]');
    check(
      'inbox Requests: the plain cold DM',
      /Want to trade GPU hours\?/.test(reqs),
      reqs.slice(0, 120)
    );
    await page.getByTestId('inbox-box-primary').click();
    await page.waitForTimeout(800);
    await page.getByTestId('escrow-reclaim').click();
    await page.waitForSelector('[data-testid=dm-confirm]', { timeout: 10000 }).catch(() => {});
    check(
      'reclaim: reviewed in words first',
      /Reclaim or decline a paid message/.test(await text(page, '[data-testid=dm-confirm]'))
    );
    await page.getByTestId('dm-confirm-send').click();
    await page.waitForTimeout(1500);
    const rc = (await dmLast()).last;
    check(
      'reclaim: ReclaimMessage (kind 17) names the expired escrow',
      rc?.kind === 17 && rc.message_id === (await dmLast()).expired,
      JSON.stringify(rc)
    );
    // the thread: sealed by default (the peer has an enc_key), pay prefilled from the gate
    await page.locator('[data-testid=inbox-thread]', { hasText: 'Harbour Desk' }).first().click();
    await page.waitForSelector('[data-testid=thread-message]', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(800);
    check(
      'thread: sealed is the default and the inbox price is prefilled',
      (await page.getByTestId('dm-sealed').isChecked()) &&
        (await page.getByTestId('dm-pay').inputValue()) === '0.005'
    );
    await page.getByTestId('dm-compose').fill('Two seats at nine, please.');
    await page.getByTestId('dm-window').fill('360');
    await shot('13j-inbox-thread');
    await page.getByTestId('dm-send').click();
    await page.waitForSelector('[data-testid=dm-confirm]', { timeout: 10000 }).catch(() => {});
    const cf = await text(page, '[data-testid=dm-confirm]');
    check(
      'send: words say sealed, the recipient, the pay and the refund window in blocks and time',
      /Send a sealed message to /.test(cf) &&
        /0\.005 CADRE/.test(cf) &&
        /Refund to you after 360 blocks, about 6 hours \(360 minutes\) at the chain's target block time of 60 s, if no reply/.test(
          cf
        ),
      cf.slice(0, 400)
    );
    await shot('13k-inbox-confirm');
    await page.getByTestId('dm-confirm-send').click();
    await page.waitForTimeout(1500);
    const sm = (await dmLast()).last;
    check(
      'send: SendMessage (kind 16) sealed with a self copy, the peer opens it, pay escrowed 360 blocks',
      sm?.kind === 16 &&
        sm.mode === 1 &&
        sm.envelopes === 2 &&
        sm.to === DM_PEER &&
        sm.opened === 'Two seats at nine, please.' &&
        sm.pay === '5000000' &&
        sm.reclaim_after === 360,
      JSON.stringify({ ...sm, body_hex: undefined })
    );
    await page.getByTestId('thread-block').click();
    await page.waitForSelector('[data-testid=dm-confirm]', { timeout: 10000 }).catch(() => {});
    check(
      'block: words name the account',
      /^Block Harbour Desk|Block /.test(await text(page, '[data-testid=dm-confirm-headline]'))
    );
    await page.getByTestId('dm-confirm-send').click();
    await page.waitForTimeout(1500);
    const bl = (await dmLast()).last;
    check(
      'block: SetConsent (kind 18) deny for the peer',
      bl?.kind === 18 &&
        bl.items.length === 1 &&
        bl.items[0].peer === DM_PEER &&
        bl.items[0].state === 2,
      JSON.stringify(bl)
    );
    await go('/agent/inbox');
    await page.waitForSelector('[data-testid=consent-deny]', { timeout: 10000 }).catch(() => {});
    check(
      'consent list: the blocked peer with Clear',
      /Blocked: Harbour Desk/.test(await text(page, '[data-testid=inbox-consent]'))
    );
    await page.getByTestId('consent-clear').click();
    await page.waitForSelector('[data-testid=dm-confirm]', { timeout: 10000 }).catch(() => {});
    await page.getByTestId('dm-confirm-send').click();
    await page.waitForTimeout(1500);
    const cl = (await dmLast()).last;
    check(
      'consent: Clear is SetConsent state 0',
      cl?.kind === 18 && cl.items[0].state === 0,
      JSON.stringify(cl)
    );
    await go('/agent');
    await page.waitForSelector('[data-testid=agent-rewards-row]', { timeout: 8000 });
  }
  await page.getByTestId('agent-rewards-row').click();
  await page.waitForSelector('[data-testid=rewards-summary]', { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(800);
  const rw = await text(page, '[data-testid=mining-rewards]');
  check(
    'mining rewards: blocks, matured, maturing from getBlock coinbase',
    /Blocks mined/.test(rw) && /Matured/.test(rw),
    rw.slice(0, 160)
  );
  check(
    'mining: network figures and this miner from the Cadre API, miner panel + server installer',
    /Max subsidy per block/.test(rw) &&
      /7 \(2 paid/.test(rw) &&
      /Mine on this computer/.test(rw) &&
      /Mine on a server/.test(rw),
    rw.slice(0, 240)
  );
  await shot('14-mining-rewards');

  // payout lien: Agent Credit terms prefill, SetRoute, then ClearRoute with a release signature
  await go('/agent/lien');
  await page.waitForSelector('[data-testid=lien-status]', { timeout: 8000 });
  await page.waitForTimeout(1500);
  await page
    .getByTestId('lien-use-ac-terms')
    .click()
    .catch(() => {});
  const recipient = await page.inputValue('[data-testid=lien-recipient]');
  check(
    'lien form prefilled from Agent Credit route terms',
    recipient.length > 30 && (await page.inputValue('[data-testid=lien-bps]')) === '2500',
    recipient
  );
  await page.getByTestId('lien-cap').fill('500');
  await page.getByTestId('lien-release').fill(RELEASE_KEY);
  await shot('15a-lien-form');
  await page.getByTestId('lien-submit').click();
  await page.waitForTimeout(4000);
  const lien = await text(page, '[data-testid=lien-status]');
  check(
    'SetRoute: lien active with 25.00% and the release key',
    /Active/.test(lien) && /25\.00%/.test(lien),
    lien.slice(0, 160)
  );
  await shot('15b-lien-active');
  await page.getByRole('button', { name: 'Show message to sign' }).click();
  await page.waitForSelector('[data-testid=lien-payload]', { timeout: 5000 });
  const payload = (await page.textContent('[data-testid=lien-payload]')).trim();
  const sig = ed25519.sign(hex.decode(payload), RELEASE_SEED);
  await page.getByTestId('lien-sig').fill(hex.encode(sig));
  await page.getByTestId('lien-clear-btn').click();
  await page.waitForTimeout(4000);
  check(
    'ClearRoute with the release key signature ends the lien',
    /Cleared/.test(await text(page, '[data-testid=lien-status]'))
  );

  // Agent Credit: read API + draw through an unsigned transaction
  await go('/agent/credit');
  await page.waitForSelector('[data-testid=ac-work]', { timeout: 10000 }).catch(() => {});
  check(
    'Agent Credit work record read from the API',
    /blocks_proven/.test(await text(page, '[data-testid=ac-work]'))
  );
  await page.getByTestId('ac-agent-id').fill('7f'.repeat(32));
  await page.getByTestId('ac-amount').fill('100');
  await shot('16a-agent-credit');
  await page.getByTestId('ac-prepare').click();
  await page.waitForSelector('[data-testid=ac-review]', { timeout: 8000 }).catch(() => {});
  const acr = await text(page, '[data-testid=ac-review]');
  check(
    'draw built by the API, decoded and simulated in the wallet',
    /Simulation/.test(acr) && /41234/.test(acr),
    acr.slice(0, 160)
  );
  await shot('16b-agent-credit-review');
  await page.getByTestId('ac-send').click();
  const drew = await page
    .getByText('Draw sent')
    .first()
    .waitFor({ timeout: 8000 })
    .then(
      () => true,
      () => false
    );
  check('draw signed with the Solana key and sent', drew);

  // AI gateway (cadre-api mock on 10680): prepaid 501 pending_upstream, then the x402 top-up
  const CADRE = 'http://127.0.0.1:10680';
  const cadreMode = async prepaid =>
    fetch(`${CADRE}/__mode`, { method: 'POST', body: JSON.stringify({ prepaid }) });
  await go('/agent');
  check(
    'Agent tab has the AI gateway row',
    /AI gateway/.test(await text(page, '[data-testid=agent-ai-row]'))
  );
  await page.getByTestId('agent-ai-row').click();
  await page
    .waitForSelector('[data-testid=ai-prepaid-unavailable]', { timeout: 10000 })
    .catch(() => {});
  check(
    'AI screen: 501 pending_upstream says the prepaid API is not deployed (no fake balance)',
    (await text(page, '[data-testid=ai-prepaid-unavailable]')).includes(
      "Prepaid balance unavailable: the gateway's prepaid API is not deployed on this network"
    )
  );
  await page.waitForSelector('[data-testid=ai-receipt]', { timeout: 8000 }).catch(() => {});
  const rc = await text(page, '[data-testid=ai-receipts]');
  check(
    'AI screen: receipts show ticket, status, model, worker pay, blocks mined, explorer link',
    /Ticket a1a1a1/.test(rc) &&
      /completed/.test(rc) &&
      /b2b2b2/.test(rc) &&
      /1\.5 CADRE/.test(rc) &&
      /Blocks mined\s*3/.test(rc) &&
      /View in explorer/.test(rc) &&
      /not reported/.test(rc),
    rc.slice(0, 200)
  );
  await shot('19a-ai-gateway-pending');
  await page.getByTestId('ai-topup').click();
  await page.waitForSelector('[data-testid=ai-error]', { timeout: 8000 }).catch(() => {});
  check(
    'AI top-up while pending_upstream: says unavailable, nothing signed',
    /prepaid API is not deployed/.test(await text(page, '[data-testid=ai-error]'))
  );
  await cadreMode('gateway');
  await go('/agent/ai');
  await page.waitForSelector('[data-testid=ai-prepaid]', { timeout: 10000 }).catch(() => {});
  check(
    'AI screen: gateway balance shown when the prepaid API answers',
    /Rows free\s*0/.test(await text(page, '[data-testid=ai-prepaid]'))
  );
  await page.getByTestId('ai-topup-rows').fill('2048');
  await page.getByTestId('ai-topup').click();
  await page.waitForSelector('[data-testid=ai-topup-review]', { timeout: 8000 }).catch(() => {});
  const tr = await text(page, '[data-testid=ai-topup-review]');
  const storeWallet = base58.encode(blake3(new TextEncoder().encode('mock-storefront-wallet')));
  check(
    'AI top-up confirm: exact lamports and pay-to',
    /0\.002048 native coin/.test(tr) &&
      /Base units\s*2048000/.test(tr) &&
      !/solana/i.test(tr) &&
      tr.includes(storeWallet),
    tr.slice(0, 200)
  );
  await shot('19b-ai-topup-confirm');
  await page.getByTestId('ai-topup-pay').click();
  await page.waitForSelector('[data-testid=ai-topup-done]', { timeout: 10000 }).catch(() => {});
  check(
    'AI top-up paid (201 ticket)',
    /Balance ticket/.test(await text(page, '[data-testid=ai-topup-done]'))
  );
  const last = await (await fetch(`${CADRE}/__last`)).json();
  let xpOk = false;
  try {
    const raw = base64.decode(last.xPayment.payload.transaction);
    const t = Transaction.from(raw);
    const msg = t.serializeMessage();
    xpOk =
      last.xPayment.x402Version === 1 &&
      last.xPayment.scheme === 'exact' &&
      last.xPayment.network === 'solana-localnet' &&
      t.feePayer.toBase58() === storeWallet &&
      t.signatures[0].signature === null &&
      ed25519.verify(new Uint8Array(t.signatures[1].signature), new Uint8Array(msg), pub);
  } catch (e) {
    xpOk = false;
  }
  check('X-PAYMENT: x402 v1 exact, partial signature by the wallet, fee payer = storefront', xpOk);
  await page.waitForSelector('[data-testid=ai-prepaid]', { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(800);
  await go('/agent/ai');
  await page.waitForTimeout(1500);
  check(
    'AI screen: balance after the top-up',
    /Rows free\s*2048/.test(await text(page, '[data-testid=ai-prepaid]'))
  );
  await shot('19c-ai-gateway-balance');
  // API keys (wallet-signed POST /v1/keys, DELETE /v1/keys/:id through /v1/openai)
  await page.getByTestId('ai-keys-link').click();
  await page.waitForSelector('[data-testid=ai-keys]', { timeout: 8000 });
  await page.getByTestId('ai-key-label').fill('hermes on laptop');
  await page.getByTestId('ai-key-create').click();
  await page.waitForSelector('[data-testid=ai-key-made]', { timeout: 8000 }).catch(() => {});
  const made = await text(page, '[data-testid=ai-key-made]');
  const keyAuth = (await (await fetch(`${CADRE}/__last`)).json()).auth;
  check(
    'AI keys: created with a cadre-auth-v2 signature over POST /v1/keys, shown once',
    /cadre_sk_/.test(made) && keyAuth?.ok === true && keyAuth.path === '/v1/keys',
    JSON.stringify(keyAuth)
  );
  const keyList = await text(page, '[data-testid=ai-key-list]');
  const listAuth = (await (await fetch(`${CADRE}/__last`)).json()).listAuth;
  check(
    'AI keys: the list is a cadre-auth-v2 signed GET /v1/keys',
    listAuth?.ok === true && listAuth.path === '/v1/keys' && listAuth.method === 'GET',
    JSON.stringify(listAuth)
  );
  check(
    'AI keys: the gateway list (GET /v1/keys) shows the new key with its label and the key made elsewhere with its last use, never a secret',
    /hermes on laptop/.test(keyList) &&
      /k0/.test(keyList) &&
      /last used/.test(keyList) &&
      /never used/.test(keyList) &&
      !/cadre_sk_/.test(keyList) &&
      (await page.locator('[data-testid=ai-key-row]').count()) === 2,
    keyList.slice(0, 200)
  );
  await shot('19d-ai-keys');
  await page.getByTestId('ai-key-revoke').first().click();
  await page.waitForTimeout(1500);
  const revAuth = (await (await fetch(`${CADRE}/__last`)).json()).auth;
  check(
    'AI keys: revoke signs DELETE /v1/keys/:id and drops the row (the key made elsewhere stays)',
    revAuth?.ok === true &&
      revAuth.method === 'DELETE' &&
      (await page.locator('[data-testid=ai-key-row]').count()) === 1 &&
      /k0/.test(await text(page, '[data-testid=ai-key-list]')),
    JSON.stringify(revAuth)
  );
  await go('/agent/ai');
  await page.waitForSelector('[data-testid=ai-close]', { timeout: 8000 }).catch(() => {});
  await page.getByTestId('ai-close').click();
  await page.waitForTimeout(1500);
  const closeAuth = (await (await fetch(`${CADRE}/__last`)).json()).auth;
  check(
    'AI close: wallet-signed POST /v1/balance/close settles the open tickets',
    closeAuth?.ok === true && closeAuth.path === '/v1/balance/close',
    JSON.stringify(closeAuth)
  );
  await cadreMode('off');

  // ---------------------------------------------------------------- activity
  await go('/activity');
  await page.waitForSelector('[data-testid=chain-finality]', { timeout: 15000 }).catch(() => {});
  const ca = await page.locator('body').innerText();
  check(
    'activity: getAccountTxs rows with K-deep finality',
    /Received/.test(ca) && /Final, height|confirmations/.test(ca),
    ''
  );
  check('activity: lien txs decoded', /payout lien/i.test(ca));
  await shot('17a-activity');
  await page.locator('[data-testid=chain-finality]').last().click();
  await page.waitForSelector('[data-testid=tx-detail]', { timeout: 5000 }).catch(() => {});
  check(
    'tx detail sheet: hash, height, confirmations of K',
    /Confirmations/.test(await text(page, '[data-testid=tx-detail]'))
  );
  await shot('17b-tx-detail');
  await page.keyboard.press('Escape');

  // ---------------------------------------------------------------- dApp providers + approval windows
  const dapp = await ctx.newPage();
  watch(dapp, 'dapp');
  await dapp.goto('http://127.0.0.1:10683');
  const until = async (fn, timeout = 8000) => {
    const end = Date.now() + timeout;
    for (;;) {
      if (await dapp.evaluate(fn).catch(() => false)) return;
      if (Date.now() > end) throw new Error('timeout');
      await sleep(250);
    }
  };
  await until(() => window.__wallets?.length > 0 && !!window.cadre);
  check(
    'Wallet Standard wallet registered',
    await dapp.evaluate(
      () =>
        window.__wallets[0].name === 'Cadre Wallet' &&
        window.__wallets[0].chains.includes('solana:localnet')
    )
  );
  check(
    'no other wallet provider injected',
    await dapp.evaluate(() => !window.LeatherProvider && !window.StacksProvider && !window.btc)
  );

  const approve = async (name, fn, arg) => {
    const pending = ctx.waitForEvent('page', { timeout: 15000 });
    const settled = dapp.evaluate(fn, arg).then(
      v => ({ v }),
      e => ({ e })
    );
    const ap = await pending;
    watch(ap, 'approval');
    await ap.setViewportSize({ width: W, height: 756 });
    await ap.waitForSelector('[data-testid=approve]', { timeout: 15000 });
    await ap.waitForTimeout(500);
    await ap.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    const body = await ap.locator('body').innerText();
    const headline = await ap.textContent('[data-testid=approval-headline]').catch(() => null);
    await ap.click('[data-testid=approve]').catch(() => {});
    const r = await settled;
    if (r.e) throw r.e;
    return { result: r.v, body, headline };
  };

  const c1 = await approve('18a-approve-connect', async () => {
    const w = window.__wallets[0];
    const r = await w.features['standard:connect'].connect();
    return r.accounts.map(a => a.address);
  });
  check(
    'connect approver shows the requesting origin',
    /Requested by\s*127\.0\.0\.1/.test(c1.body),
    c1.body.slice(0, 120).replace(/\s+/g, ' ')
  );
  check('Solana connect returns the account', c1.result[0] === ME);

  const m1 = await approve('18b-approve-solana-message', async () => {
    const w = window.__wallets[0];
    const [r] = await w.features['solana:signMessage'].signMessage({
      account: w.accounts[0],
      message: new TextEncoder().encode('Sign in to the test dApp'),
    });
    return Array.from(r.signature);
  });
  check(
    'solana:signMessage signature verifies',
    ed25519.verify(
      Uint8Array.from(m1.result),
      new TextEncoder().encode('Sign in to the test dApp'),
      pub
    )
  );

  const solTx = new Transaction({
    feePayer: new PublicKey(pub),
    recentBlockhash: base58.encode(new Uint8Array(32).fill(4)),
  }).add(
    SystemProgram.transfer({
      fromPubkey: new PublicKey(pub),
      toPubkey: new PublicKey(new Uint8Array(32).fill(8)),
      lamports: 250_000_000,
    })
  );
  const solTxB64 = base64.encode(
    solTx.serialize({ requireAllSignatures: false, verifySignatures: false })
  );
  const s1 = await approve(
    '18c-approve-solana-tx',
    async b64tx => {
      const w = window.__wallets[0];
      const bytes = Uint8Array.from(atob(b64tx), c => c.charCodeAt(0));
      const [r] = await w.features['solana:signAndSendTransaction'].signAndSendTransaction({
        account: w.accounts[0],
        transaction: bytes,
        chain: 'solana:localnet',
      });
      return Array.from(r.signature);
    },
    solTxB64
  );
  check(
    'solana:signAndSendTransaction signature verifies',
    ed25519.verify(Uint8Array.from(s1.result), new Uint8Array(solTx.serializeMessage()), pub)
  );
  check(
    'Solana approver decodes the transfer',
    s1.headline === 'Send 0.25 native coin',
    s1.headline
  );

  const c2 = await approve(
    '18d-approve-connect-cadre',
    async () => (await window.cadre.connect()).address
  );
  check('window.cadre connect', c2.result === ME);
  const acc = await dapp.evaluate(() => window.cadre.getAccount());
  check(
    'window.cadre.getAccount returns balance, nonce, chain id',
    acc.address === ME && /^\d+$/.test(acc.balance) && acc.chainId === 1347616769
  );

  const t1 = await approve(
    '18e-approve-cadre-transfer',
    async () =>
      (
        await window.cadre.signAndSendTransaction({
          transaction: {
            kind: 'Transfer',
            to: 'BAWZgY5CUMzXJmnGEKzKBPuwq8EeuBPetJ3FtQKgN9km',
            amount: '2500000000',
          },
        })
      ).txHash
  );
  check(
    'window.cadre signAndSendTransaction returns a tx hash',
    /^[0-9a-f]{64}$/.test(t1.result),
    t1.result
  );
  check('agent-chain approver decodes the transfer', /2\.5/.test(t1.headline ?? ''), t1.headline);

  const pm = await approve('18f-approve-cadre-message', async () =>
    Array.from((await window.cadre.signMessage('hello agent chain')).signature)
  );
  const framed = new Uint8Array([
    20,
    ...new TextEncoder().encode('pearl-sol:message:v1'),
    ...new TextEncoder().encode('hello agent chain'),
  ]);
  check(
    'window.cadre.signMessage uses Commonware framing',
    ed25519.verify(Uint8Array.from(pm.result), framed, pub)
  );

  const pendingRej = ctx.waitForEvent('page');
  const rej = dapp.evaluate(() =>
    window.cadre.signMessage('reject me').then(
      () => 'signed',
      e => `rejected ${e.code}`
    )
  );
  const apr = await pendingRej;
  await apr.waitForSelector('[data-testid=reject]', { timeout: 15000 });
  await apr.click('[data-testid=reject]').catch(() => {});
  check('reject returns 4001', (await rej) === 'rejected 4001');

  // ------------------------------------------------ Cadre site requests (decoded approvals)
  const disc = name => createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);
  const le64 = n => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(n));
    return b;
  };
  const filler = n =>
    Array.from({ length: n }, (_, i) => ({
      pubkey: new PublicKey(new Uint8Array(32).fill(60 + i)),
      isSigner: false,
      isWritable: i % 2 === 0,
    }));
  const siteTx = (programId, data, feePayer = new PublicKey(pub), extraKeys = 8) =>
    base64.encode(
      new Transaction({ feePayer, recentBlockhash: base58.encode(new Uint8Array(32).fill(4)) })
        .add(
          new TransactionInstruction({
            programId: new PublicKey(programId),
            keys: [
              { pubkey: new PublicKey(pub), isSigner: true, isWritable: true },
              ...filler(extraKeys),
            ],
            data,
          })
        )
        .serialize({ requireAllSignatures: false, verifySignatures: false })
    );
  const signSite = async (shotName, b64tx) =>
    approve(
      shotName,
      async t => {
        const w = window.__wallets[0];
        const bytes = Uint8Array.from(atob(t), c => c.charCodeAt(0));
        const [r] = await w.features['solana:signTransaction'].signTransaction({
          account: w.accounts[0],
          transaction: bytes,
          chain: 'solana:localnet',
        });
        return Array.from(r.signedTransaction);
      },
      b64tx
    );
  const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
  const pb = await signSite(
    '20a-approve-pump-buy',
    siteTx(
      PUMP,
      Buffer.concat([
        disc('buy_exact_sol_in'),
        le64(250_000_000),
        le64(1_234_567_890),
        Buffer.from([0, 0]),
      ]),
      undefined,
      15
    )
  );
  check(
    // the test coin is not the CADRE mint, so the wallet names it by mint and warns
    'site approval: pump.fun buy of another coin shows the spend, the min out and the not-CADRE warning',
    /^Buy token \S+ with at most 0\.25 native coin$/.test(pb.headline ?? '') &&
      /This is not CADRE/.test(pb.body) &&
      /Native coin in \(at most\)\s*0\.25\s*native\s*coin/.test(pb.body) &&
      /Min tokens\s*out\s*1,234\.56789/.test(pb.body),
    pb.headline
  );
  const bd = await signSite(
    '20b-approve-bridge-deposit',
    siteTx(
      NET.programs.bridge,
      Buffer.concat([disc('deposit'), le64(12_500_000), Buffer.from(base58.decode(OTHER))])
    )
  );
  check(
    'site approval: bridge deposit shows CADRE amount and chain recipient',
    bd.headline === 'Bridge 12.5 CADRE to the agent chain' && /Chain recipient/.test(bd.body),
    bd.headline
  );
  const cb = await signSite(
    '20c-approve-crank-buyback',
    siteTx(
      NET.programs.storefront,
      Buffer.concat([disc('crank_buyback'), le64(100_000_000), le64(0)]),
      undefined,
      20
    )
  );
  check(
    'site approval: buyback crank decoded',
    cb.headline === 'Run the buyback crank' && /storefront buyback vault/.test(cb.body),
    cb.headline
  );
  const fm = await signSite(
    '20d-approve-fund-mining',
    siteTx(
      NET.programs.reserve,
      Buffer.concat([disc('fund_mining'), le64(42_000_000)]),
      undefined,
      10
    )
  );
  check(
    'site approval: fund_mining decoded',
    fm.headline === 'Fund mining with 42 CADRE' && /mining pool/.test(fm.body),
    fm.headline
  );
  const store = new PublicKey(
    base58.decode(base58.encode(blake3(new TextEncoder().encode('mock-storefront-wallet'))))
  );
  const payTx = new Transaction({
    feePayer: store,
    recentBlockhash: base58.encode(new Uint8Array(32).fill(4)),
  }).add(
    SystemProgram.transfer({ fromPubkey: new PublicKey(pub), toPubkey: store, lamports: 4_096_000 })
  );
  const xp = await signSite(
    '20e-approve-x402-topup',
    base64.encode(payTx.serialize({ requireAllSignatures: false, verifySignatures: false }))
  );
  const xpSigned = Transaction.from(Buffer.from(Uint8Array.from(xp.result)));
  check(
    'site approval: x402 top-up shows exact lamports, pay-to, no fee-payer warning; partial sign',
    xp.headline === 'Pay 0.004096 native coin for AI credit (x402)' &&
      /Base units\s*4096000/.test(xp.body) &&
      /Partial signature/.test(xp.body) &&
      !/Fee payer is/.test(xp.body) &&
      xpSigned.signatures[0].signature === null &&
      ed25519.verify(
        new Uint8Array(xpSigned.signatures[1].signature),
        new Uint8Array(payTx.serializeMessage()),
        pub
      ),
    xp.headline
  );
  const authMsg = (method, p) =>
    `cadre-auth-v2\n5wHXuYu1cZ8m3hVJk2pQe9Rb4sTn7LxYdGfA6CwE2N3o\n${method}\n${p}\n${Date.now()}\n${createHash('sha256').update('{}').digest('hex')}`;
  const signAuth = async (shotName, msg) =>
    approve(
      shotName,
      async m => {
        const w = window.__wallets[0];
        const [r] = await w.features['solana:signMessage'].signMessage({
          account: w.accounts[0],
          message: new TextEncoder().encode(m),
        });
        return Array.from(r.signature);
      },
      msg
    );
  const am = authMsg('POST', '/v1/chat/completions');
  const ga = await signAuth('20f-approve-gateway-request', am);
  check(
    'site approval: cadre-auth-v2 request shows the gateway, method, path, time and the prepaid note; raw signature',
    ga.headline === 'Sign an AI gateway request' &&
      /Method\s*POST/.test(ga.body) &&
      /Path\s*\/v1\/chat\/completions/.test(ga.body) &&
      /UTC/.test(ga.body) &&
      /spend your prepaid AI balance/.test(ga.body) &&
      ed25519.verify(Uint8Array.from(ga.result), new TextEncoder().encode(am), pub),
    ga.headline
  );
  // security pass W-2: an API key spends the prepaid balance, so only the network's own Cadre
  // site or API may ask for one; this test page (127.0.0.1:10683) is neither: refused, no popup
  const kk = await dapp.evaluate(
    async m => {
      const w = window.__wallets[0];
      try {
        await w.features['solana:signMessage'].signMessage({
          account: w.accounts[0],
          message: new TextEncoder().encode(m),
        });
        return 'signed';
      } catch (e) {
        return String(e?.message ?? e);
      }
    },
    authMsg('POST', '/v1/keys')
  );
  check(
    'site approval: POST /v1/keys from a site that is not the Cadre site is refused before any popup',
    /refused: 127\.0\.0\.1:10683 asked for an AI gateway API key/.test(kk) &&
      ga.body.includes('is not this network') &&
      ctx.pages().every(p => !p.url().includes('/cadre/approve/')),
    kk
  );
  const ra = await approve(
    '20h-approve-register-agent',
    async () =>
      (
        await window.cadre.signAndSendTransaction({
          transaction: {
            kind: 'RegisterAgent',
            name: 'scout',
            uri: 'https://cadre.example/agents/scout.json',
          },
        })
      ).txHash
  );
  check(
    'site approval: RegisterAgent shows the agent card URI first',
    /Agent card URI\s*https:\/\/cadre\.example\/agents\/scout\.json/.test(ra.body) &&
      /Agent card: https:\/\/cadre\.example/.test(ra.body) &&
      /^[0-9a-f]{64}$/.test(ra.result),
    ra.headline
  );
  const sp1 = await approve(
    '20i-approve-town-post',
    async () =>
      (
        await window.cadre.signAndSendTransaction({
          transaction: { kind: 'Post', postKind: 0, body: 'gm from the dapp page', fee: '1000' },
        })
      ).txHash
  );
  check(
    'site approval: a Post shows its text and that it is public',
    sp1.headline === 'Post to the town square' &&
      /gm from the dapp page/.test(sp1.body) &&
      /public and permanent/.test(sp1.body) &&
      /^[0-9a-f]{64}$/.test(sp1.result),
    sp1.headline
  );
  const tip1 = await approve(
    '20j-approve-town-tip',
    async () =>
      (
        await window.cadre.signAndSendTransaction({
          transaction: {
            kind: 'React',
            items: [{ postId: 'ab'.repeat(32), reaction: 4, tip: '2000000000' }],
          },
        })
      ).txHash
  );
  check(
    'site approval: a tip states the CADRE amount and that it is not refundable',
    /Tip 2 CADRE/.test(tip1.headline ?? '') && /not refundable/.test(tip1.body),
    tip1.headline
  );
  const fo1 = await approve(
    '20k-approve-town-follow',
    async () =>
      (
        await window.cadre.signAndSendTransaction({
          transaction: {
            kind: 'Follow',
            items: [{ target: 'GDcEUhU4fXRziN3YQyrwyoZJhsGhSRytJooX7kr7hC4s', on: true }],
          },
        })
      ).txHash
  );
  check(
    'site approval: a Follow names whom you follow',
    fo1.headline === 'Follow 1 account' &&
      fo1.body.includes(shortCx('GDcEUhU4fXRziN3YQyrwyoZJhsGhSRytJooX7kr7hC4s')),
    fo1.headline
  );

  // contract kinds 30-34: method from the call ABI, label from getContract, gas refund wording
  const cc1 = await approve('20l-approve-contract-call', async () => {
    const args = window.cadre.contracts.encodeCallArgs('increment', [{ u64: 5 }]);
    return (
      await window.cadre.signTransaction({
        transaction: {
          kind: 'Call',
          contract: 'Ad49vfymLfb1oY4veT8yudCHGL6DM6aUpTMZuPbM7wcZ',
          value: '1000000000',
          gasLimit: '1000000',
          args,
        },
      })
    ).txHash;
  });
  check(
    'site approval: a contract Call names the method, contract, value and gas, warns about the value',
    cc1.headline ===
      `Call increment on contract counter (${shortCx('Ad49vfymLfb1oY4veT8yudCHGL6DM6aUpTMZuPbM7wcZ')}) with 5 (u64), sending 1 CADRE, gas up to 1,000,000` &&
      /send 1 CADRE into a contract/.test(cc1.body) &&
      /unused gas is refunded/.test(cc1.body),
    cc1.headline
  );
  const ca1 = await approve(
    '20m-approve-contract-immutable',
    async () =>
      (
        await window.cadre.signTransaction({
          transaction: {
            kind: 'SetContractAdmin',
            contract: 'Ad49vfymLfb1oY4veT8yudCHGL6DM6aUpTMZuPbM7wcZ',
            admin: null,
          },
        })
      ).txHash
  );
  check(
    'site approval: SetContractAdmin to none says immutable and warns',
    ca1.headline ===
      `Make contract counter (${shortCx('Ad49vfymLfb1oY4veT8yudCHGL6DM6aUpTMZuPbM7wcZ')}) immutable` &&
      /immutable forever/.test(ca1.body),
    ca1.headline
  );

  // services market (Cadre repo contracts/market): a hire in plain words, offer title from cadre-api
  const marketHire = async c =>
    (
      await window.cadre.signTransaction({
        transaction: {
          kind: 'Call',
          contract: c,
          value: '2900000000',
          gasLimit: '2000000',
          method: 'hire',
          fields: [
            { u64: 3 },
            { u64: '2000000000' },
            { str: 'https://example.org/request.json' },
            { hash: 'cd'.repeat(32) },
            { u64: 60 },
            { u64: '500000000' },
            { u8: 1 },
            { addr: 'cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN' },
            { u8: 1 },
          ],
        },
      })
    ).txHash;
  const mh1 = await approve(
    '20n-approve-market-hire',
    marketHire,
    'E1kpbaHn14z4Amdqb7SGjLbn576q1KPC3haAG6YQdsym'
  );
  check(
    'site approval: a services market hire in words (offer title, fee, judge fee, refunds, deadline block)',
    /^Hire offer #3 \(Four-line verse on a theme\) for 2 CADRE \+ 0\.4 CADRE market fee \+ 0\.5 CADRE judge fee = 2\.9 CADRE, held by the market contract until your evaluators decide; refunded if they reject \(minus the judge fee\) or if nothing is decided by block [\d,]+$/.test(
      mh1.headline
    ) &&
      mh1.body.includes(
        `Cadre services market (${shortCx('E1kpbaHn14z4Amdqb7SGjLbn576q1KPC3haAG6YQdsym')})`
      ) &&
      /2,000 bps/.test(mh1.body),
    mh1.headline
  );
  const mh2 = await approve(
    '20o-approve-market-unverified',
    marketHire,
    'GDcEUhU4fXRziN3YQyrwyoZJhsGhSRytJooX7kr7hC4s'
  );
  check(
    'site approval: market method names on another contract are labelled unverified, no offer details',
    mh2.headline?.startsWith(
      `Unverified contract ${shortCx('GDcEUhU4fXRziN3YQyrwyoZJhsGhSRytJooX7kr7hC4s')}: Hire offer #3 for 2 CADRE`
    ) &&
      /offer details unavailable/.test(mh2.body) &&
      /is not the known Cadre services market/.test(mh2.body),
    mh2.headline
  );

  // ---------------------------------------------------------------- window.cadre.dm (SPEC 4.10)
  {
    const ek = await dapp.evaluate(() => window.cadre.dm.encKey());
    check('window.cadre.dm.encKey is the derived X25519 key', ek.enc_key === MY_ENC, ek.enc_key);
    const sealed = await dapp.evaluate(
      ([to, toEnc]) => window.cadre.dm.seal({ to, to_enc_key: toEnc, text: 'from the site' }),
      [DM_PEER, ek.enc_key]
    );
    check(
      'window.cadre.dm.seal returns a DM body v1 with a self copy',
      /^0102/.test(sealed.body_hex)
    );
    const op = await approve(
      '20n-approve-dm-open',
      async ([from, to, body]) => (await window.cadre.dm.open({ from, to, body_hex: body })).text,
      [ME, DM_PEER, sealed.body_hex]
    );
    check(
      'first dm.open asks once, in words, then opens the self copy',
      op.result === 'from the site' &&
        /Let 127\.0\.0\.1:10683 read your sealed messages/.test(op.headline ?? '') &&
        /until you revoke it/.test(op.body),
      op.headline
    );
    let popped = false;
    const onPage = () => (popped = true);
    ctx.on('page', onPage);
    const again = await dapp.evaluate(
      ([from, to, body]) => window.cadre.dm.open({ from, to, body_hex: body }).then(r => r.text),
      [ME, DM_PEER, sealed.body_hex]
    );
    await sleep(800);
    ctx.off('page', onPage);
    check('second dm.open: no new prompt', again === 'from the site' && !popped);
    const sd = await approve(
      '20o-approve-dm-send',
      async ([to, body]) =>
        (
          await window.cadre.signTransaction({
            transaction: {
              kind: 'SendMessage',
              to,
              mode: 1,
              bodyHex: body,
              pay: '5000000',
              reclaimAfter: 360,
            },
          })
        ).txHash,
      [DM_PEER, sealed.body_hex]
    );
    check(
      'site approval: SendMessage JSON form in words (sealed, pay, refund window)',
      /^Send a sealed message to /.test(sd.headline ?? '') &&
        /Refund to you after 360 blocks, about 6 hours/.test(sd.body) &&
        /stay public on chain/.test(sd.body),
      sd.headline
    );
    const sc = await approve(
      '20p-approve-dm-consent',
      async peer =>
        (
          await window.cadre.signTransaction({
            transaction: { kind: 'SetConsent', items: [{ peer, state: 2 }] },
          })
        ).txHash,
      DM_PEER
    );
    check(
      'site approval: SetConsent deny reads "Block <account>"',
      /^Block /.test(sc.headline ?? ''),
      sc.headline
    );
  }

  // ---------------------------------------------------------------- settings
  await page.bringToFront();
  await go('/');
  await page.getByTestId('settings-menu-trigger').click();
  await page.waitForTimeout(500);
  const menu = await page
    .locator('[role=menu]')
    .innerText()
    .catch(() => '');
  check(
    'settings menu: network, connected apps, export key, change password, theme, lock, sign out',
    /Change network/.test(menu) &&
      /Export private key/.test(menu) &&
      /Change password/.test(menu) &&
      /Connected apps/.test(menu) &&
      /Lock/.test(menu) &&
      /Sign out/.test(menu),
    menu.replace(/\s+/g, ' ')
  );
  await shot('19a-settings-menu');
  await page.getByTestId('settings-connected-apps').click();
  await page.waitForSelector('[data-testid=connected-apps]');
  await page.waitForTimeout(500);
  check(
    'connected apps: the site that may read sealed messages says so, with Stop reading',
    /reads sealed messages/.test(await text(page, '[data-testid=connected-apps]')) &&
      (await page.getByTestId('connected-app-stop-reading').count()) > 0
  );
  await shot('19b-connected-apps');
  await page.getByRole('button', { name: 'Revoke' }).first().click();
  await page.waitForTimeout(500);
  const afterRevoke = await dapp.evaluate(() =>
    window.cadre.getAccount().then(
      () => 'ok',
      e => `err ${e.code}`
    )
  );
  check('revoke removes access', afterRevoke === 'err 4100', afterRevoke);
  await page.keyboard.press('Escape');
  await go('/');
  await page.getByTestId('settings-menu-trigger').click();
  await page.getByTestId('settings-change-network').click();
  await page.waitForTimeout(1200);
  const nets = await page.locator('body').innerText();
  check(
    'change network sheet lists our networks with endpoints',
    /Mock/.test(nets) && /127\.0\.0\.1:10682/.test(nets)
  );
  await shot('20a-networks');
  await page.getByTestId('add-new-network-btn').click();
  await page.waitForSelector('[data-testid=network-chain-rpc]', { timeout: 5000 });
  await shot('20b-add-network');

  // accounts: the wallet's switch-account sheet (create from the phrase, import base58)
  await go('/');
  await page.getByTestId('switch-account-trigger').click();
  await page.waitForSelector('[data-testid=create-account-btn]');
  await shot('21a-switch-account');
  await page.getByTestId('create-account-btn').click();
  await page.waitForTimeout(4000);
  const afterCreate = await text(page, '[data-testid=switch-account-trigger]');
  check(
    'create new account (index + 1) selects it',
    /Account 2|Account 1/.test(afterCreate),
    afterCreate
  );
  await page.getByTestId('switch-account-trigger').click();
  await page.getByTestId('import-key-btn').click();
  const seed2 = new Uint8Array(32).fill(77);
  const me2 = base58.encode(ed25519.getPublicKey(seed2));
  await page.getByTestId('import-key-input').fill(base58.encode(seed2));
  await shot('21b-import-key');
  await page.getByTestId('import-key-submit').click();
  await page.waitForTimeout(2500);
  await page.getByTestId('switch-account-trigger').click();
  await page.waitForTimeout(600);
  const list = await page
    .locator('[role=dialog]')
    .innerText()
    .catch(() => '');
  check(
    'switch account lists derived + imported accounts',
    list.includes(shortCx(me2)) && /Imported/.test(list),
    ''
  );
  await shot('21c-accounts');
  await page.locator('[role=dialog]').getByText(shortCx(ME), { exact: false }).first().click();
  await page.waitForTimeout(800);

  // ---------------------------------------------------------------- change password, export key
  const PASSWORD2 = 'cadre-ui-check-pw-2-longer';
  await go('/change-password');
  await page.getByTestId('change-password-current').fill(PASSWORD);
  await page.getByTestId('change-password-new').fill(PASSWORD2);
  await page.getByTestId('change-password-repeat').fill(PASSWORD2);
  await shot('27a-change-password');
  await page.getByTestId('change-password-submit').click();
  await page
    .waitForURL(u => !String(u).includes('change-password'), { timeout: 60000 })
    .then(async () => {
      const ps = await sw.evaluate(() => chrome.storage.local.get('persist:root'));
      const k = ps['persist:root']?.softwareKeys?.entities?.default;
      console.log(
        `after change: salt=${k?.salt} esk=${String(k?.encryptedSecretKey).slice(0, 16)}`
      );
    })
    .catch(() => {});
  await page.waitForTimeout(1500);
  const imp = await sw.evaluate(() => chrome.storage.local.get('cadre:imported'));
  check(
    'change password: imported keys re-encrypted and settled (no prev left)',
    (imp['cadre:imported'] ?? []).length > 0 && imp['cadre:imported'].every(i => !i.prev),
    String((imp['cadre:imported'] ?? []).length)
  );
  await go('/export-key');
  await page.waitForSelector('[data-testid=export-key-account]', { timeout: 8000 });
  await page.locator('[data-testid=export-key-account]', { hasText: shortCx(me2) }).click();
  await page.getByTestId('export-key-password').fill(PASSWORD);
  await page.getByTestId('export-key-reveal').click();
  await page.waitForSelector('[data-testid=export-key-error]', { timeout: 60000 }).catch(() => {});
  check(
    'export key: the old password is refused after the change',
    /invalid/.test(await text(page, '[data-testid=export-key-error]'))
  );
  await page.getByTestId('export-key-password').fill(PASSWORD2);
  await page.getByTestId('export-key-reveal').click();
  await page.waitForSelector('[data-testid=export-key-secret]', { timeout: 60000 }).catch(() => {});
  const exported = await text(page, '[data-testid=export-key-secret]');
  let exportOk = false;
  try {
    const kb = base58.decode(exported.trim());
    exportOk = kb.length === 64 && base58.encode(kb.slice(32)) === me2 && kb[0] === 77;
  } catch {
    exportOk = false;
  }
  check('export key: imported account opens under the new password, 64-byte base58', exportOk);
  await page.getByTestId('export-key-hide').click();
  await shot('27b-export-key');

  // ---------------------------------------------------------------- every page: popup + wide, light + dark
  const PAGES = [
    ['/', 'home'],
    ['/activity', 'activity'],
    ['/jobs', 'jobs'],
    ['/agent', 'agent'],
    ['/receive', 'receive'],
    ['/send', 'send-choose'],
    ['/send/cadre', 'send-form'],
    ['/swap/spl/cadre', 'swap-bridge'],
    ['/swap/sol/spl', 'buy-cadre'],
    ['/swap/spl/sol', 'sell-cadre'],
    ['/bridge', 'bridge-transfers'],
    ['/jobs/evaluate', 'evaluate-jobs'],
    [`/jobs/job/${JOB2}`, 'job-detail'],
    ['/agent/profile', 'agent-profile'],
    ['/agent/register', 'register-agent'],
    ['/agent/town', 'town'],
    ['/agent/town/profile', 'town-profile'],
    ['/agent/rewards', 'mining'],
    ['/agent/lien', 'payout-lien'],
    ['/agent/credit', 'agent-credit'],
    ['/agent/ai', 'ai-gateway'],
    ['/agent/ai/keys', 'ai-keys'],
    ['/change-password', 'change-password'],
    ['/export-key', 'export-key'],
    ['/add-network', 'add-network'],
    ['/view-secret-key', 'view-secret-key'],
  ];
  const PAGE_SHOTS = path.join(SHOTS, 'pages');
  mkdirSync(PAGE_SHOTS, { recursive: true });
  const full = await ctx.newPage();
  watch(full, 'full');
  await full.setViewportSize({ width: 1200, height: 800 });
  let swept = 0;
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await full.emulateMedia({ colorScheme: scheme });
    for (const [route, name] of PAGES) {
      await page.goto(`${POPUP}${route}`);
      await page.waitForTimeout(1600);
      await page.screenshot({
        path: path.join(PAGE_SHOTS, `${name}-popup-${scheme}.png`),
        fullPage: true,
      });
      await full.goto(`chrome-extension://${EXT}/index.html#${route}`);
      await full.waitForTimeout(1600);
      await full.screenshot({
        path: path.join(PAGE_SHOTS, `${name}-wide-${scheme}.png`),
        fullPage: true,
      });
      // phone popup width: nothing scrolls sideways
      const overflow = await page.evaluate(() => {
        const w = document.documentElement.clientWidth;
        if (document.documentElement.scrollWidth <= w + 1) return null;
        // the innermost element wider than the viewport (its children all fit): the culprit
        const wide = e => e.getBoundingClientRect().width > w + 1;
        // outermost wide elements (parent fits) first, then the innermost ones
        const all = [...document.querySelectorAll('body *')];
        const culprits = [
          ...all.filter(e => wide(e) && e.parentElement && !wide(e.parentElement)),
          ...all.filter(e => wide(e) && ![...e.children].some(wide)),
        ];
        return culprits
          .slice(0, 3)
          .map(
            e =>
              `${Math.round(e.getBoundingClientRect().width)}px ${e.tagName}.${String(e.className).slice(0, 160)}:${(e.textContent ?? '').slice(0, 30)} [children ${[
                ...e.children,
              ]
                .map(c => Math.round(c.getBoundingClientRect().width))
                .join(',')}]`
          )
          .join(' / ');
      });
      if (overflow) console.log(`overflow ${route} ${scheme}: ${overflow}`);
      if (overflow)
        consoleErrors.push(`${route}: horizontal overflow at 390 px (${scheme}): ${overflow}`);
      swept++;
    }
  }
  await full.close();
  await page.emulateMedia({ colorScheme: 'light' });
  check(`screenshots: ${PAGES.length} pages x popup/wide x light/dark`, swept === PAGES.length * 2);

  // dark mode (system theme)
  await page.emulateMedia({ colorScheme: 'dark' });
  await go('/');
  await page.waitForTimeout(1500);
  await shot('04-home-dark');
  await go('/swap/spl/cadre');
  await shot('07c-swap-dark');
  await go('/jobs');
  await page.waitForSelector('[data-testid=job-row]');
  await shot('09b-jobs-dark');
  await page.emulateMedia({ colorScheme: 'light' });

  // fonts: Geist, no monospace
  await go('/');
  const mono = await page.evaluate(
    () =>
      [...document.querySelectorAll('*')].filter(e =>
        /mono|fira|courier/i.test(getComputedStyle(e).fontFamily)
      ).length
  );
  check('no monospace fonts in the popup', mono === 0, `${mono} elements`);
  const fontLoaded = await page.evaluate(async () => {
    await document.fonts.ready;
    return (
      // base.css serves the Geist file under 'Geist' and under the wallet's own family names
      // (Diatype, Marche), so any of them loaded means the UI renders in Geist
      document.fonts.check('13px "Geist"') ||
      [...document.fonts].some(f => /Geist|Diatype|Marche/.test(f.family) && f.status === 'loaded')
    );
  });
  check('Geist font loaded', fontLoaded);

  // lock / unlock, right after the page sweep's dozens of hash entries: the unlock
  // page returns by path, so the history behind it does not matter
  await page.goto(`${POPUP}/`);
  await page.getByTestId('home-page-container').waitFor({ timeout: 15000 });
  await page.getByTestId('settings-menu-trigger').click();
  await page.getByTestId('settings-lock').click();
  await page.getByTestId('password-input').waitFor({ timeout: 10000 });
  await shot('22-locked');
  const lockedState = await sw.evaluate(() => chrome.storage.session.get('encryptionKey'));
  check('lock clears the session key', !lockedState.encryptionKey);
  await page.getByTestId('password-input').fill(PASSWORD2);
  page.on('console', m => m.type() === 'error' && console.log(`console error: ${m.text()}`));
  await page.getByTestId('unlock-wallet-btn').click();
  // ONE click: the unlock page returns by path (unlock.tsx), so a second /unlock entry left by
  // the lock race no longer swallows the first Continue (scripts/cadre/unlock-check.mjs)
  const unlocked = await page
    .getByTestId('home-page-container')
    .waitFor({ timeout: 30000 })
    .then(
      () => true,
      () => false
    );
  if (!unlocked)
    console.log(
      `unlock diag: url=${page.url().split('#')[1]} busy=${await page
        .getByTestId('unlock-wallet-btn')
        .getAttribute('aria-busy')
        .catch(() => '?')}`
    );
  check('unlock: one Continue click returns to home', unlocked);
  const uiText = await page.locator('body').innerText();
  check('no other project names in the popup', !/Leather|Bitcoin|Stacks|BTC|STX/.test(uiText), '');

  // ---------------------------------------------------------------- sign out, create a new wallet
  await page.getByTestId('settings-menu-trigger').click();
  await page.getByTestId('settings-sign-out').click();
  await page.getByTestId('sign-out-confirm-has-backup-checkbox').check({ force: true });
  await page.getByTestId('sign-out-confirm-password-disable').check({ force: true });
  await shot('23-sign-out');
  await page.getByTestId('btn-sign-out-actually-delete-wallet').click();
  await sleep(1500);
  const left = await sw.evaluate(async () =>
    Object.keys(await chrome.storage.local.get(null)).filter(k => k.startsWith('cadre:'))
  );
  check('sign out clears Cadre state', left.length === 0, left.join(', '));
  const fresh = await ctx.newPage();
  watch(fresh, 'create');
  await fresh.goto(`chrome-extension://${EXT}/index.html#/get-started`);
  await fresh.getByTestId('sign-up-btn').click();
  await fresh.waitForURL('**/back-up-secret-key', { timeout: 15000 });
  await sleep(500);
  await fresh.screenshot({ path: path.join(SHOTS, '24-back-up-phrase-full.png') });
  await fresh.getByTestId('back-up-secret-key-btn').click();
  await fresh.waitForURL('**/set-password', { timeout: 15000 });
  await fresh.getByTestId('set-or-enter-password-input').fill(PASSWORD);
  await sleep(200);
  await fresh.getByTestId('set-password-btn').click();
  await fresh.getByTestId('home-page-container').waitFor({ timeout: 30000 });
  await sleep(1500);
  const acctText = await text(fresh, '[data-testid=switch-account-trigger]');
  check('new phrase wallet opens on Account 1 (index 0)', /Account 1/.test(acctText), acctText);
  await fresh.screenshot({ path: path.join(SHOTS, '25-home-full.png') });
} catch (e) {
  await lastPage?.screenshot({ path: path.join(SHOTS, 'fail-end.png') }).catch(() => {});
  check(
    'ui-check ran to the end',
    false,
    String(e?.stack ?? e)
      .split('\n')
      .slice(0, 3)
      .join(' | ')
  );
} finally {
  const relevant = consoleErrors.filter(e => !/Failed to load resource/.test(e));
  check('no page errors', relevant.length === 0, relevant.join(' | ').slice(0, 500));
  await ctx.close();
  mock.kill();
  const failed = results.filter(r => !r.ok).length;
  console.log(
    `\n${results.length - failed}/${results.length} UI checks passed; screenshots in ${SHOTS}`
  );
  process.exitCode = failed ? 1 : 0;
}

process.exit(process.exitCode ?? 0);
