// Headless UI check of the built extension (pnpm build first): onboarding from a test phrase,
// home, receive, send, the Hyperliquid tab and its Connect to tome flow, the EIP-6963 provider
// (connect + Hyperliquid typed data approve), the Solana Wallet Standard wallet (connect + revoke),
// and unlock. Headless Chromium with a throwaway profile; mocks on ports 12220-12223 only.
//
//   node scripts/ui-check.mjs            screenshots to screenshots/ (gitignored)
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { NETWORK, PORTS, startMocks, state } from './mocks.mjs';
import { approvalQueue, launchWallet, seedWallet } from './seed-wallet.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const profileDir = path.join(root, '.ui-profile');
const shots = path.join(root, 'screenshots');
mkdirSync(shots, { recursive: true });
rmSync(profileDir, { recursive: true, force: true });

// the standard public test phrase; its accounts never hold funds
const PHRASE = 'test test test test test test test test test test test junk';
const EVM0 = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const PASSWORD = 'tome-ui-check-pw-1';

let pass = 0;
let fail = 0;
const errors = [];
async function check(name, f) {
  try {
    await f();
    pass++;
    console.log(`PASS ${name}`);
  } catch (e) {
    fail++;
    console.log(`FAIL ${name}: ${(e && e.message) || e}`);
  }
}
const expect = (c, m) => {
  if (!c) throw new Error(m);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

const mocks = await startMocks();
const { ctx, sw, extensionId } = await launchWallet({
  dist,
  profileDir,
  viewport: { width: 390, height: 640 },
});
const ext = p => `chrome-extension://${extensionId}/${p}`;
const approvals = approvalQueue(ctx);
const watch = (page, name) => {
  page.on('console', m => {
    if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text()))
      errors.push(`${name}: ${m.text()}`);
  });
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
};

try {
  await check('manifest: side panel, permissions, no popup', async () => {
    const m = await sw.evaluate(() => chrome.runtime.getManifest());
    expect(m.name.startsWith('tome'), `name ${m.name}`);
    expect(m.side_panel?.default_path === 'sidepanel.html', 'side_panel');
    for (const p of ['sidePanel', 'tabs', 'scripting', 'activeTab'])
      expect(m.permissions.includes(p), `permission ${p}`);
    expect(!m.action.default_popup, 'action has no popup');
    expect(!m.icons, 'no icons until the owner supplies one');
  });

  await check('onboarding: restore the test phrase and set a password', async () => {
    await seedWallet(ctx, {
      extensionId,
      sw,
      phrase: PHRASE,
      password: PASSWORD,
      network: NETWORK,
      watch,
      onWelcome: p => p.screenshot({ path: path.join(shots, 'welcome.png') }),
    });
    // the mock tome API accepts the local dev user header, like TOME_DEV_AUTH=1
    await sw.evaluate(() => chrome.storage.local.set({ 'tome:dev-user': 'uicheck' }));
  });

  const home = await ctx.newPage();
  watch(home, 'home');
  await home.goto(ext('index.html#/'));

  await check(
    'home: account with Solana and EVM addresses, SOL balance in USD or SOL',
    async () => {
      await home.getByTestId('home-page-container').waitFor({ timeout: 15000 });
      const st = await home.evaluate(() =>
        chrome.runtime.sendMessage({ channel: 'tome:ui', type: 'state' })
      );
      expect(st.ok, st.error);
      expect(st.result.selected.evmAddress === EVM0, `evm ${st.result.selected.evmAddress}`);
      expect(st.result.network.id === 'mock', 'mock network selected');
      await home.getByTestId('asset-sol').waitFor({ timeout: 15000 });
      await home.waitForFunction(
        () => /2\.5000/.test(document.querySelector('[data-testid=asset-sol]')?.textContent ?? ''),
        null,
        { timeout: 15000 }
      );
      const text = await home.locator('body').innerText();
      expect(!/cadre|native coin/i.test(text), 'no Cadre wording');
      await home.screenshot({ path: path.join(shots, 'home.png') });
    }
  );

  await check('receive: Solana address', async () => {
    await home.goto(ext('index.html#/receive/sol'));
    await home.getByText('Your Solana address').waitFor({ timeout: 10000 });
    await home.screenshot({ path: path.join(shots, 'receive.png') });
  });

  await check('send: refuses a 0x address, sends SOL to a Solana address', async () => {
    await home.goto(ext('index.html#/send/sol'));
    await home.getByTestId('amount-field-input').fill('0.1');
    await home.getByTestId('recipient-field-input').fill(EVM0);
    await home.getByTestId('preview-send-tx-btn').click();
    await home.getByText(/EVM \(0x\) address/).waitFor({ timeout: 5000 });
    await home.getByTestId('recipient-field-input').fill('11111111111111111111111111111112');
    await home.screenshot({ path: path.join(shots, 'send.png') });
    await home.getByTestId('preview-send-tx-btn').click();
    await home.getByTestId('confirm-send-tx-btn').waitFor({ timeout: 10000 });
    await home.getByTestId('confirm-send-tx-btn').click();
    await home.getByTestId('sent-status').waitFor({ timeout: 15000 });
    expect(state.sent.length === 1, `sent ${state.sent.length}`);
  });

  await check('Hyperliquid tab: value, withdrawable, positions', async () => {
    await home.goto(ext('index.html#/hyperliquid'));
    await home.getByTestId('hl-tab').waitFor({ timeout: 15000 });
    const v = await home.getByTestId('hl-value').innerText();
    expect(v.includes('1,234.56'), `value ${v}`);
    expect((await home.getByTestId('hl-withdrawable').innerText()).includes('734.56'), 'free');
    const pos = await home.getByTestId('hl-position').innerText();
    expect(/ETH short/.test(pos) && /-\$12\.50/.test(pos), `position ${pos}`);
    const asked = state.hlInfo.find(b => b?.type === 'clearinghouseState');
    expect(asked?.user === EVM0.toLowerCase(), `info user ${asked?.user}`);
    await home.getByTestId('hl-tome-not-connected').waitFor();
    await home.screenshot({ path: path.join(shots, 'hyperliquid.png') });
  });

  await check(
    'internal approval: signTypedData from an extension page opens and signs',
    async () => {
      const data = {
        domain: { name: 'Test', version: '1', chainId: 421614 },
        types: {
          EIP712Domain: [
            { name: 'name', type: 'string' },
            { name: 'version', type: 'string' },
            { name: 'chainId', type: 'uint256' },
          ],
          Note: [{ name: 'text', type: 'string' }],
        },
        primaryType: 'Note',
        message: { text: 'hello from the wallet page' },
      };
      const res = home.evaluate(
        d => chrome.runtime.sendMessage({ channel: 'tome:ui', type: 'signTypedData', data: d }),
        data
      );
      const r = await approvals.next();
      expect(/comes from tome itself/.test(r.body), 'internal label');
      expect(/hello from the wallet page/.test(r.body), 'message shown');
      const out = await res;
      expect(out.ok && /^0x[0-9a-f]{130}$/i.test(out.result), JSON.stringify(out));
    }
  );

  await check('Hyperliquid tab: a refused relay shows Hyperliquid own text', async () => {
    state.hlRelayError = 'User or API Wallet 0xf39f... does not exist.';
    await home.getByTestId('hl-connect').click();
    await approvals.next();
    await approvals.next();
    await home.getByTestId('hl-connect-error').waitFor({ timeout: 15000 });
    const t = await home.getByTestId('hl-connect-error').innerText();
    expect(/does not exist/.test(t), t);
    state.hlRelayError = null;
  });

  await check('Hyperliquid tab: Connect to tome signs both approvals in plain words', async () => {
    await home.getByTestId('hl-connect').click();
    const r1 = await approvals.next();
    expect(/Let tome trade for this account/.test(r1.headline ?? ''), `headline ${r1.headline}`);
    expect(/It cannot withdraw/.test(r1.body), 'cannot withdraw');
    expect(/comes from tome itself/.test(r1.body), 'internal label');
    const r2 = await approvals.next();
    expect(/charge up to 0\.1% per trade/.test(r2.headline ?? ''), `headline ${r2.headline}`);
    await home.getByTestId('hl-tome-ready').waitFor({ timeout: 15000 });
    const f = state.finishBody;
    expect(/^0x[0-9a-f]{130}$/i.test(f.approveAgent.signature), 'agent signature');
    expect(/^0x[0-9a-f]{130}$/i.test(f.approveBuilderFee.signature), 'fee signature');
    expect(state.connectAddress === EVM0, `connect address ${state.connectAddress}`);
    expect(
      state.tomeCalls.some(c => c.path === '/api/hl/connect' && c.auth === 'uicheck'),
      'dev user header sent'
    );
    await home.screenshot({ path: path.join(shots, 'hyperliquid-connected.png') });
  });

  const site = await ctx.newPage();
  watch(site, 'site');
  await site.goto(`http://127.0.0.1:${PORTS.site}/`);

  await check('EIP-6963: tome announces itself; connect, accounts, chain id', async () => {
    await site.waitForFunction(() => window.providers.some(p => p.info.name === 'tome'));
    const ap = approvals.next();
    const accounts = site.evaluate(() => {
      const p = window.providers.find(x => x.info.name === 'tome').provider;
      return p.request({ method: 'eth_requestAccounts' });
    });
    const r = await ap;
    expect(/See your EVM address/.test(r.body), 'connect permission text');
    expect(JSON.stringify(await accounts) === JSON.stringify([EVM0]), 'accounts');
    const chain = await site.evaluate(() =>
      window.providers.find(x => x.info.name === 'tome').provider.request({ method: 'eth_chainId' })
    );
    expect(chain === '0x66eee', `chain ${chain}`);
  });

  await check('EIP-6963: Hyperliquid approveAgent from a site is decoded and signed', async () => {
    const ap = approvals.next();
    const sig = site.evaluate(addr => {
      const p = window.providers.find(x => x.info.name === 'tome').provider;
      const data = {
        domain: {
          name: 'HyperliquidSignTransaction',
          version: '1',
          chainId: 421614,
          verifyingContract: '0x0000000000000000000000000000000000000000',
        },
        types: {
          EIP712Domain: [
            { name: 'name', type: 'string' },
            { name: 'version', type: 'string' },
            { name: 'chainId', type: 'uint256' },
            { name: 'verifyingContract', type: 'address' },
          ],
          'HyperliquidTransaction:ApproveAgent': [
            { name: 'hyperliquidChain', type: 'string' },
            { name: 'agentAddress', type: 'address' },
            { name: 'agentName', type: 'string' },
            { name: 'nonce', type: 'uint64' },
          ],
        },
        primaryType: 'HyperliquidTransaction:ApproveAgent',
        message: {
          hyperliquidChain: 'Testnet',
          agentAddress: '0x3333333333333333333333333333333333333333',
          agentName: 'bot',
          nonce: 1,
        },
      };
      return p.request({ method: 'eth_signTypedData_v4', params: [addr, JSON.stringify(data)] });
    }, EVM0);
    const r = await ap;
    expect(/Let bot trade for this account/.test(r.headline ?? ''), `headline ${r.headline}`);
    expect(/^0x[0-9a-f]{130}$/i.test(await sig), 'signature');
  });

  await check('Wallet Standard: Solana connect, then revoke in Connected apps', async () => {
    const ap = approvals.next();
    const acct = site.evaluate(async () => {
      const w = window.solWallets.find(x => x.name === 'tome');
      const r = await w.features['standard:connect'].connect();
      return r.accounts[0]?.address;
    });
    await ap;
    expect(typeof (await acct) === 'string', 'solana account');
    const perms = await home.evaluate(() =>
      chrome.runtime.sendMessage({ channel: 'tome:ui', type: 'permissions' })
    );
    const p = perms.result.find(x => x.origin === `http://127.0.0.1:${PORTS.site}`);
    expect(p?.solana && p?.evm, `permission ${JSON.stringify(p)}`);
    await home.evaluate(
      o => chrome.runtime.sendMessage({ channel: 'tome:ui', type: 'revoke', origin: o }),
      p.origin
    );
    const after = await site.evaluate(() =>
      window.providers
        .find(x => x.info.name === 'tome')
        .provider.request({ method: 'eth_accounts' })
    );
    expect(after.length === 0, 'revoked');
  });

  await check('side panel page loads', async () => {
    const sp = await ctx.newPage();
    watch(sp, 'sidepanel');
    await sp.goto(ext('sidepanel.html'));
    await sp.waitForSelector('#root *', { timeout: 10000 });
    await sp.close();
  });

  await check('lock and unlock', async () => {
    await sw.evaluate(() => chrome.storage.session.remove('encryptionKey'));
    await home.goto(ext('index.html#/'));
    await home.getByTestId('password-input').waitFor({ timeout: 15000 });
    await home.screenshot({ path: path.join(shots, 'unlock.png') });
    await home.getByTestId('password-input').fill(PASSWORD);
    await home.getByTestId('unlock-wallet-btn').click();
    await home.getByTestId('home-page-container').waitFor({ timeout: 30000 });
  });

  await check('no console errors on wallet pages', async () => {
    expect(errors.length === 0, errors.slice(0, 5).join(' | '));
  });
} finally {
  await ctx.close();
  await mocks.close();
  rmSync(profileDir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
