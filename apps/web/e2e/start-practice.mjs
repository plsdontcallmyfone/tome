// Opens a chat, presses Start on its strategy card in practice mode, and waits for the engine to
// evaluate and (if the trigger holds) make a practice fill. Headless Chromium only.
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";
const require = createRequire(path.join(os.homedir(), "cadre-web/package.json"));
const { chromium } = require("playwright");
const chatId = process.argv[2];
const OUT = new URL("../screenshots/", import.meta.url).pathname;
const b = await chromium.launch({ headless: true });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(() => localStorage.setItem("tome.dev.user", "owner"));
const p = await ctx.newPage();
const errs = [];
p.on("pageerror", (e) => errs.push(e.message));
await p.goto(`http://127.0.0.1:12200/?c=${chatId}`, { waitUntil: "networkidle" });
await p.waitForTimeout(3000);
const card = p.locator(".card", { has: p.locator(".chain") }).first();
await card.scrollIntoViewIfNeeded();
await card.getByRole("button", { name: "Practice" }).click();
await card.getByRole("button", { name: "Start" }).click();
let state = "";
for (let i = 0; i < 20; i++) {
  await p.waitForTimeout(3000);
  state = (await card.locator(".chip").allInnerTexts()).join(" | ");
  if (/Practice fill|Done/.test(state)) break;
}
console.log("chips:", state);
await card.screenshot({ path: `${OUT}08-strategy-running.png` });
console.log(errs.length ? errs.join("\n") : "no page errors");
await b.close();
