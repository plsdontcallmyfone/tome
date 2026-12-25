// Headless check of photos and files in the chat composer (no model needed: the turn may fail after the
// message is stored). Never the owner's browser: Playwright from apps/extension, headless Chromium.
//
//   createdb tome_test_att && TOME_DATABASE_URL=postgres:///tome_test_att node --experimental-strip-types packages/db/src/migrate.ts
//   cd services/api && TOME_DATABASE_URL=postgres:///tome_test_att TOME_API_PORT=12237 TOME_DEV_AUTH=1 \
//     TOME_WEB_ORIGINS=http://127.0.0.1:12238 TOME_ENGINE=0 TOME_IDEAS=0 TOME_COACH=0 TOME_AGENTS=0 TOME_SETTLE=0 \
//     TOME_TELEGRAM=0 TOME_RECEIPTS=0 npx tsx src/server.ts
//   cd apps/web && TOME_PUBLIC_API=http://127.0.0.1:12237 npx next dev --port 12238 --hostname 127.0.0.1
//   node apps/web/e2e/attachments.mjs <filesDir> [outDir]
// DB (for seeding the strategy of the workflow page check) is psql's database name, default tome_test_att.
// filesDir holds chart.png (larger than the photo edge), paste.png (small, transparent), report.pdf, huge.pdf
// (over the size cap), notes.docx (a type that is refused) and trades.csv.
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "../../extension/package.json"));
const { chromium } = require("@playwright/test");

const WEB = process.env.WEB ?? "http://127.0.0.1:12238";
const API = process.env.API ?? "http://127.0.0.1:12237";
const FILES = process.argv[2];
const OUT = process.argv[3] ?? path.join(here, "../screenshots");
if (!FILES) throw new Error("usage: node attachments.mjs <filesDir> [outDir]");
fs.mkdirSync(OUT, { recursive: true });
const f = (n) => path.join(FILES, n);
const USER = `att_${Date.now().toString(36)}`;
// the workflow page check runs as a second user: the API's per-user chat limit would refuse a third send in a minute
const USER2 = `atw_${Date.now().toString(36)}`;

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME ?? undefined });
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const errors = [];
// the API's per-user chat limit counts /api/chats too: wait out a 429
async function getJson(route, user = USER) {
  for (let i = 0; i < 20; i++) {
    const r = await fetch(API + route, { headers: { "x-tome-user": user } });
    if (r.status !== 429) return r.json();
    await new Promise((res) => setTimeout(res, 3000));
  }
  throw new Error(`${route} kept answering 429`);
}

async function open(width, height, user = USER) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  await ctx.addInitScript((u) => localStorage.setItem("tome.dev.user", u), user);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message.slice(0, 300)}`));
  // headless has no WebGL for the live face: that error is expected here
  page.on("console", (m) => { if (m.type() === "error" && !/WebGL/.test(m.text())) errors.push(`console: ${m.text().slice(0, 300)}`); });
  return { ctx, page };
}

// ---- desktop: attach, paste, remove, refusals, send, reload ----
{
  const { ctx, page } = await open(1280, 900);
  await page.goto(WEB + "/chat", { waitUntil: "load" });
  const composer = page.locator("form.composer").first();
  await composer.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2500); // the empty chat's entrance animation
  await page.screenshot({ path: path.join(OUT, "att-0-empty.png") });
  check("paperclip button is there and labelled", await page.getByRole("button", { name: "Attach photos or files" }).isVisible());

  const input = composer.locator('input[type="file"]');
  check("file input accepts the configured types", /image\/png/.test(await input.getAttribute("accept") ?? "") && /\.pdf/.test(await input.getAttribute("accept") ?? ""));
  await input.setInputFiles([f("chart.png"), f("report.pdf")]);
  await page.locator(".att-list .file-chip:not(.reading)").nth(1).waitFor();
  // paste a photo into the textarea
  const pasteB64 = fs.readFileSync(f("paste.png")).toString("base64");
  await page.locator("form.composer textarea").evaluate((el, b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bin], "", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, pasteB64);
  await page.locator(".att-list .file-chip:not(.reading)").nth(2).waitFor();
  const names = await page.locator(".att-list .file-name").allTextContents();
  check("three chips: the scaled chart, the PDF, the pasted photo", names.length === 3, names.join(", "));
  check("photo chips have thumbnails, the PDF a file icon", (await page.locator(".att-list .file-thumb").count()) === 2 && (await page.locator(".att-list .file-ico").count()) === 1);
  await page.screenshot({ path: path.join(OUT, "att-1-chips.png") });

  // refusals: wrong type, then oversize, shown inline (no dialog)
  let dialog = false;
  page.on("dialog", (d) => { dialog = true; void d.dismiss(); });
  await input.setInputFiles([f("notes.docx")]);
  await page.locator(".att-err").waitFor();
  check("a .docx is refused inline", /not supported/.test(await page.locator(".att-err").textContent() ?? ""), await page.locator(".att-err").textContent());
  await input.setInputFiles([f("huge.pdf")]);
  await page.waitForFunction(() => /too large/.test(document.querySelector(".att-err")?.textContent ?? ""));
  check("an oversize PDF is refused inline", true, await page.locator(".att-err").textContent());
  await page.screenshot({ path: path.join(OUT, "att-2-refused.png") });
  check("no browser dialog was used", !dialog);

  // remove the pasted photo with its x
  const pastedName = names[2];
  await page.getByRole("button", { name: `Remove ${pastedName}` }).click();
  check("removing a chip leaves two", (await page.locator(".att-list .file-chip").count()) === 2);
  // a fourth and fifth over the limit of 4: add the csv twice and the pasted photo again, only 2 fit
  await input.setInputFiles([f("trades.csv"), f("trades.csv"), f("paste.png")]);
  await page.waitForFunction(() => /up to 4 files/.test(document.querySelector(".att-err")?.textContent ?? ""));
  check("over the count limit is refused inline", (await page.locator(".att-list .file-chip:not(.reading)").count()) === 4, await page.locator(".att-err").textContent());
  // take the two csv chips off again, keep chart + pdf
  for (let guard = 0; guard < 6 && (await page.locator(".att-list .file-chip").count()) > 2; guard++) {
    const extra = (await page.locator(".att-list .file-name").allTextContents()).find((n) => n !== names[0] && n !== names[1]);
    if (!extra) break;
    await page.getByRole("button", { name: `Remove ${extra}` }).first().click();
  }
  check("back to the chart and the PDF", (await page.locator(".att-list .file-chip").count()) === 2);
  check("keyboard: the remove buttons are focusable buttons", (await page.locator(".att-list button.file-x").count()) === 2);

  // send with no words: files alone are a message
  const sendBtn = page.getByRole("button", { name: "Send" });
  check("Send is on with attachments and no text", await sendBtn.isEnabled());
  const reqP = page.waitForRequest((r) => r.url() === API + "/api/chat" && r.method() === "POST");
  await sendBtn.click();
  const req = await reqP;
  const body = req.postDataJSON();
  const atts = body.attachments ?? [];
  check("POST body carries both attachments", atts.length === 2 && atts.some((a) => a.mediaType === "application/pdf") && atts.some((a) => /^image\//.test(a.mediaType)), atts.map((a) => `${a.name} ${a.mediaType} ${a.data.length}`).join("; "));
  const img = atts.find((a) => /^image\//.test(a.mediaType));
  const dims = await page.evaluate((a) => new Promise((resolve) => { const i = new Image(); i.onload = () => resolve([i.naturalWidth, i.naturalHeight]); i.onerror = () => resolve([0, 0]); i.src = `data:${a.mediaType};base64,${a.data}`; }), img);
  check("the 2400 px chart was scaled to the 1568 px edge", Math.max(...dims) === 1568, dims.join("x"));
  await page.locator(".msg-u .msg-photo img").first().waitFor();
  check("the sent message shows a thumbnail and a file chip", (await page.locator(".msg-u .msg-photo").count()) === 1 && (await page.locator(".msg-u .file-chip").count()) === 1);
  check("the composer is empty again", (await page.locator(".att-list").count()) === 0);
  // the turn ends (the model may be unavailable); wait for the send button to come back
  await page.getByRole("button", { name: "Send" }).waitFor({ timeout: 90_000 });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(OUT, "att-3-sent.png") });

  // the larger view: opens on click, Escape closes
  await page.locator(".msg-u .msg-photo").first().click();
  await page.locator(".photo-view").waitFor();
  check("a thumbnail opens a larger view", await page.locator(".photo-view img").isVisible());
  check("focus moves to Close", await page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "Close"));
  await page.screenshot({ path: path.join(OUT, "att-4-view.png") });
  await page.keyboard.press("Escape");
  check("Escape closes it", (await page.locator(".photo-view").count()) === 0);

  // stored row, read back through the API as the page does
  const chats = await getJson("/api/chats");
  const chat = await getJson(`/api/chats/${chats[0].id}`);
  const userRow = chat.messages.find((m) => m.role === "user");
  check("stored user content is the blocks with names", JSON.stringify(userRow.content.map((b) => [b.type, b.source?.media_type, b.title])) === JSON.stringify([["image", img.mediaType, img.name], ["document", "application/pdf", "report.pdf"]]), JSON.stringify(userRow.content.map((b) => [b.type, b.source?.media_type, b.title])));
  check("the chat is titled by the files", chats[0].title === `${img.name}, report.pdf`, chats[0].title);

  // reload the chat: rebuilt from the stored row
  const url = page.url();
  const chatUrl = url.includes(chats[0].id) ? url : null;
  if (chatUrl) {
    await page.reload({ waitUntil: "load" });
    await page.locator(".msg-u .msg-photo img").first().waitFor({ timeout: 30_000 });
    check("after reload: thumbnail and file chip are back", (await page.locator(".msg-u .msg-photo").count()) === 1 && (await page.locator(".msg-u .file-chip").count()) === 1);
    await page.screenshot({ path: path.join(OUT, "att-5-reloaded.png") });
  } else check("after reload: the page address names the chat", false, url);
  await ctx.close();
}

// ---- 390 px: chips and the sent message fit, no sideways scroll ----
{
  const { ctx, page } = await open(390, 844);
  await page.goto(WEB + "/chat", { waitUntil: "load" });
  const composer = page.locator("form.composer").first();
  await composer.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2500); // the empty chat's entrance animation
  await composer.locator('input[type="file"]').setInputFiles([f("chart.png"), f("report.pdf"), f("trades.csv")]);
  await page.locator(".att-list .file-chip:not(.reading)").nth(2).waitFor();
  await page.locator("form.composer textarea").fill("What does this chart say about BTC?");
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  check("390 px with three chips: no horizontal scroll", !wide);
  await page.screenshot({ path: path.join(OUT, "att-6-narrow-chips.png") });
  // drop state
  await composer.evaluate((el) => { const dt = new DataTransfer(); dt.items.add(new File(["x"], "x.txt", { type: "text/plain" })); el.dispatchEvent(new DragEvent("dragenter", { dataTransfer: dt, bubbles: true, cancelable: true })); });
  check("dragging files over the composer shows the drop state", await page.locator(".drop-hint").isVisible());
  await page.screenshot({ path: path.join(OUT, "att-7-narrow-drop.png") });
  await composer.evaluate((el) => { const dt = new DataTransfer(); dt.items.add(new File(["a,b\n1,2\n"], "dropped.csv", { type: "text/csv" })); el.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true })); });
  await page.waitForFunction(() => document.querySelectorAll(".att-list .file-chip:not(.reading)").length === 4);
  check("a dropped file becomes a chip, the drop state goes", (await page.locator(".drop-hint").count()) === 0);
  const reqP = page.waitForRequest((r) => r.url() === API + "/api/chat" && r.method() === "POST");
  await page.getByRole("button", { name: "Send" }).click();
  await reqP;
  await page.locator(".msg-u .msg-photo img").first().waitFor();
  await page.getByRole("button", { name: "Send" }).waitFor({ timeout: 90_000 });
  await page.waitForTimeout(1000); // the first send's view transition moves the composer to its dock
  const wide2 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  check("390 px sent message: no horizontal scroll", !wide2);
  await page.screenshot({ path: path.join(OUT, "att-8-narrow-sent.png") });
  await ctx.close();
}

// ---- the workflow (strategy) page's change chat: same composer, the blocks go with strategyId ----
{
  const me = await getJson("/api/me", USER2);
  const draft = { name: "ETH above zero", thesis: "long ETH", signals: [{ id: "p", kind: "price", label: "ETH price", params: { market: "ETH" } }], triggers: [{ id: "t", signal: "p", op: "gt", value: 0, label: "ETH above $0" }], actions: [{ id: "a", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 5 }, leverage: 1, label: "Long ETH" }], limits: { budgetUsd: 5, maxPerTradeUsd: 5, maxLeverage: 1, maxRuns: 1 } };
  const sql = `insert into strategies (user_id, draft, mode, status) values ('${me.user.id}', '${JSON.stringify(draft).replace(/'/g, "''")}', 'practice', 'stopped') returning id`;
  const sid = execFileSync("psql", ["-qtA", process.env.DB ?? "tome_test_att", "-c", sql]).toString().trim().split("\n")[0];
  const { ctx, page } = await open(1280, 900, USER2);
  await page.goto(WEB + `/strategies/${sid}`, { waitUntil: "load" });
  const composer = page.locator("form.composer").first();
  await composer.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2500); // the empty chat's entrance animation
  check("workflow page: paperclip is there", await composer.getByRole("button", { name: "Attach photos or files" }).isVisible());
  await composer.locator('input[type="file"]').setInputFiles([f("chart.png"), f("trades.csv")]);
  await page.locator(".att-list .file-chip:not(.reading)").nth(1).waitFor();
  await composer.locator("textarea").fill("Tighten the stop using this chart");
  await page.screenshot({ path: path.join(OUT, "att-9-workflow-chips.png") });
  const reqP = page.waitForRequest((r) => r.url() === API + "/api/chat" && r.method() === "POST");
  await composer.getByRole("button", { name: "Send" }).click();
  const body = (await reqP).postDataJSON();
  check("workflow page: POST carries strategyId and both attachments", body.strategyId === sid && (body.attachments ?? []).length === 2, `${body.strategyId} ${(body.attachments ?? []).map((a) => a.mediaType).join(",")}`);
  await page.locator(".msg-u .msg-photo img").first().waitFor();
  await composer.getByRole("button", { name: "Send" }).waitFor({ timeout: 90_000 });
  const chats = await getJson("/api/chats", USER2);
  const chat = await getJson(`/api/chats/${chats[0].id}`, USER2);
  const row = chat.messages.find((m) => m.role === "user");
  check("workflow page: stored row has image, text document and the words", JSON.stringify(row.content.map((b) => b.type)) === JSON.stringify(["image", "document", "text"]), JSON.stringify(row.content.map((b) => b.type)));
  check("workflow page: the sent message shows a thumbnail and a file chip", (await page.locator(".msg-u .msg-photo").count()) === 1 && (await page.locator(".msg-u .file-chip").count()) === 1);
  await page.screenshot({ path: path.join(OUT, "att-10-workflow-sent.png") });
  await ctx.close();
}

await browser.close();
if (errors.length) console.log(errors.join("\n"));
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} pass`);
process.exit(failed ? 1 : 0);
