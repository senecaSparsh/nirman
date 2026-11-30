if (process.env.ALLOW_DEV_DB_WRITES !== "1") { console.error("refusing: this script writes to the dev database that holds SRG REALCON's books. Set ALLOW_DEV_DB_WRITES=1 only against a scratch database."); process.exit(2); }
/**
 * record-training.mjs — record role-based workflow walkthrough videos.
 * Output: ~/Downloads/nirman-training-videos/ (webm + mp4)
 *
 * Login is the REAL phone+password form — what production users see.
 * Passwords are prepped off-camera first (demo-login resets them to the
 * shared dev password), so the recorded flow is authentic end-to-end.
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execSync } from "node:child_process";

const BASE = process.env.BASE ?? "http://127.0.0.1:3000";
const OUT = path.join(os.homedir(), "Downloads", "nirman-training-videos");
fs.mkdirSync(OUT, { recursive: true });

const HIGHLIGHT_INIT = `
document.addEventListener('click', (e) => {
  const dot = document.createElement('div');
  dot.style.cssText = 'position:fixed;z-index:999999;pointer-events:none;border-radius:50%;background:rgba(255,122,0,0.45);width:44px;height:44px;left:' + (e.clientX - 22) + 'px;top:' + (e.clientY - 22) + 'px;transform:scale(0.25);opacity:1;transition:transform .45s ease-out,opacity .45s ease-out';
  document.body.appendChild(dot);
  requestAnimationFrame(() => { dot.style.transform = 'scale(1.4)'; dot.style.opacity = '0'; });
  setTimeout(() => dot.remove(), 550);
}, true);
document.addEventListener('mousemove', (e) => {
  let c = document.getElementById('__rec-cursor');
  if (!c) {
    c = document.createElement('div');
    c.id = '__rec-cursor';
    c.style.cssText = 'position:fixed;z-index:999998;pointer-events:none;border-radius:50%;background:rgba(255,122,0,0.85);width:12px;height:12px;box-shadow:0 0 0 2px rgba(255,255,255,0.7)';
    document.body.appendChild(c);
  }
  c.style.left = (e.clientX - 6) + 'px';
  c.style.top = (e.clientY - 6) + 'px';
}, true);
`;

const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const beat = (ms = 1600) => new Promise((r) => setTimeout(r, ms));

// persona: name → phone digits as typed into the form
const PEOPLE = {
  owner:       { name: "Vardaan Kumar", phone: "7017988293" },
  sales:       { name: "Mani Singh",    phone: "7302920203" },
  site:        { name: "Yash Saxena",   phone: "7302920205" },
  procurement: { name: "Raviraj Singh", phone: "9520002752" },
  finance:     { name: "Manish Kumar",  phone: "7302920201" },
};

// Off-camera: click the one-click demo button once so the account's password
// is guaranteed reset to the shared dev password. Never recorded.
async function prepPassword(browser, person) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    await page.goto(`${BASE}/sign-in`, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.getByRole("button", { name: new RegExp(PEOPLE[person].name, "i") }).first().click();
    await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"), { timeout: 25000 }).catch(() => {});
    await beat(3000);
  } finally { await ctx.close(); }
}

// On-camera: the real login — phone number + password, exactly what staff do.
async function loginAs(page, person) {
  const p = PEOPLE[person];
  await page.goto(`${BASE}/sign-in`, { waitUntil: "domcontentloaded", timeout: 45000 });
  await beat(2000);
  const phone = page.getByRole("textbox", { name: /phone number/i }).first();
  await phone.click();
  await beat(400);
  await phone.pressSequentially(p.phone, { delay: 55 });
  await beat(700);
  const pwd = page.getByRole("textbox", { name: /^password$/i }).first();
  await pwd.click();
  await pwd.pressSequentially("nirman123", { delay: 45 });
  await beat(800);
  await page.getByRole("button", { name: /^sign in$/i }).first().click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"), { timeout: 30000 }).catch(() => {});
  await beat(2600);
}

async function newRecording(browser, name, viewport) {
  const dir = path.join(OUT, name);
  fs.mkdirSync(dir, { recursive: true });
  const context = await browser.newContext({
    viewport,
    recordVideo: { dir, size: viewport },
    isMobile: viewport.width < 500,
    hasTouch: viewport.width < 500,
  });
  await context.addInitScript(HIGHLIGHT_INIT);
  const page = await context.newPage();
  return { context, page, dir };
}

async function finish(context, page, dir, name) {
  await beat(2400);
  const video = page.video();
  await context.close();
  if (!video) return;
  const tmp = await video.path();
  const webm = path.join(OUT, `${name}.webm`);
  fs.renameSync(tmp, webm);
  fs.rmSync(dir, { recursive: true, force: true });
  // mp4 for phone playback (iOS doesn't do webm)
  const mp4 = path.join(OUT, `${name}.mp4`);
  try {
    execSync(`ffmpeg -y -v error -i "${webm}" -c:v libx264 -pix_fmt yuv420p -crf 24 -movflags +faststart "${mp4}"`, { stdio: "pipe" });
    console.log(`saved ${mp4} (${(fs.statSync(mp4).size / 1048576).toFixed(1)}MB)`);
  } catch { console.log(`saved ${webm} (mp4 transcode failed)`); }
}

// Wait until a page shows real content (not skeletons) before moving on —
// training videos must never end on loading placeholders.
async function waitContent(page, pattern, timeout = 25000) {
  await page.getByText(pattern, { exact: false }).first().waitFor({ state: "visible", timeout }).catch(() => {});
}

const goto = (page, url) => page.goto(`${BASE}${url}`, { waitUntil: "domcontentloaded", timeout: 45000 });

const scenarios = {
  "mobile-site-receive": async (browser) => {
    await prepPassword(browser, "site");
    const { context, page, dir } = await newRecording(browser, "mobile-site-receive", MOBILE);
    await loginAs(page, "site");
    await goto(page, "/m/site/receive");
    await waitContent(page, /purchase order|receiving/i);
    await beat(1600);
    const select = page.locator("select").first();
    const value = await select.locator("option").nth(1).getAttribute("value");
    await select.selectOption(value);
    await beat(2000);
    const challan = page.getByRole("textbox", { name: /supplier dispatch no|challan/i }).first();
    if (await challan.count()) { await challan.click(); await challan.pressSequentially("CH-10235", { delay: 50 }); await beat(900); }
    const qty = page.locator('input[inputmode="decimal"], input[type="number"]').first();
    if (await qty.count()) { await qty.click(); await qty.fill("2"); await beat(1000); }
    await page.getByRole("button", { name: /review receipt/i }).click();
    await beat(2200);
    const confirmBtn = page.getByRole("button", { name: /confirm/i }).first();
    if (await confirmBtn.count()) await confirmBtn.click();
    await beat(2600);
    await finish(context, page, dir, "mobile-site-receive");
  },

  "mobile-owner-approvals": async (browser) => {
    await prepPassword(browser, "owner");
    const { context, page, dir } = await newRecording(browser, "mobile-owner-approvals", MOBILE);
    await loginAs(page, "owner");
    await goto(page, "/m/approvals");
    await waitContent(page, /purchase orders|requisitions|indents/i);
    await beat(1800);
    const card = page.locator("button").filter({ hasText: /PO-/ }).first();
    if (await card.count()) { await card.click(); await beat(2400); }
    await page.mouse.wheel(0, 420);
    await beat(2000);
    await finish(context, page, dir, "mobile-owner-approvals");
  },

  "mobile-sales-collection": async (browser) => {
    await prepPassword(browser, "sales");
    const { context, page, dir } = await newRecording(browser, "mobile-sales-collection", MOBILE);
    await loginAs(page, "sales");
    await goto(page, "/m/sales?tab=collections");
    await waitContent(page, /SAL-|outstanding|collection/i);
    await beat(1800);
    const card = page.locator("button").filter({ hasText: /SAL-/ }).first();
    if (await card.count()) { await card.click(); await beat(2000); }
    const amt = page.getByRole("textbox", { name: /amount/i }).first();
    if (await amt.count()) { await amt.click(); await amt.fill(""); await amt.pressSequentially("50000", { delay: 60 }); await beat(1000); }
    const upi = page.getByRole("button", { name: /^UPI$/i }).first();
    if (await upi.count()) { await upi.click(); await beat(1000); }
    // stop at the doorstep — the recording shows the flow, not a noise payment
    await page.mouse.wheel(0, 320);
    await beat(1800);
    await finish(context, page, dir, "mobile-sales-collection");
  },

  "desktop-owner-morning": async (browser) => {
    await prepPassword(browser, "owner");
    const { context, page, dir } = await newRecording(browser, "desktop-owner-morning", DESKTOP);
    await loginAs(page, "owner");
    await goto(page, "/");
    await waitContent(page, /briefing|approvals|inventory|sales/i);
    await beat(2000);
    await page.mouse.move(720, 450, { steps: 14 });
    await beat(1400);
    await goto(page, "/approvals");
    await waitContent(page, /purchase orders|approval/i);
    await beat(1800);
    await finish(context, page, dir, "desktop-owner-morning");
  },

  "desktop-procurement-pos": async (browser) => {
    await prepPassword(browser, "procurement");
    const { context, page, dir } = await newRecording(browser, "desktop-procurement-pos", DESKTOP);
    await loginAs(page, "procurement");
    await goto(page, "/purchase-orders");
    await waitContent(page, /PO-|purchase order/i);
    await beat(1800);
    const row = page.locator("tr, [role='row']").filter({ hasText: /PO-/ }).first();
    if (await row.count()) { await row.click(); await beat(2400); }
    await finish(context, page, dir, "desktop-procurement-pos");
  },

  "desktop-sales-collections": async (browser) => {
    await prepPassword(browser, "finance");
    const { context, page, dir } = await newRecording(browser, "desktop-sales-collections", DESKTOP);
    await loginAs(page, "finance");
    await goto(page, "/sales/collections");
    await waitContent(page, /collection|outstanding|SAL-|receivable/i);
    await beat(1800);
    await page.mouse.move(700, 400, { steps: 10 });
    await beat(1600);
    await finish(context, page, dir, "desktop-sales-collections");
  },
};

const only = process.argv[2];
const browser = await chromium.launch();
try {
  for (const [name, run] of Object.entries(scenarios)) {
    if (only && name !== only) continue;
    console.log(`recording ${name}…`);
    try { await run(browser); }
    catch (err) { console.error(`${name} failed: ${err.message.split("\n")[0]}`); }
  }
} finally { await browser.close(); }
