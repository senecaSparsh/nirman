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


  "mobile-site-dpr": async (browser) => {
    await prepPassword(browser, "site");
    const { context, page, dir } = await newRecording(browser, "mobile-site-dpr", MOBILE);
    await loginAs(page, "site");
    await goto(page, "/m/site/dpr");
    await waitContent(page, /progress|dpr|report|work/i);
    await beat(2000);
    await page.mouse.wheel(0, 380);
    await beat(1800);
    await finish(context, page, dir, "mobile-site-dpr");
  },

  "mobile-stock-check": async (browser) => {
    await prepPassword(browser, "site");
    const { context, page, dir } = await newRecording(browser, "mobile-stock-check", MOBILE);
    await loginAs(page, "site");
    await goto(page, "/m/stock");
    await waitContent(page, /stock|cement|steel|aggregate/i);
    await beat(1800);
    const search = page.getByRole("textbox", { name: /search/i }).first();
    if (await search.count()) { await search.click(); await search.pressSequentially("cement", { delay: 70 }); await beat(1600); }
    const item = page.getByText(/cement/i).first();
    if (await item.count()) { await item.click().catch(() => {}); await beat(1800); }
    await finish(context, page, dir, "mobile-stock-check");
  },

  "mobile-sales-reminders": async (browser) => {
    await prepPassword(browser, "sales");
    const { context, page, dir } = await newRecording(browser, "mobile-sales-reminders", MOBILE);
    await loginAs(page, "sales");
    await goto(page, "/m/sales?tab=collections");
    await waitContent(page, /SAL-|outstanding|collection/i);
    await beat(1600);
    const btn = page.getByRole("button", { name: /reminder/i }).first();
    if (await btn.count()) {
      await btn.click();
      await beat(2400);
      // the preview dialog is the star — names, amounts, the real-send warning
      const cancel = page.getByRole("button", { name: /cancel|not now|close/i }).first();
      await beat(1600);
      if (await cancel.count()) await cancel.click();
    }
    await beat(1400);
    await finish(context, page, dir, "mobile-sales-reminders");
  },

  "mobile-attendance": async (browser) => {
    await prepPassword(browser, "site");
    const { context, page, dir } = await newRecording(browser, "mobile-attendance", MOBILE);
    await loginAs(page, "site");
    await goto(page, "/m/site/attendance");
    await waitContent(page, /attendance|check|present|crew/i);
    await beat(2000);
    await page.mouse.wheel(0, 350);
    await beat(1600);
    await finish(context, page, dir, "mobile-attendance");
  },

  "desktop-inventory-stock": async (browser) => {
    await prepPassword(browser, "procurement");
    const { context, page, dir } = await newRecording(browser, "desktop-inventory-stock", DESKTOP);
    await loginAs(page, "procurement");
    await goto(page, "/inventory");
    // the nav itself contains the word "Stock" — wait for body-only signals
    await waitContent(page, /valuation|total value|across projects|warehouse/i, 30000);
    await beat(2400);
    await goto(page, "/stock");
    await waitContent(page, /cement|steel|aggregate|bags|cft|kg|nos/i, 30000);
    await beat(2400);
    const row = page.locator("tr, [role='row']").filter({ hasText: /cement|aggregate|steel/i }).first();
    if (await row.count()) { await row.click().catch(() => {}); await beat(2000); }
    await finish(context, page, dir, "desktop-inventory-stock");
  },

  "desktop-material-sales": async (browser) => {
    await prepPassword(browser, "sales");
    const { context, page, dir } = await newRecording(browser, "desktop-material-sales", DESKTOP);
    await loginAs(page, "sales");
    await goto(page, "/material-sales");
    await waitContent(page, /material|sale|counter|customer/i);
    await beat(2000);
    const row = page.locator("tr, [role='row']").filter({ hasText: /MS-|INV/i }).first();
    if (await row.count()) { await row.click().catch(() => {}); await beat(2000); }
    await finish(context, page, dir, "desktop-material-sales");
  },

  "desktop-dprs-review": async (browser) => {
    await prepPassword(browser, "owner");
    const { context, page, dir } = await newRecording(browser, "desktop-dprs-review", DESKTOP);
    await loginAs(page, "owner");
    await goto(page, "/dprs");
    await waitContent(page, /progress|dpr|report|submitted/i);
    await beat(2000);
    const row = page.locator("tr, [role='row'], button").filter({ hasText: /DPR|progress/i }).first();
    if (await row.count()) { await row.click().catch(() => {}); await beat(1800); }
    await finish(context, page, dir, "desktop-dprs-review");
  },

  "desktop-hr-overview": async (browser) => {
    await prepPassword(browser, "owner");
    const { context, page, dir } = await newRecording(browser, "desktop-hr-overview", DESKTOP);
    await loginAs(page, "owner");
    await goto(page, "/hr");
    await waitContent(page, /employee|attendance|payroll|leave/i);
    await beat(2000);
    await page.mouse.wheel(0, 400);
    await beat(1600);
    await finish(context, page, dir, "desktop-hr-overview");
  },

  "desktop-customers": async (browser) => {
    await prepPassword(browser, "sales");
    const { context, page, dir } = await newRecording(browser, "desktop-customers", DESKTOP);
    await loginAs(page, "sales");
    await goto(page, "/customers");
    await waitContent(page, /customer|ledger|balance/i);
    await beat(1800);
    const row = page.locator("tr, [role='row']").filter({ hasText: /traders|construction|builder/i }).first();
    if (await row.count()) { await row.click().catch(() => {}); await beat(2000); }
    await finish(context, page, dir, "desktop-customers");
  },

  "desktop-gate-passes": async (browser) => {
    await prepPassword(browser, "owner");
    const { context, page, dir } = await newRecording(browser, "desktop-gate-passes", DESKTOP);
    await loginAs(page, "owner");
    await goto(page, "/gate-passes");
    await waitContent(page, /gate|pass|material out/i);
    await beat(2000);
    await finish(context, page, dir, "desktop-gate-passes");
  },


  "mobile-site-indent": async (browser) => {
    await prepPassword(browser, "site");
    const { context, page, dir } = await newRecording(browser, "mobile-site-indent", MOBILE);
    await loginAs(page, "site");
    await goto(page, "/m/requisitions");
    await waitContent(page, /requisition|indent|request|material/i, 30000);
    await beat(2000);
    const fab = page.getByRole("button", { name: /new|raise|create|request/i }).first();
    if (await fab.count()) { await fab.click().catch(() => {}); await beat(2000); }
    await finish(context, page, dir, "mobile-site-indent");
  },

  "mobile-guard-gate-pass": async (browser) => {
    await prepPassword(browser, "owner");
    const { context, page, dir } = await newRecording(browser, "mobile-guard-gate-pass", MOBILE);
    await loginAs(page, "owner");
    await goto(page, "/m/gate-pass");
    await waitContent(page, /gate|pass|exit|material/i, 30000);
    await beat(2000);
    await page.mouse.wheel(0, 350);
    await beat(1600);
    await finish(context, page, dir, "mobile-guard-gate-pass");
  },

  "desktop-owner-approve-po": async (browser) => {
    await prepPassword(browser, "owner");
    const { context, page, dir } = await newRecording(browser, "desktop-owner-approve-po", DESKTOP);
    await loginAs(page, "owner");
    await goto(page, "/approvals");
    await waitContent(page, /approve|purchase order/i, 30000);
    await beat(2400);
    // expand the first PO's lines — reviewing before deciding is the workflow
    const showLines = page.getByRole("button", { name: /show \d+ lines/i }).first();
    if (await showLines.count()) { await showLines.click(); await beat(2200); }
    await page.mouse.wheel(0, 300);
    await beat(1600);
    // approve the first PO — the real money decision, on camera
    const approveBtn = page.getByRole("button", { name: /approve & order/i }).nth(1);
    if (await approveBtn.count()) {
      await approveBtn.click();
      await beat(2000);
      // confirmation dialog if present — confirm it
      // target the dialog's confirm — the page behind is full of "Approve" buttons
      const dialog = page.getByRole("dialog").first();
      const confirmBtn = dialog.getByRole("button", { name: /approve/i }).first();
      if (await confirmBtn.count()) { await confirmBtn.click().catch(() => {}); await beat(2600); }
    }
    await finish(context, page, dir, "desktop-owner-approve-po");
  },

  "desktop-sales-record-payment": async (browser) => {
    await prepPassword(browser, "sales");
    const { context, page, dir } = await newRecording(browser, "desktop-sales-record-payment", DESKTOP);
    await loginAs(page, "sales");
    await goto(page, "/sales");
    await waitContent(page, /pipeline|booked|sold|collection/i, 30000);
    await beat(2200);
    // go straight to a completed sale — payment recording unlocks post-completion
    await goto(page, "/sales/cmvnjtxye0hqavl1f2jrsnmyi");
    await waitContent(page, /record payment|balance due|payment/i, 30000);
    await beat(2400);
    const recBtn = page.getByRole("button", { name: /record (payment|deposit)/i }).first();
    if (await recBtn.count()) {
      await recBtn.click();
      await beat(2000);
      const dlg = page.getByRole("dialog").first();
      const amt = page.locator("#d-amount");
      await amt.click({ timeout: 10000 });
      await amt.pressSequentially("100000", { delay: 55 });
      await beat(900);
      // nested dialogs: the deposit dialog is the topmost — target its exact button
      const submit = page.getByRole("dialog").last().getByRole("button", { name: /^record deposit$/i }).first();
      if (await submit.count()) { await submit.click().catch(() => {}); await beat(2600); }
    }
    await finish(context, page, dir, "desktop-sales-record-payment");
  },

  "mobile-site-issue": async (browser) => {
    await prepPassword(browser, "site");
    const { context, page, dir } = await newRecording(browser, "mobile-site-issue", MOBILE);
    await loginAs(page, "site");
    await goto(page, "/m/site/issue");
    await waitContent(page, /issue|material|stock/i, 30000);
    await beat(2000);
    await page.mouse.wheel(0, 350);
    await beat(1600);
    await finish(context, page, dir, "mobile-site-issue");
  },

  "desktop-sales-collections": async (browser) => {
    await prepPassword(browser, "finance");
    const { context, page, dir } = await newRecording(browser, "desktop-sales-collections", DESKTOP);
    await loginAs(page, "finance");
    await goto(page, "/sales");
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
