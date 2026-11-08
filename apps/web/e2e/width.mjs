// Phone overflow probe: prints any page wider than a 390px screen and the elements that push it.
// Run: node e2e/width.mjs [ideaId]
import { createRequire } from "node:module"; import path from "node:path"; import os from "node:os";
const { chromium } = createRequire(path.join(os.homedir(), "cadre-web/package.json"))("playwright");
const b = await chromium.launch({ headless: true });
const pages = ["/", "/ideas", "/strategies", "/settings", ...(process.argv[2] ? [`/ideas/${process.argv[2]}`] : [])];
for (const url of pages) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => localStorage.setItem("tome.dev.user", "owner"));
  const p = await ctx.newPage(); await p.goto("http://127.0.0.1:12200" + url, { waitUntil: "networkidle" }); await p.waitForTimeout(2500);
  const r = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, wide: [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > 391).slice(0, 4).map((e) => `${e.tagName}.${e.className} ${Math.round(e.getBoundingClientRect().right)}`) }));
  console.log(r.sw <= 390 ? "ok  " : "WIDE", url, r.sw, r.sw > 390 ? r.wide : "");
  await ctx.close();
}
await b.close();
