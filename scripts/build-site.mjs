#!/usr/bin/env node
// Builds site/, the copy of tome that lives off the server (GitHub Pages, owner's choice 2026-12-20):
//   site/tome.json      the pointer every store build of the extension reads (TOME_CONFIG_URL). Hand-edited,
//                       never generated: moving servers = deploy the new box, edit this file, push.
//   site/privacy/ and site/terms/  static renders of apps/web/app/(app)/{privacy,terms}/page.tsx, so the store
//                       listing's policy links keep working while the server is down or moving.
// Run: node scripts/build-site.mjs   (after pnpm install at the repo root). Commit the output.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'apps/web');
const out = join(root, 'site');
const tmp = join(root, 'site/.build');

// esbuild comes with tsx (a dev dependency in the workspace); resolve it from there.
const fromWeb = createRequire(join(web, 'package.json'));
const tsxDir = dirname(createRequire(join(root, 'services/api/package.json')).resolve('tsx/package.json'));
const esbuild = createRequire(join(tsxDir, 'package.json'))('esbuild');

const pages = [
  { name: 'privacy', title: 'Privacy policy (draft) | tome' },
  { name: 'terms', title: 'Terms of service (draft) | tome' },
];

mkdirSync(tmp, { recursive: true });
const entry = join(tmp, 'entry.jsx');
writeFileSync(entry, `
import { renderToStaticMarkup } from 'react-dom/server';
${pages.map((p, i) => `import P${i} from ${JSON.stringify(join(web, 'app', '(app)', p.name, 'page.tsx'))};`).join('\n')}
export const html = { ${pages.map((p, i) => `${JSON.stringify(p.name)}: renderToStaticMarkup(<P${i} />)`).join(', ')} };
`);

await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  format: 'esm',
  jsx: 'automatic',
  outfile: join(tmp, 'render.mjs'),
  loader: { '.css': 'empty' },
  nodePaths: [join(web, 'node_modules')],
  external: [],
  logLevel: 'error',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  define: { 'process.env.NODE_ENV': '"production"' },
});
const { html } = await import(pathToFileURL(join(tmp, 'render.mjs')).href + `?t=${Date.now()}`);

// The same styles the web page uses: shared tokens, the web layout, the Verify bar, the legal text.
const css = [
  join(root, 'packages/ui-chat/src/styles.css'),
  join(web, 'app/(app)/globals.css'),
  join(web, 'app/(app)/data.css'),
  join(web, 'app/(app)/legal.css'),
].map((f) => readFileSync(f, 'utf8')).join('\n').replaceAll('url("/fonts/', 'url("../fonts/');
mkdirSync(join(out, 'fonts'), { recursive: true });
copyFileSync(join(web, 'public/fonts/bdo-grotesk.woff2'), join(out, 'fonts/bdo-grotesk.woff2'));
writeFileSync(join(out, 'site.css'), css);

for (const p of pages) {
  // Links inside the pages are app routes; off the server they point at the live web app via the pointer.
  const body = html[p.name]
    .replaceAll('href="/privacy"', 'href="../privacy/"')
    .replaceAll('href="/terms"', 'href="../terms/"');
  mkdirSync(join(out, p.name), { recursive: true });
  writeFileSync(join(out, p.name, 'index.html'), `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${p.title}</title><link rel="stylesheet" href="../site.css">
<script src="../app-links.js" defer></script></head>
<body>${body}</body></html>
`);
}

// Links to "/" and "/verify" go to the live web app named in the pointer, so they follow a server move too.
writeFileSync(join(out, 'app-links.js'), `fetch('../tome.json', { cache: 'no-store' }).then((r) => r.json()).then((s) => {
  const web = (s.web || s.api.replace('://api.', '://')).replace(/\\/$/, '');
  document.querySelectorAll('a[href^="/"]').forEach((a) => { a.href = web + a.getAttribute('href'); });
}).catch(() => {});
`);

writeFileSync(join(out, 'index.html'), `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>tome</title><link rel="stylesheet" href="site.css"></head>
<body><div class="vf"><main class="vf-main"><h1 class="h1">tome</h1>
<p class="sub"><a href="privacy/">Privacy policy</a> and <a href="terms/">terms of service</a>.</p></main></div></body></html>
`);
writeFileSync(join(out, '.nojekyll'), '');
if (!existsSync(join(out, 'tome.json'))) throw new Error('site/tome.json is missing: write it by hand (see docs/DEPLOY.md)');
const ptr = JSON.parse(readFileSync(join(out, 'tome.json'), 'utf8'));
if (!/^https:\/\//.test(ptr.api ?? '')) throw new Error('site/tome.json: "api" must be an https URL');
console.log(`site/ built: ${pages.map((p) => p.name).join(', ')}; pointer api ${ptr.api}`);
