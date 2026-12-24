// Headless check of what the chat knows about money and the chips (no model: the chat POST is answered by a
// stub here and its body is checked). Never the owner's browser: Playwright from apps/extension.
//
//   API on 12237 (TOME_DEV_AUTH=1, TOME_WEB_ORIGINS=http://127.0.0.1:12238, loops off), web on 12238 with
//   TOME_PUBLIC_API=http://127.0.0.1:12237, then in services/api: npx tsx evals/account-seed.ts (prints a chat id)
//   CHROME=<headless shell> WEB=http://127.0.0.1:12238 API=http://127.0.0.1:12237 node apps/web/e2e/account-chips.mjs <chatId> [outDir]
//
// Checks: the account card, "Cash after" on a waiting practice request, the cash pill equals
// /api/practice/balance, a choices chip sends its text as the next message and the chips turn off, the
// follow-up chips after a fill (Set stop sends a message, Close closes and the pill rises), the portfolio's
// practice USDC with an inline reset confirm (no browser dialog), and no sideways scroll at 390 px.
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "../../extension/package.json"));
const { chromium } = require("@playwright/test");

const WEB = process.env.WEB ?? "http://127.0.0.1:12238";
const API = process.env.API ?? "http://127.0.0.1:12237";
const chatId = process.argv[2];
const OUT = process.argv[3] ?? path.join(here, "../screenshots");
if (!chatId) throw new Error("usage: node account-chips.mjs <chatId> [outDir]");
fs.mkdirSync(OUT, { recursive: true });

const fails = [];
const check = (ok, what) => { console.log(`${ok ? "pass" : "FAIL"}  ${what}`); if (!ok) fails.push(what); };
const balance = async () => (await (await fetch(`${API}/api/practice/balance`, { headers: { "x-tome-user": "owner" } })).json());

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME || undefined });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2 });
await ctx.addInitScript(() => localStorage.setItem("tome.dev.user", "owner"));
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message.slice(0, 300)}`));
let dialogs = 0;
page.on("dialog", (d) => { dialogs++; void d.dismiss(); });

// the chat POST never reaches a model: record what the page sent and answer with a short finished turn
const sent = [];
await page.route(`${API}/api/chat`, async (route) => {
  const req = route.request();
  if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": WEB, "access-control-allow-headers": "content-type, authorization, x-tome-user", "access-control-allow-methods": "POST" } });
  sent.push(JSON.parse(req.postData() ?? "{}"));
  await route.fulfill({
    status: 200,
    headers: { "content-type": "text/event-stream", "access-control-allow-origin": WEB },
    body: `event: chat\ndata: ${JSON.stringify({ chatId })}\n\nevent: text\ndata: "Stub reply."\n\nevent: done\ndata: ${JSON.stringify({ chatId, model: "stub" })}\n\n`,
  });
});

await page.goto(`${WEB}/chat?c=${chatId}`, { waitUntil: "load" });
await page.waitForSelector(".account-card", { timeout: 30_000 });
await page.waitForSelector(".followups button", { timeout: 30_000 }).catch(() => null);
await page.waitForTimeout(1500);

// account card
const acct = page.locator(".account-card");
const acctText = (await acct.innerText()).replace(/\s+/g, " ");
check(/Cash \$[\d,]+\.\d\d/.test(acctText) && /In positions/.test(acctText) && /Equity/.test(acctText), `account card shows cash, in positions, equity: ${acctText.slice(0, 140)}`);
await acct.screenshot({ path: path.join(OUT, "account-card.png") });

// Cash after on the waiting practice request
const waitingCard = page.locator(".card.trade[data-status=pending]").first();
const waitingText = (await waitingCard.count()) ? (await waitingCard.innerText()).replace(/\s+/g, " ") : "";
check(/Cash after \$[\d,]+\.\d\d practice USDC/.test(waitingText), `waiting request shows Cash after: ${waitingText.match(/Cash after[^A-Z]*/)?.[0] ?? "missing"}`);
if (waitingText) await waitingCard.screenshot({ path: path.join(OUT, "trade-cash-after.png") });

// the cash pill equals the API's figure
const pillCash = async () => Number(await page.locator(".brand-cash .num").getAttribute("data-cash"));
let b = await balance();
check(Math.abs((await pillCash()) - b.cashUsd) < 1e-6, `cash pill ${await pillCash()} equals /api/practice/balance ${b.cashUsd}`);
await page.locator(".brand").screenshot({ path: path.join(OUT, "cash-pill.png") });

// choices: chips are live, a tap sends exactly the option text, then they turn off with the pick marked
const chips = page.locator(".choices .choice:not(.ghost)");
check((await chips.count()) === 3 && !(await chips.first().isDisabled()), "choices card shows 3 live chips");
await page.locator(".choices").screenshot({ path: path.join(OUT, "choices-before.png") });
await page.locator(".choices .choice.ghost").click();
check(await page.evaluate(() => document.activeElement?.matches(".composer textarea") ?? false), "Something else focuses the composer");
await chips.nth(1).click();
await page.waitForTimeout(800);
check(sent.at(-1)?.message === "$500" && sent.at(-1)?.chatId === chatId, `tapping $500 sends it as the next message (sent ${JSON.stringify(sent.at(-1)?.message)})`);
check((await page.locator(".msg-u").last().innerText()) === "$500", "the tap shows as the user's message");
check(await chips.first().isDisabled(), "chips are off after one was used");
check((await page.locator(".choices .choice.picked").innerText()) === "$500", "the used chip is marked");
await page.locator(".choices").screenshot({ path: path.join(OUT, "choices-after.png") });

// follow-ups on the filled ETH long
const fu = page.locator(".followups").first();
check((await fu.count()) === 1, "a filled request shows follow-up chips");
if (await fu.count()) {
  const labels = (await fu.locator("button").allInnerTexts()).map((s) => s.trim());
  check(JSON.stringify(labels) === JSON.stringify(["Set stop", "Take profit", "Close half", "Close"]), `follow-up chips: ${labels.join(", ")}`);
  await fu.locator("xpath=..").screenshot({ path: path.join(OUT, "trade-followups.png") });
  await fu.getByRole("button", { name: "Set stop" }).click();
  await page.waitForTimeout(800);
  check(sent.at(-1)?.message === "Set a stop on my ETH long", `Set stop sends ${JSON.stringify(sent.at(-1)?.message)}`);
  const before = await pillCash();
  await page.locator(".followups").first().getByRole("button", { name: "Close", exact: true }).click();
  await page.waitForSelector(".followups[role=status]", { timeout: 30_000 });
  check(/closed ETH/i.test(await page.locator(".followups[role=status]").first().innerText()), "Close closes the practice position at once");
  await page.waitForTimeout(1500);
  b = await balance();
  const after = await pillCash();
  check(after > before && Math.abs(after - b.cashUsd) < 1e-6, `after the close the pill rose from ${before} to ${after} (API ${b.cashUsd})`);
}

// portfolio: practice USDC and the reset with an inline confirm
await page.goto(`${WEB}/portfolio`, { waitUntil: "load" });
await page.waitForSelector(".practice-cash [data-testid=pc-cash]", { timeout: 30_000 });
await page.waitForFunction(() => /\$/.test(document.querySelector("[data-testid=pc-cash]")?.textContent ?? ""), null, { timeout: 15_000 });
const pc = (await page.locator(".practice-cash").innerText()).replace(/\s+/g, " ");
check(/Cash \$[\d,]+\.\d\d/.test(pc) && /In positions/.test(pc) && /Equity/.test(pc), `portfolio shows practice USDC: ${pc.slice(0, 120)}`);
await page.locator(".practice-cash").screenshot({ path: path.join(OUT, "portfolio-cash.png") });
await page.getByRole("button", { name: "Reset practice" }).click();
check(await page.getByRole("button", { name: "Yes, reset" }).isVisible(), "Reset practice asks again inline");
await page.locator(".practice-cash").screenshot({ path: path.join(OUT, "portfolio-reset-confirm.png") });
await page.getByRole("button", { name: "Yes, reset" }).click();
await page.waitForFunction(() => /back to/.test(document.querySelector(".practice-cash")?.textContent ?? ""), null, { timeout: 30_000 });
await page.waitForTimeout(1200);
b = await balance();
const start = Number((await (await fetch(`${API}/api/practice/ledger?limit=1`, { headers: { "x-tome-user": "owner" } })).json()).rows[0]?.balanceAfterUsd);
check(b.cashUsd === start && b.open === 0, `after reset cash ${b.cashUsd} equals the reset row ${start}, nothing open`);
check(Math.abs((await pillCash()) - b.cashUsd) < 1e-6, "the pill follows the reset");
check(dialogs === 0, "no browser dialog was used");
await page.locator(".practice-cash").screenshot({ path: path.join(OUT, "portfolio-reset-done.png") });

// starters on an empty chat, and no sideways scroll at 390 px
await page.goto(`${WEB}/chat`, { waitUntil: "load" });
await page.waitForSelector(".examples .example", { timeout: 30_000 });
await page.waitForTimeout(800);
const starters = await page.locator(".examples .example").allInnerTexts();
check(starters.includes("Buy $100 of SOL") && starters.includes("What's moving today?"), `starters: ${starters.join(" | ")}`);
await page.setViewportSize({ width: 390, height: 844 });
for (const url of [`/chat?c=${chatId}`, "/portfolio", "/chat"]) {
  await page.goto(`${WEB}${url}`, { waitUntil: "load" });
  await page.waitForTimeout(2500);
  const w = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
  check(w <= 390, `no sideways scroll at 390 px on ${url} (width ${w})`);
  await page.screenshot({ path: path.join(OUT, `mobile-${url === "/chat" ? "home" : url.includes("portfolio") ? "portfolio" : "chat"}.png`), fullPage: url !== "/chat" });
}

await browser.close();
if (errors.length) { console.log("ERRORS\n" + errors.join("\n")); process.exit(1); }
if (fails.length) { console.log(`${fails.length} failed`); process.exit(1); }
console.log("ok");
