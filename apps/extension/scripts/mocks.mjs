// Local mocks for the headless UI check (ports 12220-12229, tome's block):
//   12220 Solana JSON-RPC (balance, history, blockhash, simulate, send)
//   12221 Hyperliquid API (POST /info clearinghouseState)
//   12222 tome API (/api/health, /api/me, /api/hl/connect, /api/hl/connect/finish)
//   12223 a test site that uses window.ethereum (EIP-6963) and the Wallet Standard wallet
// Every server records what it received so the check can assert on it.
import { createServer } from 'node:http';

const json = (res, code, body) => {
  res.writeHead(code, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type, x-tome-user',
  });
  res.end(JSON.stringify(body));
};
const readBody = req =>
  new Promise(resolve => {
    let b = '';
    req.on('data', c => (b += c));
    req.on('end', () => {
      try {
        resolve(b ? JSON.parse(b) : null);
      } catch {
        resolve(null);
      }
    });
  });

export const PORTS = { solana: 12220, hl: 12221, tome: 12222, site: 12223 };

export const state = {
  lamports: 2_500_000_000,
  sent: [],
  hlInfo: [],
  tomeCalls: [],
  finishBody: null,
  hlRelayError: null,
};

function solana() {
  return createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return json(res, 200, {});
    const b = await readBody(req);
    const ok = result => json(res, 200, { jsonrpc: '2.0', id: b?.id ?? 1, result });
    switch (b?.method) {
      case 'getHealth':
        return ok('ok');
      case 'getBalance':
        return ok({ context: { slot: 1 }, value: state.lamports });
      case 'getSignaturesForAddress':
        return ok([]);
      case 'getSignatureStatuses':
        return ok({
          context: { slot: 1 },
          value: b.params[0].map(() => ({ confirmationStatus: 'confirmed', err: null })),
        });
      case 'getLatestBlockhash':
        return ok({
          context: { slot: 1 },
          value: {
            blockhash: 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k',
            lastValidBlockHeight: 9,
          },
        });
      case 'simulateTransaction':
        return ok({
          context: { slot: 1 },
          value: { err: null, accounts: [{ lamports: state.lamports - 5000 }] },
        });
      case 'sendTransaction': {
        state.sent.push(b.params[0]);
        // the signature is the first 64 bytes of the wire tx, base58
        const { base58 } = await import('@scure/base');
        const raw = Buffer.from(b.params[0], 'base64');
        return ok(base58.encode(raw.subarray(1, 65)));
      }
      default:
        return json(res, 200, {
          jsonrpc: '2.0',
          id: b?.id ?? 1,
          error: { code: -32601, message: `mock: ${b?.method}` },
        });
    }
  });
}

function hl() {
  return createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return json(res, 200, {});
    const b = await readBody(req);
    state.hlInfo.push(b);
    if (b?.type === 'meta') return json(res, 200, { universe: [] });
    if (b?.type === 'clearinghouseState')
      return json(res, 200, {
        marginSummary: { accountValue: '1234.56', totalNtlPos: '500', totalRawUsd: '734.56' },
        withdrawable: '734.56',
        assetPositions: [
          {
            type: 'oneWay',
            position: {
              coin: 'ETH',
              szi: '-0.25',
              entryPx: '3000.0',
              positionValue: '500.0',
              unrealizedPnl: '-12.5',
            },
          },
        ],
      });
    return json(res, 400, { error: 'mock: unknown info type' });
  });
}

const typed = (primaryType, types, message) => ({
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
    [primaryType]: types,
  },
  primaryType,
  message,
});

function tome() {
  return createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return json(res, 200, {});
    const b = await readBody(req);
    state.tomeCalls.push({
      path: req.url,
      auth: req.headers.authorization ?? req.headers['x-tome-user'] ?? null,
    });
    if (req.url === '/api/health') return json(res, 200, { ok: true });
    if (req.url === '/api/me')
      return json(res, 200, {
        user: { id: 'u1' },
        hyperliquid: state.finishBody
          ? {
              connected: true,
              ready: true,
              address: state.finishBody.address,
              agentValidUntil: '2026-05-01T00:00:00Z',
            }
          : { connected: false, ready: false },
      });
    if (req.url === '/api/hl/connect') {
      state.connectAddress = b?.address;
      const nonce = 1762700000000;
      const agentName = 'tome valid_until 1777593600000';
      return json(res, 200, {
        network: 'testnet',
        agentAddress: '0x1111111111111111111111111111111111111111',
        approveAgent: {
          nonce,
          ...typed(
            'HyperliquidTransaction:ApproveAgent',
            [
              { name: 'hyperliquidChain', type: 'string' },
              { name: 'agentAddress', type: 'address' },
              { name: 'agentName', type: 'string' },
              { name: 'nonce', type: 'uint64' },
            ],
            {
              hyperliquidChain: 'Testnet',
              agentAddress: '0x1111111111111111111111111111111111111111',
              agentName,
              nonce,
            }
          ),
          action: {
            type: 'approveAgent',
            agentAddress: '0x1111111111111111111111111111111111111111',
            agentName,
            nonce,
            signatureChainId: '0x66eee',
            hyperliquidChain: 'Testnet',
          },
        },
        approveBuilderFee: {
          nonce: nonce + 1,
          maxFeeRate: '0.1%',
          ...typed(
            'HyperliquidTransaction:ApproveBuilderFee',
            [
              { name: 'hyperliquidChain', type: 'string' },
              { name: 'maxFeeRate', type: 'string' },
              { name: 'builder', type: 'address' },
              { name: 'nonce', type: 'uint64' },
            ],
            {
              hyperliquidChain: 'Testnet',
              maxFeeRate: '0.1%',
              builder: '0x2222222222222222222222222222222222222222',
              nonce: nonce + 1,
            }
          ),
          action: {
            type: 'approveBuilderFee',
            maxFeeRate: '0.1%',
            builder: '0x2222222222222222222222222222222222222222',
            nonce: nonce + 1,
            signatureChainId: '0x66eee',
            hyperliquidChain: 'Testnet',
          },
        },
      });
    }
    if (req.url === '/api/hl/connect/finish') {
      if (state.hlRelayError)
        return json(res, 200, {
          ok: false,
          step: 'approveAgent',
          response: { status: 'err', response: state.hlRelayError },
        });
      state.finishBody = { ...b, address: state.connectAddress };
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'mock: not found' });
  });
}

const SITE = `<!doctype html><html><head><meta charset="utf-8"><title>test site</title></head>
<body><h1>test site</h1><pre id="out"></pre>
<script>
const out = document.getElementById('out');
window.log = m => (out.textContent += m + '\\n');
window.providers = [];
window.addEventListener('eip6963:announceProvider', e => window.providers.push(e.detail));
window.dispatchEvent(new Event('eip6963:requestProvider'));
window.solWallets = [];
window.addEventListener('wallet-standard:register-wallet', e => e.detail({ register: w => window.solWallets.push(w) }));
window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: { register: w => window.solWallets.push(w) } }));
</script></body></html>`;

function site() {
  return createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(SITE);
  });
}

export async function startMocks() {
  const servers = [
    [solana(), PORTS.solana],
    [hl(), PORTS.hl],
    [tome(), PORTS.tome],
    [site(), PORTS.site],
  ];
  for (const [s, p] of servers)
    await new Promise((r, j) => s.listen(p, '127.0.0.1', r).on('error', j));
  return { close: () => Promise.all(servers.map(([s]) => new Promise(r => s.close(r)))) };
}

export const NETWORK = {
  id: 'mock',
  name: 'Mock testnet',
  solanaChain: 'solana:devnet',
  solanaRpc: `http://127.0.0.1:${PORTS.solana}`,
  hlApi: `http://127.0.0.1:${PORTS.hl}`,
  hlNetwork: 'testnet',
  tomeApi: `http://127.0.0.1:${PORTS.tome}`,
  builtin: false,
};
