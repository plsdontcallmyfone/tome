#!/usr/bin/env node
// Signs a Cadre Wallet remote config (docs/REMOTE-CONFIG.md) with an ed25519 key file and checks
// the result with the wallet's own verifier (bundled from src/ on the fly), so a document this
// tool writes is one the wallet accepts. The secret key is read from the file and never printed.
//
//   node scripts/cadre/sign-wallet-config.mjs sign <unsigned.json> [--key <file>] [--key-id <id>] [--out <file>]
//   node scripts/cadre/sign-wallet-config.mjs verify <signed.json> [--last-seq <n>] [--at <unix seconds>]
//
// Key file: a JSON array of 64 bytes (32-byte seed then the public key), the Solana keypair
// format. Default ~/.config/cadre/wallet-config-signing.json with key id cadre-wallet-config-1.
import { build } from 'esbuild';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function walletModules() {
  const r = await build({
    stdin: {
      contents: `
        export * from './src/shared/cadre/remote-config/verify';
        export * from './src/shared/cadre/remote-config/schema';
        export * from './src/shared/cadre/remote-config/keys';
        export { ed25519 } from '@noble/curves/ed25519';`,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    tsconfig: path.join(root, 'tsconfig.json'),
  });
  const code = r.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
}
const expand = p => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);
const die = m => {
  console.error(`error: ${m}`);
  process.exit(1);
};

const [cmd, file] = process.argv.slice(2);
if (!cmd || !file || !['sign', 'verify'].includes(cmd))
  die(
    'usage: sign-wallet-config.mjs sign <unsigned.json> [--key f] [--key-id id] [--out f] | verify <signed.json> [--last-seq n]'
  );

const W = await walletModules();
const now = Math.floor(Date.now() / 1000);
const doc = JSON.parse(readFileSync(file, 'utf8'));

if (cmd === 'verify') {
  try {
    const v = W.verifyConfig(doc, {
      keys: W.TRUSTED_CONFIG_KEYS,
      now: Number(arg('--at', String(now))),
      lastSeq: Number(arg('--last-seq', '0')),
    });
    console.log(
      `OK seq ${v.doc.seq}, key ${v.doc.signature.key_id}, expires ${new Date(v.doc.expires * 1000).toISOString()}, sha256 ${v.hash}`
    );
    if (v.ignored.length) console.log(`ignored (not applied): ${v.ignored.join(', ')}`);
  } catch (e) {
    die(`${e.code ? `refused (${e.code}): ` : ''}${e.message}`);
  }
  process.exit(0);
}

// ---- sign
if ('signature' in doc) die('the input already has a signature; sign the unsigned document');
const keyPath = expand(arg('--key', '~/.config/cadre/wallet-config-signing.json'));
const keyId = arg('--key-id', 'cadre-wallet-config-1');
const mode = statSync(keyPath).mode & 0o777;
if (mode & 0o077) die(`${keyPath} is readable by others (mode ${mode.toString(8)}); chmod 600 it`);
const kp = Uint8Array.from(JSON.parse(readFileSync(keyPath, 'utf8')));
if (kp.length !== 64) die(`${keyPath} is not a 64-byte keypair array`);
const seed = kp.slice(0, 32);
const pubHex = Buffer.from(W.ed25519.getPublicKey(seed)).toString('hex');
if (pubHex !== Buffer.from(kp.slice(32)).toString('hex'))
  die('key file public half does not match its seed');
const trusted = W.TRUSTED_CONFIG_KEYS.find(k => k.id === keyId);
if (!trusted) die(`key id ${keyId} is not one this build trusts`);
if (trusted.publicKeyHex !== pubHex) die(`${keyPath} is not the key the build trusts as ${keyId}`);

// payload checks first, so a refused field is reported before anything is signed
try {
  const { ignored } = W.validatePayload(doc.payload);
  if (ignored.length)
    console.error(`warning: ignored by the wallet (not applied): ${ignored.join(', ')}`);
} catch (e) {
  die(`${e.code ? `refused (${e.code}): ` : ''}${e.message}`);
}

const msg = W.signingBytes(doc);
const sig = W.ed25519.sign(msg, seed);
seed.fill(0);
kp.fill(0);
const signed = {
  ...doc,
  signature: { key_id: keyId, ed25519: Buffer.from(sig).toString('base64') },
};

// the wallet's own check; a not-yet-valid document is fine to publish ahead of time
try {
  W.verifyConfig(signed, {
    keys: W.TRUSTED_CONFIG_KEYS,
    now: Math.max(now, doc.not_before),
    lastSeq: 0,
  });
} catch (e) {
  die(`${e.code ? `refused (${e.code}): ` : ''}${e.message}`);
}
const out = arg('--out', null);
const text = `${JSON.stringify(signed, null, 2)}\n`;
if (out) {
  writeFileSync(out, text);
  console.error(`signed seq ${doc.seq} with ${keyId} -> ${out}`);
} else process.stdout.write(text);
