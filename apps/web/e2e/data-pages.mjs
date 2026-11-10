// Data and Verify pages, headless: screenshots at 1280 and 390, with an overflow and console-error check.
// The web dev server (12200) talks to the API on 12201; this script sends those calls to another API
// (TOME_E2E_API, default http://127.0.0.1:12231, started against tome_test) so new routes can be looked at
// without touching the running one. Dev sign-in as "owner".
//   node e2e/data-pages.mjs first                 /data before any consent, the accept step, then accepts
//   node e2e/data-pages.mjs full '<json>' [file]  /data with receipts, /verify with the hashes in the json
//                                                 ({"hashes":{...}} from services/api/evals/receipts-seed.ts)
//   node e2e/data-pages.mjs withdraw              the withdraw step, then withdraws
// Shots go to TOME_E2E_OUT (default ./screenshots).
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
const { chromium } = createRequire(path.resolve(import.meta.dirname, "../../extension/package.json"))("@playwright/test");

const WEB = "http://127.0.0.1:12200", LIVE = "http://127.0.0.1:12201", API = process.env.TOME_E2E_API ?? "http://127.0.0.1:12231";
const OUT = process.env.TOME_E2E_OUT ?? path.resolve(import.meta.dirname, "../screenshots");
const [phase, json, file] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ headless: true });
let bad = 0;

async function open(width, url, signedIn = true) {
  const ctx = await b.newContext({ viewport: { width, height: width < 500 ? 844 : 900 } });
  if (signedIn) await ctx.addInitScript(() => localStorage.setItem("tome.dev.user", "owner"));
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
  const p = await ctx.newPage();
  const errors = [];
  p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.route(`${LIVE}/**`, async (route) => {
    const req = route.request();
    try { await route.fulfill({ response: await route.fetch({ url: req.url().replace(LIVE, API) }) }); } catch { await route.abort(); }
  });
  await p.goto(WEB + url, { waitUntil: "load" });
  await p.waitForTimeout(1800);
  return { ctx, p, errors };
}
async function shot(s, name, width) {
  const f = path.join(OUT, `${name}-${width}.png`);
  await s.p.screenshot({ path: f, fullPage: true });
  const r = await s.p.evaluate((w) => ({ sw: document.documentElement.scrollWidth, wide: [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > w + 1 && getComputedStyle(e).position !== "fixed").slice(0, 4).map((e) => `${e.tagName}.${String(e.className).slice(0, 30)} ${Math.round(e.getBoundingClientRect().right)}`) }), width);
  const ok = r.sw <= width && s.errors.length === 0;
  if (!ok) bad++;
  console.log(ok ? "ok  " : "BAD ", name, width, r.sw > width ? `scrolls to ${r.sw} ${JSON.stringify(r.wide)}` : "", s.errors.length ? `console: ${s.errors.join(" | ").slice(0, 400)}` : "");
  s.errors.length = 0;
}

for (const width of [1280, 390]) {
  if (phase === "first") {
    const s = await open(width, "/data");
    await shot(s, "data-off", width);
    await s.p.getByRole("tab", { name: "Privacy notice" }).click();
    await s.p.getByRole("button", { name: "Accept", exact: true }).click();
    await s.p.waitForTimeout(300);
    await shot(s, "data-accept-step", width);
    if (width === 390) { await s.p.getByRole("button", { name: /^Accept version/ }).click(); await s.p.waitForTimeout(1200); await shot(s, "data-on-empty", width); }
    await s.ctx.close();
    for (const url of ["/settings", "/coach"]) { const t = await open(width, url); await shot(t, `pointer${url.replace("/", "-")}`, width); await t.ctx.close(); }
  } else if (phase === "full") {
    const { hashes } = JSON.parse(json);
    const s = await open(width, "/data");
    await shot(s, "data-receipts", width);
    await s.p.getByRole("button", { name: "Copy the fingerprint" }).first().click();
    await s.p.waitForTimeout(200);
    console.log("     copy button reads:", await s.p.getByRole("button", { name: "Copy the fingerprint" }).first().innerText());
    await s.ctx.close();
    // signed out: the verify page must work with no dev user at all
    const v = await open(width, "/verify", false);
    await shot(v, "verify-empty", width);
    const tampered = hashes["idea-1"].replace(/.$/, (c) => (c === "0" ? "1" : "0"));
    await v.p.getByLabel("Hashes, one per line").fill([hashes["idea-2"], `sha256:${hashes["trade-1"]}`, tampered, hashes["waiting"], "not-a-hash"].join("\n"));
    if (file) await v.p.locator(".vf-drop input").setInputFiles(file);
    await v.p.waitForTimeout(300);
    await v.p.getByRole("button", { name: "Check", exact: true }).click();
    await v.p.waitForSelector(".vf-res");
    await v.p.waitForTimeout(800);
    await shot(v, "verify-results", width);
    console.log("     tags:", JSON.stringify(await v.p.locator(".vf-res .vf-head > .chip").allInnerTexts()));
    console.log("     checks:", JSON.stringify([...new Set(await v.p.locator(".vf-rec .chip").allInnerTexts())]));
    console.log("     memo link:", await v.p.locator(".vf-list a").first().getAttribute("href"));
    await v.ctx.close();
    // the link from the Data page carries the hash
    const l = await open(width, `/verify?h=${hashes["idea-1"]}`, false);
    console.log("     prefilled:", (await l.p.getByLabel("Hashes, one per line").inputValue()) === hashes["idea-1"]);
    await l.ctx.close();
  } else if (phase === "withdraw") {
    const s = await open(width, "/data");
    await s.p.getByRole("button", { name: "Withdraw", exact: true }).click();
    await s.p.waitForTimeout(300);
    await shot(s, "data-withdraw-step", width);
    if (width === 390) { await s.p.getByRole("button", { name: "Withdraw consent" }).click(); await s.p.waitForTimeout(1500); await shot(s, "data-withdrawn", width); const w = await open(1280, "/data"); await shot(w, "data-withdrawn", 1280); await w.ctx.close(); }
    await s.ctx.close();
  } else throw new Error("say first, full or withdraw");
}
await b.close();
process.exit(bad ? 1 : 0);
