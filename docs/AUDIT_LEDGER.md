# Audit & Handover Ledger — SRG REALCON

> A consolidated record of the multi-pass refinement audit — what was verified
> end-to-end, what was fixed, and the design decisions that are intentional
> (not gaps). For module coverage context, see `DECISIONS.md`.

**Last audit:** Sep 2026 · **State:** all gates green — `pnpm --filter @nirman/services test` (1557), web unit tests (1581), `tsc --noEmit` clean, `pnpm build` clean.

---

## How each surface was verified

Every business flow was run **end-to-end as a real signed-in user** (not just
code review) and confirmed at the database/GL layer — a submitted record lands
in the DB, its stock movement posts, and the journal entry balances.

Personas exercised live: **SITE_ENGINEER** (field), **FINANCE_HEAD** (accounts),
**OWNER** (desktop dashboard). Others verified via nav-manifest + role tests.

---

## Coverage map — verified working

| Area                 | Verified                                                                                                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Procurement**      | Indent → approve → quotes (gate) → convert → PO → receive (GRN + stock + PO line) → supplier return. Over-delivery guarded (`cumulative > ordered` → throw, serializable tx). |
| **Inventory**        | Issue / transfer / count → variance → adjustment; per-location availability shown before picking; low-stock → "Raise indent" prefill; balanced stock ledger + MAC.            |
| **HR**               | GPS check-in (geofence, supervisor fallback), 5-code attendance, leave (balance + approved-leave cancel reverts attendance), payroll run → payslip.                           |
| **Finance**          | Expense claim → approve → pay; RA bill → pay; supplier payment → invoice reconcile; **GL trial balance balances (Dr = Cr)**; Tally sync push.                                 |
| **Sales / CRM**      | Lead → activity → stage → convert; sale booking → demand notice → payment → receipt; gate-pass execution decrements stock.                                                    |
| **Quality / Safety** | NCR → investigate → CAPA → close; safety incident → investigate → close.                                                                                                      |
| **Approvals**        | Badge counts only actionable items; value-based routing; self-approval blocked except tier-1; aging cron escalates >48h stalls.                                               |
| **Offline**          | Queue company-scoped, retry-capped (5) + manual retry, payload summary, clears on sign-out, 401 wipes local data.                                                             |
| **Concurrency**      | Optimistic locking on materials/customers/suppliers (version → 409); serializable transactions on financial writes.                                                           |
| **Notifications**    | Role + project-scope + self-exclusion routing; in-app instant + opt-in WhatsApp/Email via cron; deep-links resolve.                                                           |
| **Delegation**       | Out-of-office authority handoff — same-company, no loops, 90-day cap, `onBehalfOf` audited.                                                                                   |
| **Error triage**     | Fingerprinted ErrorLog, regression auto-reopen, DEVELOPER-notify → `/dev/errors` + `/m/dev/errors` (dev-gated).                                                               |
| **Print**            | PO letterhead, GRN delivery challan, sale receipts — in-app overlay, no desktop redirect.                                                                                     |
| **PWA**              | Installable manifest, standalone, maskable icons, lands on `/m/home`.                                                                                                         |

---

## Design decisions that are intentional (NOT bugs)

- **Self-check-in requires GPS** — anti-fraud control; supervisor-marked
  attendance is the documented fallback when GPS fails.
- **Project-scoped users 404 on out-of-scope records** — a site engineer can't
  open a company-store GRN; `scopeWhere` filters correctly. Don't "fix" by widening.
- **Audit trail is owner/admin/PD only** — accountability surface, not broad.
- **External notifications are opt-in** — WhatsApp/Email off by default so they
  don't spam; the in-app bell is always on.
- **`Restrict` onDelete on referenced entities** — you can't hard-delete a
  material/location/supplier that has movements; use soft-delete (`deletedAt`).
- **`?desktop=1`** is a user-invoked escape hatch only — no automatic
  mobile→desktop redirect. Mobile is a complete field surface.

## Known limitations (documented, non-blocking)

- **Leave balance has no ledger** — balances are derived; there's no append-only
  balance-movement log. Cancel-reverts-attendance is handled correctly.
- **HSN granularity** — per-line HSN codes where a category default applies are
  coarse. Auto-fetch provider is wired (`/api/hsn-gst`).

---

## Production deploy notes

- Deploy via `./scripts/deploy-prod.sh` (Coolify API + health wait). Health: `/api/health`.
- Production build uses **webpack** (`pnpm build`) — not Turbopack (Prisma module-factory bug).
- `pnpm --filter web start:wrapped` runs the auto-recovery wrapper (crash restart, health poll, RSS monitor).
- **Start production from a clean SRG seed** — the local DB is full of `E2E-SRG-*`
  test records; do NOT carry them to `nirman.life`. Provision the company + real
  team via `/api/auth/bootstrap` or the seed, not the test fixtures.
- Schema changes must ship a migration (`pnpm --filter @nirman/db migrate:dev --name <desc>`).
- Cron routes (`/api/cron/*`) need `CRON_SECRET` set in prod.
- Credentials live in gitignored `.env.prod-secrets`.

## Restore drill log

| Date       | Dump restored                                                      | Restored into                                                                                         | Result                                                                                                                                   |
| ---------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-07 | `nirman-20261107-075003.sql.gz` from the VPS `pgbackups/pg` volume | Local scratch database (PostgreSQL 14; production runs 16; Docker not available on the drill machine) | Restore clean: 0 ERROR lines. Counts match production exactly: Company 1, User 7, Employee 7, Account 7, JournalEntry 0, StockMovement 0 |

- **Off-site sync failed** on 2026-11-07 08:00 UTC. Backblaze B2 rejected the
  authorization (`latest.json` status `fail`, note `offsite-failed`). Until
  this is fixed, the VPS holds the only copy of every backup. Rotate or
  re-issue the B2 application key in Coolify, then re-run the backup.
- The uploads archives are empty (4 KB) because production has no uploaded
  files yet. The upload restore was not exercised.
- Not exercised: a ledger balance check (no journal entries exist in
  production), a stock movement spot check, and timing (RTO not measured).

## 2026-11-08 — D27 BOCW cess + period-lock boundary fix

- **D27 (BOCW cess) landed.** `Project.bocwCessRate`/`bocwCessRegNo` +
  `BocwCessPayment` model; `recordBocwCessPayment` posts Dr 6500 / Cr 1000
  via `postJournalEntry`, capped at assessed due when computable; void
  reverses. Verified live on `nirman_rotation_test`: due ₹71,799.10 on a
  ₹71.8L project, JE balanced, overpayment refused, void posted the
  reversal. 13 service tests. Migration `20261108120000_bocw_cess` applied
  to dev + test + scratch DBs.
- **Period-lock day-boundary fix.** `postJournalEntry` compared the entry
  timestamp to `glLockedUntil` — an entry stamped after UTC midnight on the
  locked-through date bypassed the lock (so an FY-close at Mar 31 left
  Mar 31 itself writable). New `isWithinLockedPeriod` compares UTC calendar
  dates; entries on the locked day are blocked at any hour. Grant/consume
  override flow unchanged. 4 regression tests in `period-lock.test.ts`.
- **Full services suite green**: 146 files / 1,923 tests.
- **E2E sweep triage closed: 0 product bugs.** Main sweep 399/411 green;
  the 12 failures decomposed into 3 spec-fixture fixes (attendance locator,
  ₹5L deposit over RERA 10% cap, missing supplier-challan proof) and 9
  pure cold-Turbopack timeouts. A mid-run `prisma generate` invalidated
  the on-disk compile cache → every `/m/*` route served in 60-90s → tests
  hit the 180s cap waiting for first bytes. Warm re-run: 21/21 green in
  seconds (procurement pipeline 23.9s vs 26.7m cold). **Spec hardening
  landed**: `device-field.spec.ts` had `waitUntil:"networkidle"` on every
  goto — swapped to `domcontentloaded` + bounded `waitForLoadState`, added
  the same `beforeAll` route warmer `mobile.spec.ts` uses, and replaced
  fixed sleeps with `expect.poll` on the toast region / offline affordance
  (save POSTs can eat a cold compile too). `mobile.spec.ts` now polls for
  real body text instead of asserting on a 500ms-old skeleton (`/m/rent`
  read "" mid-stream). Scratch DB verified: all writes went to
  `nirman_rotation_test`; `nirman_inventory` untouched (JE=645, max Nov 3).
- **Persona dogfood round (4 personas + 2 adversarial critics).** Suresh
  (supervisor/phone), Meena (accountant), Kavita (sales), Rajesh (owner)
  live-walked the app on the scratch DB; two critic agents attacked every
  finding with evidence. Verdict: ~55 findings → 16 survivors in full,
  ~30 weakened (seed artifacts, by-design behavior), ~6 killed. Reports:
  /tmp/persona-*/FINDINGS.md, /tmp/critic-a.md, /tmp/critic-b.md.
- **Landed from survivors:**
  - Send-Reminders confirm gate: was one click → real WhatsApp/email blast.
    New GET preview endpoint + shared candidate selectors
    (`previewRentDueReminders`/`previewPaymentDueReminders` extracted from
    the send paths so preview ≡ send set) + useConfirm dialog showing
    counts, totals, and recipient names before POST.
  - Batch-approve confirm now shows the ₹ total for money types (PO/RA
    bill/expense/claim), not just the count.
  - "Available units" definition unified: every surface that counted
    `status=AVAILABLE` now also requires `saleId=null` (dashboard
    home tile, dashboard-counts API, assistant ×2, projects list,
    project detail, project hub, built-units view) — locked units
    (AVAILABLE + active sale, no deposit yet) were double-counted as
    both available and sold.
  - Built-units view: "Booked — unpaid" badge on locked units (table +
    card), Sell CTA + ?action=sell deep-link gated on saleId.
  - Attendance counter lie: button/toast now use `allEmployees.length`
    (day-workers included), matching the save payload.
  - Ledger empty-state: fetch error renders "Couldn't load this ledger"
    instead of the authoritative "No entries" message.
- **Not landed (deliberate):** revenue-recognition rewrite (books are
  correct under deposit accounting — the fix needed is labeling, Tier 2);
  pulse deep-links + /m/audit route + audit-perm alignment; /m/home
  dead-end for unlinked employees; seed-data realism pass (~half of all
  reported pain was junk seed data, not product defects).
- **Persona fixes round 2 (Tier 2 + Tier 3 survivors):**
  - Finance KPI "Revenue" relabeled "Booked Value" with hint explaining
    deposits-as-liability until sale completion (registry/ATS-BBA); Pulse
    mobile tile relabeled "Booked". Books were already correct — the label
    was the lie.
  - New GET /api/gl/entries/[id] returns the full journal voucher (all
    legs, account names, posted-by, reversal links, totals); clicking a
    ledger row in GeneralLedgerView opens it in EntryVoucherDialog, with
    in-dialog traversal of the reversal chain.
  - /finance/audit page gate aligned to PERM.AUDIT_VIEW (was hard-coded
    OWNER/ADMIN while nav + /api/audit used the permission — a
    PROJECT_DIRECTOR with the perm hit NoAccess on a listed page).
    AUDIT_VIEW granted to FINANCE_HEAD and ACCOUNTANT (read-only trail,
    already visible to them via the finance overview feed); nav-drift
    allowlist updated.
  - Period lock visible: /gl now shows a warning banner when
    Company.glLockedUntil is set (previously only owner Settings showed it;
    accountants just got 422s).
  - /m/home unlinked-employee note now links to /m/site instead of dead-
    ending the supervisor.
  - Pulse fake doors: KPI tiles link to /m/projects, /m/sales,
    /m/profit-center, /m/units; project-health rows drill to /m/projects/[id]
    (were all linking to the list).
  - Availability definition sweep completed: saleId:null added to m/sales
    unit options, build-page Sell count, m/projects/[id] availableUnits,
    units/page listable-for-portal query + header availableCount (dedicated
    count query), m/units/[id] isSellable, built-units card Sell/ready
    footer, and services valuation.ts getCompanyPortfolioSummary (an 8th
    surface missed in round 1). NRV write-down and unsold-land-aging
    AVAILABLE/HOLD queries deliberately unchanged — a sale-locked unit is
    still unsold inventory on the books.
  - Verified: web+services+rbac tsc clean, eslint clean (2 pre-existing
    warnings), nav/nav-drift/roles tests 82 green.
- **Seed-data realism pass** (packages/services/prisma/seed.ts — generator,
  not live data): the critic round showed ~half the reported pain was junk
  seed data, not product defects.
  - MB1 materials: replaced "${cat} Item N" + random-unit generator with a
    per-category pool of ~140 real construction items carrying the correct
    UoM (TMT rebar in KG, emulsion in LTR, bricks in NOS, sand in CFT),
    per-category HSN prefixes, plausible cost/GST ranges, and stock
    thresholds that scale (minStock < reorderPoint < EOQ). Reused pool
    items get trade-style variant suffixes ("Contractor Grade").
  - MB8 POs: expectedDate was uniformly random across 2024 while createdAt
    is now() → 125/151 POs looked a year+ overdue. Now −10…+45 days around
    today (a few realistically overdue).
  - MB6 units: every procedural project generated U-001..U-0NN (duplicate
    unit numbers across projects, legal per @@unique but read as broken).
    Now project-initial prefixed (Greenfield Residency → GR-04).
  - Notification flood: bulk seed actions left 7,251 unread
    InAppNotifications on the test DB ("99+" on every user's bell). Seed
    now marks all but the newest 10 per user as read.
- **Approval-count drift unified + /m/audit + sales-report access** (the
  last three surviving persona findings).
  - `/m/pulse` and `/m/pulse/attention` each ran their own approval-count
    queries — pulse counted 7 types with naive self-exclusion, no
    permission checks, no PO value-tier rank gate, no indent gate, and
    skipped leave/advance/punch-correction entirely; attention's
    `take: 20` preview lists capped "Approvals" at 20+7 while the nav
    badge said 121. Both now source `actionableApprovalCounts` — the same
    helper behind the nav badge (`/api/approvals?countOnly`), `/api/briefing`,
    and the queue. Section headers and "+N more" links show canonical
    counts; attention added rows for leave/advance/punch-correction.
  - `/m/audit` did not exist — `/finance/audit` resolved to `/m/home` on
    phones, so the audit trail silently vanished for mobile finance users.
    New AUDIT_VIEW-gated mobile page (day-grouped, who/action/entity/
    on-behalf-of) + manifest entry with `desktopPath: "/finance/audit"`.
  - `/m/reports/sales-revenue` was gated `finance.view` while its own page
    gate and the desktop route allow `sales.view` — SALES_MANAGER locked
    out on mobile only. Manifest perm aligned; global search (canAccess-
    filtered) now surfaces it for sales roles.
  - Verified: web tsc clean, eslint clean, route-manifest + nav-drift +
    middleware tests 78 green.

### Round — "real business, small things" (India-rule corrections, Nov 17)

Persona dogfooding against the scratch DB plus statutory-rule verification
(CGST notifications, TDS sections, document internals). The bugs that cost
money in a real business are never the big modules — they are the small
wrong numbers. Verified end-to-end on `nirman_rotation_test`.

- **Cement GST 28% → 18% (post-Sep-2025 rate).** Three layers were wrong:
  `hsn-sac.ts` snapshot, seed catalogs, and — the real path —
  `hsn-code-package` data feeding `HsnGstRate` via `buildMasterFromPackage`.
  Package claims CBIC 09/2025 but ships every 2523* cement row at 5%.
  Fix: `applyGstRateOverride()` in `hsn-gst.ts` corrects heading 2523 to 18
  at master-build time; weekly `/api/cron/hsn-seed` propagates it. Live
  verified: `?suggest=OPC cement` and `?hsn=25232910` now return 18.
  **Heads-up for owner:** when this deploys, the next weekly cron run will
  move live cement categories/materials to 18 automatically — intended,
  but it is a live data change.
- **Rate propagation extended to Material rows.** `relinkCategoryGstRates`
  only wrote `MaterialCategory`; PO/quote/payment paths read
  `Material.gstRate`, so corrected master rates never reached purchase
  forms (scratch cement materials stayed 28). Now the same serializable
  transaction updates materials: own-HSN rows take the statutory master
  rate (`via: "hsn"`), no-HSN materials follow their category only when
  provably inheriting its old rate (`via: "category"`), and any other
  divergence is reported as `materialOverrides` — not auto-stomped.
  Cron response now surfaces the material report. Live-verified on
  scratch: 674 checked / 13 corrected (cement, TMT, bricks, paints) /
  1 override flagged.
- **Payment documents disagreed with each other.** Receipt counted voided
  - bounced/pending-cheque payments as received and ignored buyer 194-IA
    TDS; statement and sales-print had parallel variants of the same drift.
    One sale: receipt showed ₹80k due while schedule said ₹0. All three now
    net TDS, exclude voided + pending/bounced cheques — live-verified
    `Balance Due ₹0` on all three documents for the same scratch sale.
- **HEIC uploads rejected at magic-byte check.** `image/heic` was
  allowlisted but `detectMimeType` had no `ftyp` signature → 415. Added
  ftyp-brand detection (`heic`/`heix`/`hevc`/`mif1`/`msf1`). Live-verified
  `200` with `mimeType: image/heic` on scratch.
- **Asset-sale invoice number was 17 chars — CGST Rule 46(b) caps at 16.**
  `SAL-YYYYMMDD-NNNN` → `SL-` prefix (same date-series pattern).
  `MS-` material-sale numbers were already compliant.
- **Double-submit guards on stock mutations.** Issue + direct purchase
  had no blind-window dedupe (supplier payments/GRN/challans had it).
  Same company+store+user+material+qty inside 10s → rejected. Tests:
  `stock-double-submit.test.ts` (3 cases green).
- **TDS labels (26Q truth).** 194-I covers _both_ equipment rent (2%) and
  land/building rent (10%); 194-J covers professional (10%) / technical
  (2%) / call-centre (2%) services. Labels now say so; added 194-IA-vs-194I
  disambiguation so property TDS is never confused with rent TDS.
  FY references updated to FY 2026-27. (194I sub-rates are guidance only —
  the accountant still picks the rate; no new section keys because
  `194I(a)` would collide with the normalized `194IA` parser path.)
- Verified: services tsc + web tsc clean, eslint clean, hsn-gst/hsn-sac
  25 tests + duplicate-guard + prior touched-area suites green, cron
  re-seed live-verified twice (idempotent second run).

**Owner/CA decisions queued (not code bugs):**
194Q section-key design (0.1% on >₹50L material purchases — needs a
purchase-side TDS feature, currently comment-only); retention release
without a defect-liability period model; broker 194H per-sale vs
₹20k-annual threshold; sale cancellation forfeiture % (currently full
refund of pre-completion principal); direct-purchase round-off hard-coded
to 0 (paisa-level mismatch vs supplier bills); three-way match compares
PO lines, not supplier-invoice lines.

### Round — buyer PAN + GSTIN consistency (Nov 17, cont.)

- **Customer.pan added end-to-end.** The 194-IA sale flow tracked buyer
  TDS and had a 26QB/26AS reconciliation view, but the _buyer's PAN_ —
  the key the accountant needs to match a 26QB deposit in Form 26AS and
  to chase Form 16B — was captured nowhere (not on Customer, not on
  AssetSale). New nullable `Customer.pan` column (migration
  `20261117120000_customer_pan`, applied to live/test/scratch), wired
  through `customerSchema` (create + PATCH + bulk import get it free),
  `CustomerRow`, list GET, desktop customer dialog, mobile new-customer
  and edit-customer forms, mobile customer detail ("PAN" contact entry),
  and the CSV import field map (`kind: "pan"` already existed for
  suppliers — synonyms + PAN_RE reuse).
- **Case-normalizing PAN/GSTIN schemas.** A raw API/CSV caller sending
  `abcde1234f` or a lowercase GSTIN got a flat 400. `panSchema` and
  `gstinSchema` now `z.preprocess` trim+uppercase before the format
  check — real-world input lands, stored normalized. Live-verified on
  scratch: POST lowercase → stored `ABCDE1234F`; PATCH same; bad PAN
  still 400s.
- **Mobile GSTIN dialogs upgraded to checksum.** Four mobile forms
  (`MobileNewSupplierDialog`, `MobileSupplierDetailClient`,
  `MobileNewCompanyDialog`, `MobileCustomerEditForm`) ran format-only
  regex while desktop/API enforce the mod-36 check digit — a mobile
  user could save a GSTIN that fails checksum at the server and get a
  worse error later. All four now call the shared `isValidGstin`.
- Verified: web tsc clean, eslint clean, validate/import-sheet/server
  tests 53+68 green incl. new PAN cases; POST/PATCH/GET live-verified
  on scratch; `Customer.pan` applied to nirman_inventory (dev),
  nirman_inventory_test, nirman_rotation_test.

### Round — bank/date/rounding/unit hygiene (Nov 17, cont.)

- **Supplier IFSC validated at the API boundary.** Employees already had
  the RBI-format check (`hr.ts`) but supplier `bankIfsc` accepted any
  string — and it feeds the payment-run CSV that produces NEFT batches.
  A mistyped IFSC fails at the bank _after_ the ledger thinks it paid.
  New shared `ifscSchema` (`^[A-Z]{4}0[A-Z0-9]{6}$`, trim+uppercase
  preprocess) applied to supplier and employee schemas — same message
  shape as panSchema/gstinSchema. Live: lowercase stored `HDFC0001234`,
  `NOTANIFSC` → 400.
- **Round-off on direct purchases.** Every real GST bill carries a
  paise-level round-off; `roundOff` was hard-coded 0 so the recorded
  `billAmount` could never equal the paper slip — payable + ITC ledger
  off by the round-off forever. Now `roundOff` flows input → schema
  (±₹100 bound) → `billAmount` → GL: `postDirectPurchase` posts a
  dedicated round-off leg (Dr expense when positive) so the AP/CASH
  credit matches the actual bill. Live bill P-000036: 1000+180+0.37 =
  ₹1180.37; journal balanced Dr 1180.37 / Cr 1180.37.
- **Future-dated bills/invoices rejected.** `createDirectPurchase`
  `billDate` and `createSupplierInvoice` `invoiceDate` had no sanity —
  a slip-of-year typo (2027) would book liability into the wrong year
  and corrupt ageing. Both now reject dates > today+1 (slack for
  backdating a paper slip keyed the next morning). Live-verified: both
  routes 400 on 2027-12-25.
- **Quick-create unit canonicalized.** GRN quick-create stored `unit`
  raw — "kg" created a lowercase sibling of "KG", splitting stock
  aggregation and UOM conversion. The quick-create route now runs the
  import pipeline's `canonicalUnit` (live: "kg" → stored "KG").
- Verified: services tsc + web tsc clean, 47 service tests + 27 lib
  tests green (2 new IFSC cases), all four behaviours exercised live
  against scratch via the real HTTP routes.

### Round — payment-date sanity + invoice due-date guard (Nov 19)

- **Future `paymentDate` rejected on both payment paths.** Supplier
  payments and material-sale payments both accept a caller-entered
  `paymentDate` (backdating a field collection keyed next morning is
  legitimate) — but nothing stopped a 2027 slip, which would corrupt
  the cash-day reports and every payment-date-sorted ledger. Both
  services now reject `paymentDate > today+1`. Live-verified: supplier
  payment 2027-12-25 → 400; material-sale payment 2027 → 400 while a
  backdated 2026-11-18 collection posts correctly.
- **`dueDate < invoiceDate` rejected on supplier invoices.** A dd/mm
  slip (01/02 vs 02/01) books a bill that's instantly "overdue" —
  lands on the ageing report and fires chase reminders at a supplier
  who owes nothing yet. Live-verified: 400.
- **Mobile material-sale payment dialog now sends `paymentDate`.**
  The API accepted the field but the dialog never surfaced it — a
  field collection keyed next morning stamped "now" instead of the
  actual collection date. Added a `type="date"` input (defaults to
  today, `max` = today) matching the rentals/PO-payment mobile
  pattern via `useTodayDateState`.
- **Documented (not patched): asset-sale collections can't be
  backdated at all.** `recordDeposit`, `recordSchedulePayment`, and
  `recordPayment` take no `paymentDate` — every asset-sale collection
  stamps `new Date()` — while the schema comment says the field is
  "user-entered (backdateable)" and MaterialSalePayment supports it.
  Fix needs the GL entry date to follow the backdated payment date
  (books split otherwise) — flagged for a dedicated pass with
  GL-date verification rather than a quick signature widen.
- Verified: services + web tsc clean, eslint clean, 35 service tests
  green; all three guards exercised through real HTTP on scratch.

### Round — backdated collections end the row-vs-GL date split (Nov 19)

- **Root finding:** payment rows could be dated, but their journal
  entries always stamped `now()` — a backdated supplier or material-
  sale payment wrote a row dated last week and a JLE dated today,
  splitting receipt date, bank-rec date and GL posting date. It also
  silently bypassed the period-lock date check. And asset-sale
  collections couldn't be dated at all: `recordDeposit`,
  `recordSchedulePayment` and `recordPayment` had no `paymentDate`
  input even though the schema calls the field "user-entered
  (backdateable)". Field collections keyed next morning — the norm —
  stamped the wrong day on receipts, paidAt and late-interest accrual.
- **Convention adopted:** the economic date IS the posting date — the
  pattern `bocw-cess` and `statutory-payment` already used
  (`entryDate: paymentDate`). A date inside a locked period now fails
  loudly via `postJournalEntry`'s existing lock check instead of
  silently re-dating the entry to today.
- **Changes:** `entryDate?: Date` opt on all five payment posters
  (`postSupplierPayment`, `postMaterialSalePayment`,
  `postDepositReceived`, `postPaymentReceived`,
  `postLateInterestReceived`); every call site passes the _row's_
  `payment.paymentDate` so row and entry can never drift.
  `paymentDate?: Date` added to `recordDeposit`, `recordPayment`,
  `recordSchedulePayment` (trailing `opts` param — backward
  compatible); `paidAt` and `computeLateInterest({asOf})` follow it,
  so a backdated instalment stops accruing interest on its real date.
  `depositDate` marks first-deposit at the real date. Future-date
  guard (>today+1 → 400) on every path. `paymentSchema`,
  `depositSchema`, the schedule-pay route and `/api/sales/[id]` accept
  `paymentDate`.
- **Live-verified on scratch:** deposit backdated 2026-11-15 →
  AssetSalePayment 11-15 AND JLE entryDate 11-15 (same row); supplier
  payment 2026-11-10 → both dates 11-10 (was split before); 2027 →
  400 everywhere; yesterday backdates post correctly.
- Verified: services + web tsc clean, eslint clean, touched suites
  green (21 tests), ledger updated.

### Round — RERA escrow certificate and cumulative cap (Nov 21)

- **Finding:** the withdrawal path accepted a record with only signatory
  names and a ledger-balance guard. `certificateUrl` was optional, and no
  guard limited cumulative withdrawals to the maximum certified on the
  current progress certificate. The project UI's "eligible up to certified
  cost" wording was not backed by the posting service.
- **Control:** new withdrawals now require an HTTPS certificate link and a
  CA-entered cumulative limit from that certificate. The service sums prior
  POSTED withdrawals and rejects a new total above the limit; it continues
  to enforce the designated-account ledger balance. It does not calculate
  state-specific Form-3 limits; the CA remains responsible for the source
  value. Legacy rows remain readable with a null cap.
- **Workflow:** the project page shows the prior posted total, the cap and
  certificate link; recording and void actions are shown only to users with
  `finance.manage`; certificate URLs are not serialized to other project
  viewers. Construction spend is labeled as context rather than certified
  eligibility. The 70% figure is now a cumulative designated-account deposit
  target, not a false minimum-balance warning after a lawful withdrawal.
- **Evidence:** official source — RERA Act s.4(2)(l)(D), India Code:
  https://www.indiacode.nic.in/indiacode/bitstream/123456789/2158/1/A201616.pdf.
  Regression cases added for a missing certificate and an exceeded
  cumulative cap. Prisma client generated; additive migration applied only
  to `nirman_inventory_test`. Services/web typechecks passed. Coverage
  ledger: 99 proven, 1 manual-only, 0 unverified and 0 drift. ESLint exited
  0 with the existing `no-html-link-for-pages` path warning.
- **Not run:** the escrow integration test resets the whole
  `nirman_inventory_test` schema between cases, so it was not run in this
  shared worktree without explicit approval. No authenticated browser walk
  was available; no production DB or external notification was touched.

### Round — RERA Section 13 sale collection gate (Nov 21)

- **Finding:** the 10% guard covered initial booking and `recordDeposit`, but
  the scheduled-payment service omitted it. Also, `recordDeposit` used
  `depositAmount` rather than all accepted sale payments, so scheduled
  installments could combine with a direct deposit to exceed the cap. An ATS/BBA
  date alone also lifted the cap, despite Section 13 requiring a written,
  registered agreement.
- **Control:** initial, direct-deposit and scheduled-installment collections
  now share the 10% limit until the ATS/BBA registration number, date and
  uploaded agreement are present. Cumulative principal counts pending cheques
  until they are voided or bounced, excludes interest, and reconciles against
  existing payment rows plus legacy `depositAmount`. A first schedule payment
  now reserves the unit and moves the sale out of `PENDING`, matching the
  direct-deposit path. The desktop deposit form also submits the actual receipt
  date, defaults it to today and allows backdating for collections keyed later.
- **Evidence:** India Code, RERA Act Section 13:
  https://www.indiacode.nic.in/indiacode/bitstream/123456789/2158/1/A201616.pdf.
  Added pure policy tests and an integration regression for scheduled +
  direct-payment accumulation and first-payment reservation. Typechecks,
  targeted lint, policy tests and `git diff --check` passed.
- **Residual:** existing sales with only ATS/BBA dates remain subject to the
  cap until their reference and document are recorded. The app checks that
  evidence fields exist; a person must verify the uploaded document is
  actually registered. The destructive service integration suite was not run
  because its setup resets the shared test database. No DB writes or
  authenticated browser walkthrough were performed.

### Round — Sales Manager overdue follow-up

- **Finding:** the sales table marked overdue installments but had no overdue
  filter, and its timestamp comparison could flag an installment due today or
  already waived. The board counted only `DUE` statuses, missing past-due
  `PENDING` and `PARTIAL` installments. The table's reminder button also POSTed
  directly, bypassing the board's preview and confirmation before real customer
  messages were sent.
- **Change:** overdue status now uses calendar dates consistently across the
  table, filter and board; paid, waived and cancelled items are excluded. Both
  reminder actions use one preview-then-confirm flow, are limited to sales
  managers and are disabled while a sweep is in progress.
- **Evidence:** added calendar-day and settled/waived regression cases.
  Web typecheck, targeted ESLint, 14 sale-dues tests and `git diff --check`
  passed. No reminder POST or database write was performed.
- **Not run:** authenticated browser walkthrough unavailable; responsive and
  accessibility behavior still needs live verification.

## 2026-11-26 — Pilot-readiness structure: module scoping, feedback loop, commit hygiene

- **Trigger:** owner direction — first customers hit bugs, weak performance
  and impractical logic; platform must be learnable and self-manageable.
- **Shipped this round:**
  - Per-company optional module scoping (rbac `withoutDisabledModules`,
    `Company.disabledModules`, Settings → Modules owner UI, business-type
    presets at creation). Verified live end-to-end (permission drop, API
    403, restore). 7 unit tests in `apps/web/src/lib/module-scoping.test.ts`.
  - Feedback notifications: FEEDBACK_SUBMITTED event type through the
    existing event bus — bell + push to OWNER/ADMIN/DEVELOPER. Verified
    live: bell row created with category-aware copy and inbox link.
  - Module-aware home setup checklist linking to the bulk-import surface.
  - Repo hygiene: full worktree committed + pushed (285 files); fixed
    `.gitignore` `audit/` → `/audit/` (was ignoring source directories and
    breaking lint-staged); fixed built-units `window.location` lint
    warnings — the buttons now navigate to the actual sale detail.
- **Performance measurement honestly bounded:** dev-server warm timings
  only (APIs 34–100ms, pages 350–780ms, bell 30–80ms). No production
  measurement — SSH to nirman-vps timed out; production ErrorLog mining
  blocked for the same reason. Customer-reported performance issues
  remain unverified against production.
- **Verification:** services + web typecheck clean, eslint clean, 33
  notification/feedback service tests green, 7 module-scoping tests green,
  live API verification on scratch DB for every behaviour. AUTH_BYPASS
  restored false after each live check.
- **Residual / owner-pending:** production ErrorLog + Feedback mining
  (needs SSH); customer WhatsApp reports should move into the feedback
  inbox now that it notifies; VPS password rotation still pending.

## 2026-11-26 (later) — Outward-face audit: documents that leave the building

- **Framing:** internal bugs embarrass; document bugs damage the brand —
  invoices, demand notices and receipts are what customers show THEIR customers.
- **Material-sale invoice:** GST lump sum → CGST/SGST/IGST breakup via the
  same splitGst derivation as GSTR-1 (document and return now agree);
  place of supply shown when derivable from buyer GSTIN, never fabricated;
  title "Tax Invoice" vs "Bill of Supply" by whether GST is charged;
  contradictory "prices inclusive of GST" term corrected to exclusive.
  Both tax paths verified live on rendered documents.
- **Demand notice:** "2th installment" ordinal bug fixed (12-case verified);
  bank section could never show real details (no Company bank fields
  existed) while promising "the following bank account" — added
  bankName/bankAccountNumber/bankIfsc to Company (migration applied to all
  3 DBs), owner-validated IFSC via shared schema, settings UI beside UPI,
  conditional real details on the notice with honest fallback copy.
  Verified live: HDFC details render on the document.
- **Deferred honestly:** asset-sale GST breakup needs Project.stateCode
  capture — decision item on the launch board. Buyer-GSTIN derivation
  can't work for unregistered property buyers, and guessing prints wrong
  tax splits on legal documents.
- **Infra note:** dev server restart needed after schema changes (stale
  globalThis prisma client) — cost one verification cycle; restarted with
  fresh client.

## 2026-11-26 (outward-face, cont.) — Customer portal money math

- **Defect:** the buyer portal computed `balanceDue = price + GST − paid`
  without netting buyer-withheld TDS u/s 194-IA, while every office
  document (receipt, statement, sale print) nets it. A buyer who deducted
  the 1% saw a larger due on their own portal than on the receipts the
  office handed them — a contradiction on the surface buyers judge by.
- **Fix:** portal API now nets `tdsAmount`, includes it in payment
  progress, and returns it; the detail view explains "after crediting TDS
  u/s 194-IA … (in your Form 26AS)". Portal, receipts and statements now
  show the same number for the same sale.
- **Verified:** web typecheck clean; office-side rules unchanged.

## 2026-11-26 (outward-face, cont.) — WhatsApp reminder copy

- **Checked & cleared:** the overdue-reminder coverage question — the
  send-reminders route queries PENDING items as the advance-warning path;
  overdue DUE/PARTIAL items are covered by the crm.ts due-flip +
  dueReminderCandidates pipeline with UPI tap-to-pay links. No gap.
- **Defect fixed:** customer-facing reminders said "Sale x4k9z2" (raw
  database-id suffix when no deed number yet) with enum "SALE payment"
  and staff-phrasing "please process before the due date". Customers
  don't process payments — they pay them. Now: booking number, human
  type labels ("installment payment", …), recipient phrasing, and
  "Please ignore if already paid" — the line that prevents angry replies
  when a payment is already in transit.

## 2026-11-26 (outward-face, cont.) — "How much has this customer paid" — one rule everywhere

- **Defect (the worst kind):** three different answers to the most
  important number in the business. The canonical sale-dues library
  counted a BOUNCED cheque as paid (only VOID excluded) — the office
  under-chased real money. The printed receipt excluded VOID+BOUNCED.
  The buyer portal excluded VOID+BOUNCED+PENDING. Same sale, three
  numbers, depending where you looked.
- **Unified rule (standard Indian office practice):** VOID never counts;
  BOUNCED never counts (money never arrived — buyer still owes); PENDING
  counts (instrument in hand — receipts are issued on receipt and the
  buyer reasonably considers it paid; chase resumes only if it bounces).
  Applied to sale-dues.ts (canonical), the portal, and verified the
  receipt already matched.
- **Receipt disclosure:** a pending-cheque receipt now prints "subject to
  realisation" — the standard caveat on a legal acknowledgment — and a
  bounced one prints "(cheque dishonoured)".
- **Regression tests:** 3 new cases (bounced never counts, pending counts,
  dues stay high when the only payment bounced) — 17/17 green.

## 2026-11-26 (outward-face, cont.) — Sale statement joins the unified rule

- **Fourth variant found:** the sale statement excluded pending cheques
  (strict rule) AND computed balance differently depending on whether a
  payment schedule exists — the schedule branch never netted TDS. Same
  sale, different balance, depending on a data-shape accident.
- **Fixed:** unified payment rule (VOID/BOUNCED never count, pending
  counts), TDS netted in both branches, and a "TDS credit (Form 26AS)"
  line in the summary so the document explains itself — the same
  disclosure the receipt carries.
- **Deferred judgment:** bounced payments don't appear in the statement
  history at all (buyer can't see why a balance went back up). Showing
  them marked "dishonoured" is arguably better but is a layout decision,
  not a numeric defect — parked.

## 2026-11-26 (outward-face, cont.) — Allotment letter

- **Checked & mostly cleared:** terms are well-drafted — honestly
  subordinate to the BBA, no title-transfer overclaim, RERA-subject
  cancellation. Payment schedule renders with milestone/due-date
  variants. GST lump-sum display is the known deferred Project.stateCode
  item, not a new finding.
- **Defect fixed:** the opening sentence unconditionally claimed
  "payment of the booking deposit received on <date>" even when no
  deposit exists (only the amount was conditional, not the claim) — a
  false statement on a legal document. Now the whole deposit clause is
  conditional; no-deposit allotments say "pursuant to your booking on
  <sale date>".
- **Flagged question (not changed):** the area row is labeled "Super
  Built-up Area" — pre-RERA terminology. RERA sale documents must
  disclose carpet area, and the unit `area` field's semantics are
  undefined. Needs a product decision (capture carpet vs built-up
  distinctly) — belongs beside the stateCode decision on the board.

## 2026-11-26 (outward-face, cont.) — Pattern sweep across all remaining print documents

- **Method:** scanned every remaining print document for the defect
  patterns established in the deep reviews, instead of reading each
  end-to-end — cheap and high-yield.
- **Ordinal bug class (2 more documents):** employment agreement and
  offer letter both print "on the 7th day of each month" — payDay 1/2/3
  rendered "1th/2th/3th" on legal employment documents. Shared
  `ordinal()` now lives in lib/utils (demand notice refactored onto it).
- **Payment-rule variants 4 & 5:** sale-invoice and material-sale-receipt
  used the strictest rule — pending cheques never counted. A customer
  holding a receipt (which counts the cheque) against an invoice (which
  doesn't) sees two different "paid" figures for the same sale. Both now
  on the unified rule: VOID/BOUNCED never count, pending counts.
- **Supplier-invoice print:** no chequeStatus handling — but consistent
  with office-side AP math which also ignores it (internally coherent).
  The deeper question — what happens to supplier-payment math when an
  outbound cheque bounces — remains the parked office-side item.
- **Clean:** escrow statement already handles cheque statuses.

## 2026-11-26 (outward-face, cont.) — Public properties page — mostly clean

- **Checked & cleared:** per-company gating (unlisted companies 404),
  RERA number shown per project when present, enquiry API validates
  server-side, resolves the unit's project itself rather than trusting
  the client, dedupes repeat enquiries within 24h, honeypot-aware.
- **Defect fixed:** the honeypot was inert — the server checked a
  `website` field the form never rendered, so no bot could ever trigger
  it. The trap input now exists (off-screen, tabindex -1) and rides the
  payload. Bots filling it get a pretend-success and no lead is created.
- **Flagged, not changed:** asking price displays without GST disclosure
  (ex/incl ambiguous to a buyer) — same family as the carpet-area
  question; both are data-semantics decisions for the board.

## 2026-11-30 — Real-user browser walkthrough (mobile surface)

- **Method:** live browser, signed in as owner on scratch DB, real clicks
  and writes — not code reading.
- **Black screen solved first:** Turbopack cache desync — `.next` wipe +
  restart. Dev-environment artifact, but noted: a stalled app shows pure
  blackness with zero error UI (gap worth a fallback).
- **Proven working end-to-end:** sign-in, orbit home, instant stock
  search, material detail math (locations sum, moving-avg value — all
  consistent), Adjust Stock write (130→140 verified in UI _and_ ledger),
  low-stock → Raise indent journey (pre-filled, project picker, success
  screen), feedback loop (screenshot upload + row + toast, verified in
  DB), auto-approve design confirmed intentional role-aware RBAC.
- **Retracted during testing:** the "silent zero-submit" I first reported
  was my own coordinate-click missing the button — pressing the real
  control fires "Quantity must be greater than 0" correctly. Lesson
  recorded: ref-presses, not coordinates, before claiming defects.
- **Real defect fixed:** notifications inbox hard-capped at `take: 100`
  with no pagination, yet labeled the slice "100 total · 100 unread"
  while the bell showed 535 — the count copy lied and older notifications
  were unreachable. Header now honest: "Latest 100 · N unread" with the
  true count (verified live: matches the bell exactly). Pagination/
  load-more remains a follow-up — items past 100 are still unreachable.
- **Open questions parked:** hub vs stock-page valuation scopes
  (₹171.53Cr vs ₹108.35Cr — same formula, different scope; needs scope
  verification); "Pre-filled from last time" chip appears post-submit
  (timing oddity); orbit bottom nodes (Vehicles/Customers) obscured by
  the bottom nav at short viewport heights.

## 2026-11-30 (walkthrough, cont.) — Approvals queue count honesty

- **Defect:** every section of the approvals queue hard-caps at `take: 20`
  and the headers counted the loaded slice — "Purchase Orders (20)" while
  28 drafts actually wait. Items past the cap are invisible with no
  pagination, and the owner can't tell 20 from 200. Same defect class as
  the notifications inbox, but operationally worse: these are approvals,
  not history.
- **Fix:** server component now computes true per-type totals via
  `actionableApprovalCounts` (built for badge === queue consistency —
  same scope/status/self-exclusion filters by construction) and headers
  render "20 of 28" when the total exceeds the visible slice.
- **Verified live:** browser renders "Purchase Orders (20 of 28)" —
  matches the 28 DRAFT POs in the database exactly.
- **Also disproven during investigation:** the briefing-vs-queue count
  mismatch suspicion — the empty /api/approvals response was a
  bypass-vs-real-session artifact; through a real session the API agrees
  with the briefing exactly (28 PO, 8 indents).

## 2026-11-30 (walkthrough, cont.) — Mobile payment reminders fired without confirmation

- **Defect (found by clicking it):** the mobile collections "Send payment
  reminders" button POSTed directly to `/api/sales/send-reminders` — one
  tap fired real customer-facing WhatsApp/Email messages with no preview,
  no confirmation, no undo. The desktop surfaces were fixed to
  preview-and-confirm earlier; the mobile surface was missed. Pressing it
  during the audit sent 5 rent reminders instantly (dev stub — no real
  customers reached).
- **Fix:** mobile now mirrors the desktop flow exactly — GET preview →
  confirm dialog with real customer names, amounts, and explicit "Real
  WhatsApp/Email messages go out" warning → POST only on confirmation.
  Also handles the nothing-to-remind case.
- **Verified live:** dialog rendered "Send 5 customer reminders? · 5 rent
  reminders — ₹1.99L overdue (Manoj Naidu, Rohit Reddy, Ajay Shah, Amit
  Rao, Prakash Kulkarni)" with Cancel/Send; Cancel fired nothing.

## 2026-11-30 (walkthrough, cont.) — RERA cap error copy

- **Found by exercising the collection flow:** recording a payment on a
  sale whose collections already exceed the RERA Section 13 10% cap
  (no registered ATS/BBA) is correctly rejected server-side — the legal
  control works. But the rejection read "cap 5200000.00, would reach
  10500000.00" — raw database numbers a collections agent can't parse.
- **Fix:** both copies (sale.ts, crm.ts) now use the shared `inr()`
  Indian-grouping formatter — "cap ₹52,00,000, this payment would take
  collections to ₹1,05,00,000". `inr()` exported from collections.ts.
- **Verified live:** toast in browser renders the formatted copy.
  1938/1938 service tests pass.
- **Behavior verified correct along the way:** overpayment rejected
  ("Amount exceeds balance of ₹4.16Cr"), zero rejected ("Enter a valid
  amount"), amount field pre-fills the full balance for fast settlement
  entry, and rejection errors reach the user as toasts — no silent
  failures in the money path.

## 2026-11-30 (walkthrough, cont.) — Photo upload freeze (customer-reported)

- **The report:** real feedback in the inbox — "The GRN page freezes when
  I attach a photo from my phone" (2026-11-30).
- **Root cause:** photos uploaded RAW to /api/uploads — no compression
  anywhere in the entire codebase. A phone camera produces 3–10MB JPEGs;
  on construction-site connectivity that upload takes minutes or stalls
  with zero progress feedback — indistinguishable from a freeze. No
  upload timeout either, so a stalled connection could hang forever.
  Every field surface shared the defect: GRN receive, DPR, transfers,
  gate passes, safety incidents, hazards, finance.
- **Fix:** shared `compressPhoto()` in lib — downscales to 1600px and
  re-encodes JPEG q0.82 (typically 200–500KB, a 10–20x reduction),
  wired into both mobile proof-capture paths AND the shared
  photo-uploader used by safety/finance/listings. Compression runs
  before the offline queue stores the blob, so retries upload the small
  version too. Added a 90s hard timeout — a stalled connection now
  errors out instead of hanging the form forever.
- **Verified:** compression mechanism proven in-browser (4000×3000 photo
  → 1600×1200, significant size cut); typecheck clean; putPendingPhoto
  accepts Blob. Graceful fallback to original file when compression
  unsupported or gainless.
- **Design credit where due:** the photo-uploader already had offline
  IDB queueing with reconnect retry — only compression was missing.

## 2026-11-30 (print visual verification) — Allotment letter contradicted the receipt

- **First-ever visual print verification** (all prior proof was
  string-level). Rendered a real ₹1.81Cr payment receipt: layout,
  TDS disclosure, progress bar, amount-in-words all correct.
- **Defect found by holding two documents side by side:** the allotment
  letter (`/print/sale-invoice`) showed Balance Due **₹1.81Cr** while the
  payment receipt for the SAME sale showed **₹1.77Cr** — the letter
  never netted buyer TDS (₹3.62L). Exactly the cross-document money
  contradiction this audit exists to eliminate.
- **Also fixed on the same document:** voided/bounced payments printed
  as bare rows indistinguishable from real money — now struck through
  and annotated "cancelled/dishonoured — not counted", pending cheques
  marked "subject to realisation". And `sale.notes` (internal office
  annotation, printed on no other customer document) no longer leaks
  onto the buyer's letter — seed text "Mega bulk sale 7" was visibly
  rendering on the printed document.
- **Verified live:** document now reads Total Paid ₹1.81Cr · Less TDS
  −₹3.62L · Balance Due ₹1.77Cr — exact agreement with the receipt.
- **Verified correct along the way:** receipt cross-company isolation
  (a Nirman Realty receipt correctly 404s in the My Company session),
  unit price math (2,197 sqft @ ₹16.5K = ₹3.62Cr), amount-in-words.

## 2026-11-30 (print verification, cont.) — Demand notice self-contradiction + full visual pass

- **Defect:** the payment-instructions boilerplate read "Please remit the
  balance due on or before the due date" — on a notice 609 days PAST the
  due date, and referencing the wrong amount (₹30L balance vs the
  ₹35.33L total incl. interest the document itself demands and the UPI
  QR already encoded). The instruction contradicted the document's own
  numbers twice in one line.
- **Fix:** conditional copy — overdue notices now read "Please remit the
  total payable of ₹35.33L (including accrued interest) immediately".
  Pre-due reminders keep the original correct phrasing.
- **Visual pass otherwise strong:** late-interest math verified correct
  (₹30L @ 10.65% × 609/365 = ₹5.33L), escalation design is graduated
  (amber explanation → red final-notice), QR block renders crisply with
  correct amount + readable UPI ID fallback text, bank details from the
  earlier fix render in place. Document number series DMN-SAL-…-04 is
  traceable. Verified live.

## 2026-11-30 (print verification, cont.) — B2C material sales mis-filed as IGST

- **Defect:** every material sale to an unregistered buyer (no GSTIN —
  walk-in cash customers, the trader's most common transaction) printed
  and reported IGST. Real-world counter sales are intra-state: goods
  handed over at the seller's premises terminate delivery in the
  company's own state (IGST Act s10(1)(a)). No Indian building-material
  shop charges IGST on a walk-in cash sale.
- **Verified live before/after:** the same invoice went from "IGST ₹90"
  to "CGST ₹45 + SGST ₹45" once the company GSTIN was present.
- **Fix (follows Round 114's established override architecture):**
  material-sale paths pass the company's own state code as
  `partyStateCode` when the customer has no GSTIN — in GSTR-1/3B
  (gst-reports.ts) and the print invoice. Registered buyers keep exact
  GSTIN comparison; genuine interstate B2C delivery remains a capture
  gap (minority case for building materials).
- **Statement + sale-statement pass:** the buyer's Statement of Account
  already agreed exactly with receipt and allotment letter
  (₹1.81Cr paid − ₹3.62L TDS = ₹1.77Cr balance, amount-in-words to the
  rupee). The three money documents now reconcile with each other.

## Training-video pass (2026-11-30, continued)

Recording infrastructure: `scripts/record-training.mjs` — Playwright video capture
of role-based workflows (real phone+password login, click-pulse overlay, mp4
transcode for phone playback). Output: `~/Downloads/nirman-training-videos/`
with a README index mapping each video to role/workflow/platform.

Desktop-first-pass evidence (the previously untested surface):

- Desktop owner briefing renders rich and correct — cash position, receivables,
  payables, project profitability with per-project margins. No layout breakage.
- Auth surface verified honestly strict: failed logins count down toward lockout
  with clear copy ("4 attempts remaining before lockout"). Positive verification.
- `/procurement/purchase-orders` is not a route — the PO desk lives at
  `/purchase-orders`. (Recorder defect, not a product defect; corrected.)
- Mobile `/m/sales` serves in ~1s under warm compile — two earlier 45s goto
  timeouts were transient dev-compile pressure, not a product performance defect.

Finance-login anomaly resolved: not a defect. demo-login reset raced in early
recorder prep; phone-password endpoint verified working directly. Recordings
also revealed the correct desktop routes: PO desk is /purchase-orders, sales
desk is /sales (guessed nested paths 404 — recorder defects, since corrected).
Note: demo-reset passwords carry mustChangePassword, so freshly-reset personas
land on /change-password on first login — visible in recordings only if the
reset is recent; harmless in demo data.

## Orbit-nav collision — measured, fix deferred for proper iteration

Confirmed with Playwright measurement (390×844 viewport): the mobile home
document is exactly viewport-fit (`scrollHeight === clientHeight`, not
scrollable), so the bottom-arc chips (Vehicles, Customers) have their labels
permanently clipped under the fixed bottom nav chrome — no scroll reveals
them. The label system already has above/below + row-stepping collision
avoidance (`layoutOrbitLabels`); what's missing is chrome-clearance in the
ring geometry. Correct fix direction: bottom-inset the ring container by the
nav height (and let the page scroll if needed) or reduce RING_RY / raise
CENTER_Y — needs visual iteration, not a blind tweak. Secondary observation:
count badges cap at 99 with no "+" indicator ("99" reads as exact).

## Notification noise — investigated, honestly not a defect

7,461 in-app notifications / 26 users in scratch DB looks alarming but is a
test-activity artifact. The infrastructure is well-designed: creator exclusion
(`excludeIds`), role-based audience resolution, explicit recipient overrides,
dedupe windows for re-firing conditions, user preferences model, surface-aware
links. Gate-pass lifecycle dominates volume (58%) by design — material leaving
site is the highest-theft-risk event in construction.

## Ramesh Guard phone gap — seed artifact, not a validation defect

Employee account creation (`employee-account.ts`) is phone-centric with
normalized-phone enforcement and conflict checks. The seed user lacks a phone
because seed scripts bypass the real flow. No product gap.

## Print PDF verification (page.pdf ground truth) — passed

Generated actual A4 PDFs and inspected visually:

- **Sale invoice (plot)**: digits ₹5.20Cr = words "Five Crore Twenty Lakh" exact;
  TDS -₹5.20L (statutory 1%); balance ₹4.11Cr reconciles to the rupee.
- **Statement of account**: same sale, same figures — documents agree; balance-in-words
  "Four Crore Ten Lakh Eighty Thousand" exact; UPI QR block renders with remark;
  legally careful footnote (SBI MCLR + 2% disclosure, "true to the seller's books").
- **Material-sale tax invoice**: Place of Supply Maharashtra (27) prints; CGST ₹45 +
  SGST ₹45 — the B2C counter-sale fix verified in the actual print artifact;
  words exact.
- Demand-notice route 404s on a sale id — correct behavior (needs its own id type);
  content verified live in the earlier pass.

Residual risk: multi-page stress unverified — test entities fit one page each;
a 20-line invoice or 15-row payment history could still break layout. Needs a
content-rich fixture to prove.

## Desktop write-path verification + rate limiting + sale lifecycle truths

- **Rate limiting verified working**: a 16-surface rapid sweep triggered 429s on
  sub-resources; normal-paced recording sessions never hit one. Protection is
  present and correctly tuned for human use.
- **Sale lifecycle truth verified in the UI**: pre-completion customer money is
  a _deposit_ — "Recorded as liability. Revenue not yet recognized" — and the
  Record Payment path unlocks only post-registry. The deposit dialog states the
  canonical money rule inline ("Sale price + GST − buyer TDS − recorded
  principal") and explains the RERA cap with the exact remedy: "the 10%
  pre-agreement cap leaves ₹X; record the ATS/BBA number, date and agreement
  to collect above it." Compliance guidance at the point of entry — exemplary.
- Sale detail tracks compliance documents (ATS/BBA/Registry upload state) and
  TDS. Zero registered sales exist in scratch data — the post-completion
  payment path is structurally untestable locally; needs either a demo fixture
  or production evidence.
- Desktop surfaces swept clean of console errors except the rate-limit 429s:
  /, /sales, /purchase-orders, /stock, /transfers, /hr, /customers, /suppliers,
  /gate-passes, /material-sales, /dprs, /units, /equipment, /vehicles,
  /work-orders, /expense-claims.

## Deposit write-path verified end-to-end (desktop)

₹1,00,000 BANK_TRANSFER deposit written and verified in the database via the
Record Deposit flow — dialog renders canonical money rule, cap explanation,
TDS disclosure; submit transitions correctly. Automation lesson worth noting:
nested dialogs (deposit atop sale-detail) require topmost-dialog scoping —
identical button labels in both layers.
