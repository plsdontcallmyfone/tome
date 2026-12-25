// Live MAINNET trades approved and signed in the WEB app, end to end, with no model call and no real exchange:
//   fake Hyperliquid (free loopback port) <- tome API (12247, tome_test, loops off; e2e/hl-to-fake.mjs sends every
//   Hyperliquid request, mainnet included, to the fake) <- the web app (next dev on 12246) in headless Chromium.
// Live = mainnet (docs/MAINNET.md): the key is imported for hyperliquid:mainnet and the orders are mainnet orders,
// signed for mainnet. Nothing reaches the real exchange: the preload refuses to start without the fake.
// Ports and database: E2E_API_PORT, E2E_WEB_PORT, E2E_DB (defaults 12247, 12246, postgres:///tome_test).
// The Keys page creates the browser vault and imports a throwaway key (registered by signed challenge); seeded
// live requests (services/api/evals/venue-seed.ts) show in the side bar strip; Approve -> the browser vault signs
// -> the server checks and relays -> executed with a fill. Every request is searched for the key. The page also
// runs under the Content Security Policy (proxy.ts): any violation fails the check.
//
//   node apps/web/e2e/venues-sign.mjs     (screenshots in apps/web/screenshots/venues-*.png)
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, "../../..");
const require = createRequire(path.join(here, "../../extension/package.json"));
const { chromium } = require("@playwright/test");
const OUT = path.join(here, "../screenshots");
fs.mkdirSync(OUT, { recursive: true });

const freePort = () => new Promise((r, j) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }).on("error", j); });
const FAKE_PORT = await freePort(), API_PORT = Number(process.env.E2E_API_PORT ?? 12247), WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 12246);
const API = `http://127.0.0.1:${API_PORT}`, WEB = `http://127.0.0.1:${WEB_PORT}`;
const DB = process.env.E2E_DB ?? "postgres:///tome_test";
const DBNAME = DB.replace(/^postgres:\/\/\//, "");
if (!/test/.test(DBNAME)) throw new Error("E2E_DB must be a test database");
const PRELOAD = path.join(here, "hl-to-fake.mjs");
const SHOT_DIR = process.env.E2E_SHOTS ?? OUT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`); };
const user = `websign${Date.now().toString(36)}`;
const secret = randomBytes(32).toString("hex");
const PW = "correct horse battery 9";

const kids = [];
const run = (cmd, args, opts) => {
  const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], detached: true, ...opts });
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (out += d));
  kids.push(p);
  return { p, log: () => out };
};
const waitFor = async (url, ms = 90000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.status < 500) return true; } catch { /* not up yet */ }
    await sleep(400);
  }
  return false;
};
const asUser = (p, init = {}) => fetch(API + p, { ...init, headers: { "content-type": "application/json", "x-tome-user": user, ...(init.headers ?? {}) } }).then((r) => r.json());
// every Hyperliquid request of the API and the seed goes to the fake (hl-to-fake.mjs); HL_ALLOW_MAINNET lets the
// executor relay a mainnet order, which the preload turns into a post to the fake
const env = { ...process.env, TOME_DATABASE_URL: DB, TOME_E2E_HL_FAKE: `http://127.0.0.1:${FAKE_PORT}`, HL_ALLOW_MAINNET: "1", TOME_TELEGRAM_ENV: "/nonexistent/telegram.env" };
delete env.TOME_HL_API_URL;
// the test database opens the mainnet venues the way migration 0036 does (switches on; caps, where they still exist, out of the way)
execFileSync("psql", ["-d", DBNAME, "-v", "ON_ERROR_STOP=1", "-q", "-c", `
  update config set value = 'true' where key in ('hl.mainnet_enabled', 'sol.mainnet_enabled', 'evm.mainnet_enabled');
  update config set value = '100000' where key in ('hl.mainnet_max_trade_usd', 'hl.mainnet_max_daily_usd', 'sol.mainnet_max_trade_usd', 'sol.mainnet_max_daily_usd', 'evm.mainnet_max_trade_usd', 'evm.mainnet_max_daily_usd', 'evm.max_per_trade_usd');
  update config set value = value || '["hyperliquid:mainnet"]'::jsonb where key = 'keys.allowed_networks' and not (value @> '["hyperliquid:mainnet"]'::jsonb);`]);

const fake = run("node", ["--import", "tsx", "../../packages/hl/test/fake-hl.ts", String(FAKE_PORT)], { cwd: path.join(REPO, "services/api") });
const api = run("node", ["--import", "tsx", "--import", PRELOAD, "src/server.ts"], {
  cwd: path.join(REPO, "services/api"),
  env: { ...env, TOME_API_PORT: String(API_PORT), TOME_WEB_ORIGINS: WEB, TOME_DEV_AUTH: "1", TOME_ENGINE: "0", TOME_IDEAS: "0", TOME_COACH: "0", TOME_AGENTS: "0", TOME_SETTLE: "0", TOME_RECEIPTS: "0", TOME_TELEGRAM: "0" },
});
const web = run("npx", ["next", "dev", "--port", String(WEB_PORT), "--hostname", "127.0.0.1"], { cwd: path.join(REPO, "apps/web"), env: { ...process.env, NEXT_PUBLIC_TOME_API: API } });

let browser;
try {
  check("fake exchange is up", await waitFor(`http://127.0.0.1:${FAKE_PORT}/info`), fake.log().slice(0, 120));
  check("tome API is up against the fake", await waitFor(`${API}/api/health`), api.log().slice(-200));
  // fail closed: without the redirect no live request is raised at all
  if (!api.log().includes("hl-to-fake: Hyperliquid redirected")) throw new Error("the API did not load hl-to-fake.mjs; stopping before any order");
  check("web app is up", await waitFor(`${WEB}/verify`, 180000), web.log().slice(-200));

  browser = await chromium.launch({ headless: true, ...(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : {}) });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const sent = [], errors = [], csp = [];
  ctx.on("request", (r) => sent.push(`${r.method()} ${r.url()} ${r.postData() ?? ""}`));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) csp.push(m.text().slice(0, 200)); });
  await page.addInitScript((u) => localStorage.setItem("tome.dev.user", u), user);

  await page.goto(`${WEB}/keys`, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Vault password", { exact: true }).fill(PW);
  await page.getByLabel("Vault password again").fill(PW);
  await page.getByRole("button", { name: "Create the vault" }).click();
  await page.getByRole("button", { name: "Import a key" }).click();
  await page.getByLabel("Kind of key").selectOption("evm_pk");
  await page.getByLabel("Network").selectOption("hyperliquid:mainnet");
  await page.getByLabel("Key name").fill("Web sign key");
  await page.getByLabel("Private key").fill(secret);
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const connected = await page.getByText("Connected").first().waitFor({ timeout: 30000 }).then(() => true, () => false);
  check("key imported into the browser vault and registered with tome", connected);
  let k = null;
  for (let i = 0; i < 40 && !k; i++) {
    k = (await asUser("/api/keys/trading")).keys?.find((x) => x.label === "Web sign key") ?? null;
    if (!k) await sleep(500);
  }
  check("tome lists the browser's key (public data only)", Boolean(k), k ? `${k.kind} ${k.network} ${k.location}` : "");
  check("the key is a Hyperliquid mainnet key", k?.network === "hyperliquid:mainnet", k?.network ?? "");
  if (k) await asUser(`/api/keys/trading/${k.id}/toggle`, { method: "POST", body: JSON.stringify({ enabled: true }) });
  await page.screenshot({ path: `${SHOT_DIR}/venues-web-keys.png` });

  const approveSeeded = async (name, args) => {
    const seed = JSON.parse(execFileSync("node", ["--import", "tsx", "--import", PRELOAD, "evals/venue-seed.ts", user, ...args], { cwd: path.join(REPO, "services/api"), env, stdio: ["ignore", "pipe", "ignore"] }).toString().trim().split("\n").pop());
    check(`${name}: a live request is raised (no model)`, Boolean(seed.id), seed.error ?? "");
    if (!seed.id) return;
    const strip = page.locator("button.asks");
    const shown = await strip.waitFor({ timeout: 15000 }).then(() => true, () => false);
    check(`${name}: the side bar strip shows the waiting trade`, shown);
    if ((await strip.getAttribute("aria-expanded")) !== "true") await strip.click();
    const approve = page.locator(".asks-panel").getByRole("button", { name: "Approve" });
    await approve.waitFor({ timeout: 10000 });
    const card = page.locator(".asks-panel .card.trade").first();
    const real = (await card.locator(".trade-real").textContent().catch(() => "")) ?? "";
    check(`${name}: the card says real money on Hyperliquid`, real.trim() === "Real money on Hyperliquid", real.trim());
    const slug = name.toLowerCase().replace(/[^a-z]+/g, "-");
    await page.screenshot({ path: `${SHOT_DIR}/venues-web-${slug}-ask.png` });
    await approve.click();
    let status = "";
    for (let i = 0; i < 60; i++) {
      status = (await asUser(`/api/trades/${seed.id}`)).status;
      if (status === "executed" || status === "failed") break;
      await sleep(500);
    }
    await sleep(800);
    await page.screenshot({ path: `${SHOT_DIR}/venues-web-${slug}-done.png` });
    const t = await asUser(`/api/trades/${seed.id}`);
    check(`${name}: approved in the web app, signed in this browser, relayed, filled`, status === "executed", `${status} ${JSON.stringify(t.result ?? t.error ?? "").slice(0, 160)}`);
    check(`${name}: a mainnet order`, t.order?.network === "mainnet", String(t.order?.network));
    await page.keyboard.press("Escape");
  };

  // the side bar strip is on every page; staying here keeps the vault unlocked (it locks when the page goes away)
  await approveSeeded("Web perp", ["hyperliquid", "ETH", "mainnet"]);
  await approveSeeded("Web prediction market", ["hyperliquid", "outcome:9002:no", "mainnet", "12"]);

  const submit = sent.find((s) => /\/api\/trades\/[^/]+\/submit/.test(s)) ?? "";
  check("the browser sent a signature back, not a key", /"signature":\{"r":"0x/.test(submit), submit.slice(0, 100));
  check("the key never left the browser", !sent.some((s) => s.includes(secret)), `${sent.length} requests checked`);
  check("no Content Security Policy violations", csp.length === 0, csp.slice(0, 2).join(" | "));
  check("no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
} catch (e) {
  check("run finished", false, e.message.slice(0, 300));
} finally {
  await browser?.close().catch(() => {});
  // leave nothing open in tome_test: the engine's watcher prices every open position
  try { execFileSync("psql", ["-d", DBNAME, "-c", `update positions p set closed_at = now(), exit_px = entry_px, pnl_usd = 0 from accounts a join users u on u.id = a.user_id where a.id = p.account_id and p.closed_at is null and u.username = '${user}'`], { stdio: "ignore" }); } catch { /* nothing to clean */ }
  for (const p of kids) { try { process.kill(-p.pid, "SIGKILL"); } catch { try { p.kill("SIGKILL"); } catch { /* gone */ } } }
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} passed`);
process.exit(bad ? 1 : 0);
