import { test, expect, expectNoCrash } from "../fixtures";
import { MOBILE_PAGES } from "../helpers/pages";

/**
 * Mobile smoke tests — every non-dynamic /m/ page loads without a
 * crash as OWNER. Mobile pages use a different shell (bottom nav,
 * no desktop sidebar rail) so we only assert no-crash + content.
 *
 * We emulate a mobile viewport so any responsive logic triggers.
 */
test.use({ viewport: { width: 390, height: 844 }, isMobile: true });

// Mobile report pages do heavy DB queries + cold Turbopack compilation
// in dev, so they need a longer timeout. We also use domcontentloaded
// (not networkidle) because SWR revalidation keeps the network busy.
test.describe("Mobile smoke — all /m pages load (OWNER)", () => {
  test.setTimeout(140_000);

  // Warm-up: every mobile route compiles on first Turbopack hit (60-100s
  // cold). Fire them all via the authed request context in parallel —
  // whatever finishes inside the cap drains the queue; stragglers are
  // covered by the raised per-test goto timeout (120s covers the ~98s
  // worst observed compile). The cap keeps a wedged server from
  // blocking the whole suite.
  test.beforeAll(async ({ api }) => {
    test.setTimeout(260_000);
    const authed = await api("OWNER");
    const paths = MOBILE_PAGES.filter((e) => !e.skip).map((e) => e.path);
    await Promise.race([
      Promise.allSettled(paths.map((p) => authed.get(p, { timeout: 130_000 }))),
      new Promise((r) => setTimeout(r, 240_000)),
    ]);
  });

  for (const entry of MOBILE_PAGES) {
    if (entry.skip) continue;
    test(`${entry.path} loads without error`, async ({ page }) => {
      const resp = await page.goto(entry.path, { waitUntil: "domcontentloaded", timeout: 120_000 });
      expect(resp?.status(), `HTTP status for ${entry.path}`).toBeLessThan(500);
      await expectNoCrash(page);
      // Wait for either NoAccess (permission gate) or real content. `body`
      // alone is no proof — the shell paints skeletons while the RSC stream
      // is still flushing, so poll until body has text.
      const noAccess = page.getByText(/isn.t part of your role/i).first();
      const body = page.locator("body");
      await expect
        .poll(
          async () => {
            if (await noAccess.isVisible().catch(() => false)) return -1;
            return (await body.innerText().catch(() => "")).trim().length;
          },
          { timeout: 60_000, message: `${entry.path} body should not be blank` },
        )
        .not.toBe(0);
      if (await noAccess.isVisible().catch(() => false)) return; // NoAccess is a valid outcome (permission gate)
      const bodyText = (await body.innerText().catch(() => "")).trim();
      expect(bodyText.length, `${entry.path} body should not be blank`).toBeGreaterThan(0);
    });
  }
});
