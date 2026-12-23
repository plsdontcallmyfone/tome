// Headless Chromium screenshots of the web app (never the owner's browser).
// Run: node e2e/screens.mjs <chatId> [ideaId]   (web on :12200, api on :12201 with TOME_DEV_AUTH=1)
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";
const require = createRequire(path.join(os.homedir(), "cadre-web/package.json"));
const { chromium } = require("playwright");

const BASE = process.env.WEB ?? "http://127.0.0.1:12200";
const OUT = new URL("../screenshots/", import.meta.url).pathname;
const chatId = process.argv[2];
const browser = await chromium.launch({ headless: true });
const errors = [];

async function shoot(name, url, { width = 1440, height = 900, dark = false, full = true, wait = 2500 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light", deviceScaleFactor: 1 });
  await ctx.addInitScript(() => localStorage.setItem("tome.dev.user", "owner"));
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errors.push(`${name}: ${m.type()}: ${m.text().slice(0, 300)}`); });
  page.on("pageerror", (e) => errors.push(`${name}: pageerror: ${e.message.slice(0, 300)}`));
  await page.goto(BASE + url, { waitUntil: "load" });
  await page.waitForTimeout(wait);
  await page.screenshot({ path: `${OUT}${name}.png`, fullPage: width < 700 ? full : false });
  if (width >= 700 && full) {
    await page.evaluate(() => { const m = document.querySelector(".main"); if (m) m.scrollTop = m.scrollHeight; });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}${name}-end.png` });
  }
  await ctx.close();
  console.log("shot", name);
}

await shoot("01-chat-empty", "/chat", { full: false });
if (chatId) {
  await shoot("02-chat-thread", `/chat?c=${chatId}`, { wait: 5000 });
  await shoot("03-chat-thread-dark", `/chat?c=${chatId}`, { dark: true, wait: 5000 });
  await shoot("04-chat-phone", `/chat?c=${chatId}`, { width: 390, height: 844, wait: 5000 });
}
await shoot("05-strategies", "/strategies");
await shoot("06-settings", "/settings");
await shoot("07-ideas", "/ideas");
const ideaId = process.argv[3];
if (ideaId) {
  await shoot("08-idea", `/ideas/${ideaId}`, { wait: 3500 });
  await shoot("09-idea-dark", `/ideas/${ideaId}`, { dark: true, wait: 3500 });
  await shoot("10-idea-phone", `/ideas/${ideaId}`, { width: 390, height: 844, wait: 3500 });
}
await browser.close();
console.log(errors.length ? errors.join("\n") : "no console errors");
