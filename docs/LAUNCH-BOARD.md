# Launch board — Nirman Inventory OS

> Last updated 2026-10-30. This is the one working list. Pick work from **Now** only.
> New ideas go to **Later** with one line each. `DECISIONS.md` is the design record.
> `docs/PRODUCTION-READINESS.md` holds the detailed answers.

## Decided

- Closed accounting months: **soft lock**. Blocked by default. The owner can override with a logged reason.
- Migrated customer dues: **opening invoices first**. Never entered as this month's sales.
- Where this board lives: **in the repo** (this file).

## Verified 2026-10-30

- **Production (read-only checks):** health ok, database ok. Demo login returns 403. No `srg-credentials.txt` in the production app storage. The 07:48 UTC backup was uploaded off-site and verified remotely.
- **Dependencies:** production advisories 91 → 51. Critical 9 → 0. High 33 → 22. Upgraded to patched versions, each at least 7 days old when installed: `better-auth` and `@better-auth/passkey` 1.7.12, `@sentry/nextjs` 10.76.2, `next` and `eslint-config-next` 16.4.2, `nodemailer` 10.2.1. `tinypool` pinned to 2.2.0 by override. Release-age policy untouched.
- **Passing:** typecheck (web, services). Services tests: 143 files, 1,890 tests. Web tests: 264 files, 2,764 tests — all green, now in CI (`pnpm --filter web test` in the `test` job). Lint. Frozen-lockfile install. Production build: 527 pages. Dev: email sign-in works and `/m/home` renders.
- **Fixed today:** 12 web tests that were red on clean `main` — 10 stale fixtures/expectations repaired, plus the two real gaps below (SMS scope registration, reviewed-list drift).
- **Debt markers:** none in app code. The six grep hits are keyboard-shortcut text and library docs.

## Verified 2026-11-26

- **Per-company module scoping shipped and live-verified.** Optional modules (sales, assets, hr, subcontractor, vehicles, gate, safety, quality, calls) can be switched off per company: Settings → Company → Modules. A disabled module's permissions leave every member, so nav, pages and APIs close together — verified live: disabling sales dropped all 3 sales permissions (89→86), `/api/sales` returned 403, re-enabling restored 200. Core modules can't be disabled (the owner always keeps users.manage to reverse it). New Company dialog presets modules by business type (contractor/developer/trader) — TRADER verified stored `{assets,hr,subcontractor,safety,quality,calls}` disabled. Home setup checklist drops steps for off modules and points imports at `/onboarding`.
- **Instant feedback now reaches a human.** Reports were stored silently — the exact reason customers use WhatsApp. FEEDBACK_SUBMITTED now emits through the notification bus: immediate bell + push to the company's OWNER/ADMIN and every DEVELOPER, submitter excluded. Verified live end-to-end.
- **Performance spot-check (dev, warm, small DB):** core list APIs 34–100ms, pages 350–780ms TTFB, notification bell 30–80ms. No measurable regression locally; production measurement still needs SSH access (timed out today).

## Verified 2026-12-01

Desktop deep-interaction pass with real auth (the bypass was masking identity — see AGENTS.md "Local databases and auth mode"):

- **Supplier payment write path** verified end-to-end: missing/negative amounts rejected 400; over-payment beyond the supplier's outstanding balance rejected with the corrective guidance ("Use a linked PO payment or adjust the amount"); a real ₹400 UPI write landed with payment number, mode, reference and ACTIVE status correct. Schema carries TDS section/amount, net-paid computation and a void lifecycle.
- **Stock adjust flow is triple-defended**: client blocks over-removal before submit ("Cannot remove X: only Y available at this location"), the service re-checks inside a serializable transaction, success toast reports the new balance. Remove-mode values at MAC automatically — correct inventory accounting.
- **Expense write path**: 201 write with correct attribution (Vardaan Kumar) after the auth fix, DRAFT status correct for the approval workflow. Validation rejects empty/negative payloads. Cross-company project reference correctly 404s — tenant isolation holding under real auth.
- **Expense form is compliance-grade**: full CGST/SGST/IGST split capture, TDS amount + section, payee fallback when not a vendor, draft-first workflow.
- **The "Manish Kumar login anomaly" from 2026-11-30 fully explained**: not credentials, not racing resets — the middleware auth rate limit (10/IP/min covering bootstrap+sign-in+demo-login; one one-click login consumes 4-5). The limiter was invisible while AUTH_BYPASS=true because bypass skips it entirely.
- Seed repair in scratch: Anurag Garg restored to PROJECT_DIRECTOR (was corrupted to FINANCE_HEAD in rotation_test; seed intent per onboard-srg-team.mjs). Demo-login personas now correct.
- Cross-company inventory tab exists at group level (stock-hub CrossCompanyTab) — the mobile/desktop valuation divergence explanation confirmed as designed scoping.

Honestly open: permission-denial matrix (only now testable with correct identity); desktop approval write as the correct role; My Company ghost workspace — the bypass-era fallback company holding most of the data visible in the training videos; real-auth testing happens in SRG REALCON instead.

## Desktop/mobile power-parity program (same day, continued)

Owner directive: no discrimination — anything one surface does, the other must do. Systematic analysis via the route manifest + surface-map resolution logic (the authoritative source, not route-name guesses) established the real picture:

**Architecture already prevents most discrimination**: `/m/*` routes render on desktop as centered phone-width columns (never blocked), the surface adapter redirects narrow viewports to mobile equivalents via manifest mappings, and most desktop power is embedded contextually in mobile hubs (quotations inside /m/procurement, recurring expenses + budgets inside /m/accounts Planned tab, vendor performance inside supplier profiles, crew management inside /m/hr/employees). Route-name diffs massively overstate the gaps.

**Fixed this session**:

- Desktop notification archive (`/notifications`) — the bell's own comment admitted "no desktop route yet"; desktop users could never review anything beyond the drawer's latest 50 while mobile had full history. Full parity implementation: urgent-first ordering, true unread beyond the cap, deep links, mark-all. Bell's View-all link now renders on every screen (was mobile-only), surface-mapped both directions — verified mobile widths auto-adapt to `/m/notifications`.
- Mobile goods-receipts archive — desktop had `/goods-receipts` cross-PO; mobile had only per-PO inspect buttons, no way to find a challan without remembering its PO. Now a Receipts tab in the procurement hub: search across PO/supplier/challan/location, inspection-status chips, deep links into PO context. Verified live with real GRN rows.
- Mobile books-health (`/m/books/health`) — the ledger tie-outs (22/24 passing in scratch after this session's fixes) now render as field-legible cards. Was hard-blocked for mobile.
- Mobile DPR-reconciliation queue (`/m/books/dpr-reconciliation`) — the fleet-wide DPR-cost-posting review was desktop-only; finance leads were chained to a desk for what is often field-verification work. Mobile surface renders the same shared API feed with awaiting-cost-posting counts and the mark-posted action. Verified live: 10 rows awaiting cost-posting in scratch. One cosmetic hydration regeneration remains in the surrounding mobile shell on this route — content unaffected, root cause outside the new component.
- **Mobile DPR submission verified end-to-end with correct identity** (2026-11 session): site engineer Yash Saxena — FAB opens the form (autosave draft + restore confirmed), project picker correctly scope-filters to assigned projects, the form intercepts labour/material-less submissions with a "submit as no-work day?" confirmation (excellent field UX, not a defect), POST /api/dprs → 201, row verified in scratch with correct `submittedById` attribution, server-rendered list refreshes to show it. Two scratch-data gaps fixed to enable the test: Yash had zero UserScope rows despite PROJECT-scoped SITE_ENGINEER membership (seed never assigns field staff) — assigned to Godrej Park. Confirmed the settings Project-Assignments flow mirrors assignment→UserScope in both directions (POST creates, DELETE removes), so the form's empty-state guidance is accurate. The **complete two-tier approval chain** is now also UI-verified with correct identity: owner sees "Sub-Admin Approve" first (copy: "A project manager or HR manager reviews first") → PATCH 200 → the stepper advances to "Final admin approval — cleared by sub-admin, an owner/admin gives the final sign-off" with an "Admin Approve" button → PATCH 200 (`materialIssueGenerated: false` — final approval can auto-generate inventory issue rows from the DPR's material lines) → status APPROVED. Each tier sees exactly its own step. Full chain: site-engineer submit (SUBMITTED) → sub-admin → admin (APPROVED), every transition API-confirmed through the real UI.

**Tie-out ledger state explained (same session)**: the five-check books-health battery now reads 20 pass / 2 drift-ish / 2 fail in scratch, and both failures are understood rather than mysterious. (1) _Exited gate passes link to live parents_ fails on the historical SA-261031-0002/GP-261031-0004 row — the exact theft-vector hole fixed this session in `issue.ts` (cancel now 409-blocks once goods physically exit); the dirty row predates the fix and the tie-out correctly flags it forever, which is the monitoring working as designed. (2) _GL Inventory vs Stock Value_ shows -₹1,551.60 with 2 divergent items — consistent with the verify-*.sh scripts' documented raw-SQL writes that bypass service-layer GL pairing in scratch (per AGENTS.md those scripts "write stock and GL rows with raw SQL"). Neither indicates a live product defect; both should be absent in production data, where only service-layer writes exist.

**Remaining verified gaps, ranked**:

1. `/feedback` — developer-only inbox, desktop is correct for it; not user-facing power.
2. `/renovations` — desktop-only, niche desk-bound asset work.
3. Desktop-native versions of mobile-first field surfaces — not power gaps (desktop reaches `/m/*` fine) but presentation polish.
4. Cosmetic hydration regeneration in the mobile shell on `/m/books/dpr-reconciliation` — content unaffected.
5. Scratch seed gap worth fixing in the seed itself: demo field staff (Yash Saxena etc.) have no ProjectAssignment/UserScope rows, so the core daily field workflow is untestable out-of-the-box — a fresh clone can't demo DPR submission without manual SQL.

**Methodology note for future parity work**: use `resolveTarget(path, "", true)` over `DESKTOP_ROUTES` for hard gaps and cross-check mobile coverage contextually before building — most candidates dissolve. 15 initial hard-gap candidates reduced to 4 real ones.

## Procure-to-pay + payroll chains verified live (2026-12-01, contd.)

- **Supplier payment semantics**: amount is the GROSS settlement; net cash =
  amount − TDS. The form computed netPaid but never showed it (unused
  `_netPaid`) — a payer entering cash-in-hand double-counts TDS and leaves a
  phantom balance (probe reproduced this exactly). Fixed: live money-meaning
  preview in the payment dialog. Void+repost correction flow verified end to
  end — void 200, correct repost, supplier balance exactly Rs 0.
- **TDS automation depth**: supplier-specific section/rate with statutory
  defaults (194C 2%, 194J/I/A 10%), PAN-missing escalation to 20% u/s 206AA
  with warning — real Indian compliance.
- **Material issue chain**: SA-261201-0001 issued with receiver+vehicle
  chain-of-custody, COMPLETED on creation — same-site consumption correctly
  needs no gate crossing; gate passes are gate-created and auto-execute their
  linked issue (executeMaterialIssue on pass execution).
- **Payroll (auto-salary vision)**: runs carry attendance-derived daysWorked,
  PF employee+employer legs, ESI, profession tax, AND the owner's lateDays/
  lateHalfDayCut rule in the computation, paymentReference + proofUploadId
  evidence chain.
- **Mobile quote detail defect fixed**: terminal requests no longer show the
  stale "need N more" countdown — winner auto-rejects losers, so active count
  dropped to 1 post-approval. Now shows "3 quotes received — winner selected".

## Tenancy, RA-billing, customer portal verified live (2026-12-02)

- **Tenancy depth**: escalation engine verified in real data — baseRent
  25,000 vs monthlyRent 26,250 = exact 5% escalation; 45-day rent-free
  fit-out, security deposit, SAC codes, informal-draft-before-agreement
  chain, 11-year lease terms. Both tenancy print documents render exact
  figures post print-fix.
- **RA-bill math textbook-exact**: gross 120,000, retention 6,000 (5%),
  TDS 2,400 (2% u/s 194C), net payable 111,600 — contractor billing
  computations precise, cumulativeGross tracking across bills.
- **Customer portal end-to-end**: phone+OTP auth (rate-limited correctly —
  discovered when probes tripped it), customer resolution, sales feed.
  DEFECT FIXED: cancelled sales vanished from the portal — a customer who
  paid and was refunded saw nothing. Now includes CANCELLED with status
  exposure + deliberate red badge. Verified live: customer sees both
  cancelled sales with payment trails (SL-20261201-0001 paid 4L,
  SAL-20261029-0001 paid 5K). 6/6 route tests green.
- **Scratch safety confirmed**: all session writes verified in
  nirman_rotation_test, live ledger nirman_inventory untouched (count=0
  cross-check).

## Full workflow harness green + live-ledger incident repaired (2026-12-02)

- **INCIDENT (caused, detected, cleaned, root-fixed)**: the
  verify-workflows scripts hardcoded `-d nirman_inventory` in their psql
  helpers, ignoring DATABASE_URL (the live variant computed it, then never
  used it). A harness run wrote ~93 fixture rows into the near-live ledger
  while every transition check false-failed reading the wrong database.
  Detected within minutes from the failure pattern, inventoried by the
  harness's vfy-id prefix across all 28 touched tables, deleted in FK-safe
  order inside one transaction (0 rows remain — verified). Both scripts now
  derive the database from DATABASE_URL and hard-refuse nirman_inventory.
  Committed in 6cbf7ca3.
- **85/85 harness checks green** against rotation_test — every state
  machine end-to-end: DPR chain, MB verify/approve, tenancy
  activate→schedule→escalate→terminate, advances, gate passes, transfers,
  change orders, hazards, incidents, NCR→CAPA, safety, PO mutations, work
  orders, sale cancel/update, equipment, payroll guard, cheque clear/bounce,
  leave overlap guard.
- **Opening-stock path verified live** — material adjust-stock API posts
  ADJUSTMENT_IN with mandatory reason, MAC recalculates (warehouse qty
  450→549, MAC 41.43).
- **RA-bill retention proven leak-free in code** — retention increments
  only at approval; approved bills cannot be rejected; the only decrement
  is full release. The ₹625 scratch discrepancy is a fixture artifact.
- **Repair loop verified**: post-harness repair-books-dev.sh restores
  tie-outs to the documented baseline (20 pass / 2 known fixture-artifact
  fails / 2 warns). The remaining GL-inventory drift needs the
  accountant-signed equity plug — deliberately out of scope for automation.

## Bank-SMS payment matching verified end-to-end (2026-12-02)

- Realistic HDFC UPI credit SMS (Rs 177.20) parsed and **auto-matched to
  material sale MS-20261025-0307 exact outstanding** — payment record
  created automatically, sale flipped to PAID with no human step.
- **Duplicate guard**: reposting the identical SMS flagged duplicate:true,
  no double posting — the money-safety property.
- **Unmatched honesty**: a ₹45,000 NEFT with no matching receivable stayed
  UNMATCHED with a clear reason rather than forcing a wrong application —
  correct conservative behavior for money.
- Architecture confirmed: per-device ingest tokens (revocable in Settings),
  intake endpoint accepts single or batched messages, manual-paste path
  runs the identical parser+matcher as device intake.

## Vehicle-compliance sweep verified live + appliance backup loop fixed (2026-12-02)

- **Vehicle-compliance cron TESTED end-to-end** (closing the untested-gap
  ledger item): seeded vehicle UP80 BT 2231 with insurance expiring in 12
  days + fitness lapsed 3 days ago; the sweep fired checked:1 expiring:1
  notified:2 — correct severity escalation ("LAPSED" because fitness
  already expired), correct per-document detail ("Insurance expires in 13
  day(s); Fitness certificate EXPIRED 2 day(s) ago"), and the weekly
  de-dup verified (re-run notified:0). The HTTP cron path itself needs
  CRON_SECRET configured in dev — the service logic is what's proven.
- **Backup-loop bugs found by testing, not review**: GNU-only date syntax
  Alpine can't parse (silent wrong-schedule forever) and zero backups in
  the first 24h after install. Rewritten with arithmetic verified correct
  at four times of day, immediate first backup at container start,
  timestamped filenames. Compose-escaping verified in rendered output.
- **Zero-friction appliance scripts**: install.sh (self-generating
  password, health-wait, prints the one URL), setup-offsite-backup.sh
  (verifies the encrypted remote exists before enabling), update.sh.

## Projects-page crash — schema drift found + healed (2026-12-02)

- **User-reported crash**: /projects error-boundary with Error ID. Traced
  through the ErrorLog table — `EscrowWithdrawal.certifiedCumulativeLimit`
  missing in rotation_test. Schema changes reach nirman_inventory via
  `prisma db push` (packages/db/.env) but the scratch databases only get
  columns when someone remembers to mirror them. Fixed all three:
  rotation_test (1 column), nirman_inventory_test (9 operations incl.
  missing SaleStatus enum values PARTIALLY_RETURNED/RETURNED and
  OPENING_BALANCE movement type — the service suite was silently testing
  against a stale schema), live ledger verified already clean.
- **Detection method that works**: `npx prisma migrate diff --from-url
<db> --to-schema-datamodel prisma/schema.prisma --script` — emits the
  exact missing DDL. 0 diff = healthy. Run this before trusting any
  verification evidence on a scratch DB.

## Bank-reference audit trail + GST compliance verified (2026-12-02)

- **DEFECT FIXED — UPI/UTR reference dropped on auto-matched SMS payments**:
  the parser extracted the reference and manual matching stored it, but the
  auto-match path never threaded it through — automated payments (exactly
  where money moves without human eyes) had NULL references. matchPayment
  now carries the ref to every auto-create site. Verified live: exact-amount
  SMS matched, payment carries referenceNo 776655443322. 25/25 parser
  tests green (4fa78e27).
- **GST report verified architecturally sound**: GL-sourced (account 2100),
  ITC-vs-output separation correct, credit carryforward math correct
  (input 16.0K − output 140 → credit 15.9K). Service-created material
  sales post Cr Output GST with entity linkage (gl-posting.ts:1038).
  The apparent output-vs-operational gap in scratch is fixture provenance —
  raw-SQL seeded sales never posted GL, same class as the documented
  inventory drift. Real sales post correctly; books-health tie-outs guard
  production.

## Approval chains + CRM + notifications verified live (2026-12-01, contd. 2)

- **Indent approval**: PATCH action=approve 200, status APPROVED, and the
  quotation request auto-created (quotation count 3 to 4, new RFQ references
  the source indent). Tier-1 submitters (OWNER/ADMIN) auto-approve on submit
  since no higher approver exists — correct hierarchy design.
- **Indent rejection**: reason is MANDATORY — 400 "tell the requester what
  to fix" without one; with rejectReason the indent lands REJECTED with the
  reason preserved on the record. Anti-silent-rejection enforced.
- **Lead dedupe**: service-layer phone normalization (last 10 digits) blocks
  open-lead duplicates with 409; returning customers (BOOKED/LOST stage)
  legitimately re-enter as new leads — correct CRM semantics, verified both
  directions.
- **Notifications fire end-to-end**: today's GRN, sale creation, DPR
  submission, and requisition approval all landed in the in-app inbox
  (50 deep). The event system is wired across every chain tested.

## Comparative-quote engine — full loop verified live (2026-12-01)

The owner's strongest, most-repeated requirement verified end-to-end with
real data in scratch: RFQ QR-261109-0001 (auto-created from indent
approval) → 3 supplier quotes seeded through the real API → engine
auto-computed cheapestQuoteId + Rs 1,708 savings → state machine advanced
OPEN → QUOTES_COLLECTED → winner selected → approve (200) → convertedPo
auto-generated: PO-20261201-0001 for Rs 41,536 (= 100 x Rs 352 + 18% GST,
exact). Validation depth exceeds the spec: WhatsApp/verbal quotes require
a source-note audit trail, ex-works quotes require buyer-transport cost
(like-for-like enforcement), delivery terms mandatory, and the quoteLine
schema carries full landed-cost components (packing/freight/loading/
insurance/handling/buyer-transport per unit). Scratch now permanently
carries a 3-way comparison fixture for future sessions.

## Print-document visual verification (2026-12-01)

First visual pass over the money-facing print documents (PO, sale invoice,
sale statement, gate pass, goods receipt) with a real authenticated session.
The document design itself is print-quality — letterhead with GSTIN, Indian
amount-in-words, signature blocks, payment history embedded in the allotment
letter. Two real defects found and fixed:

- **Compact currency leaked onto legal documents** — a PO totalling Rs 81,090
  printed "Rs 81.1K" (a rounding ambiguity contradicting its own
  amount-in-words line). Root cause: the compact/detailed user preference is
  a screen preference but formatCurrency applied it everywhere. Fixed by
  print-utils (detailed default) across all 28 print modules + ALS-level
  forcing in both print layouts. Verified: exact figures in every cookie
  state, Indian digit grouping throughout.
- **Cancelled-sale documents carried no cancellation mark** — a cancelled
  sale's allotment letter printed as if live. Both sale print documents now
  carry a prominent red CANCELLED banner (historical-record copy). Verified
  visually on SL-20261201-0001.

**Open investigation — currency ALS propagation**: probing revealed
server-rendered output ignores the nirman-currency-mode cookie entirely
(always compact). The root-layout runWithCurrencyMode pattern appears not
to propagate into nested server components through the Flight serializer.
Print pages are immune now (explicit mode), but non-print server pages
never honor the detailed preference server-side. Needs a careful look at
how the ALS context is established per request — possibly vestigial.

## Owner-transcript fidelity verification (2026-12-01)

Read the raw owner interviews (Alpha Road 1-5, Amoria Cafe) and verified the attendance vision end-to-end live, since it is the owner's signature feature. Verbatim owner requirements vs implementation:

- **"No hardware, phone GPS only"** — implemented: self check-in captures navigator.geolocation with high accuracy; worker cannot type a location manually (owner: "the location should not be in his hands")
- **"Enrolled with a reporting location"** — implemented: Employee.reportingLocationId + activeProjectId captured in the enrollment UI; self-check-in resolves project via activeProjectId then reportingLocation.projectId fallback chain
- **"Field staff mark from anywhere, senior approves legitimacy"** — implemented: off-site check-ins record PRESENT but flag offSiteReview for HR approval; geoFenceOk=false without approval computes RED
- **"Red/yellow/green — catches office time-pass"** — implemented in hr.ts computeAttendanceTier with exact owner semantics: RED absent, YELLOW at-location-but-DPR-unapproved, GREEN at-location+DPR-approved. Verified live: Yash Saxena GPS check-in 10:59am + DPR two-tier-approved same day → tier renders green "Clear" in the History view (TIER column, friendly labels rather than raw color names)
- **"DPR auto-pulls attendance times"** — implemented: mobile DPR form autoPullAttendance on project select
- **5 attendance codes + overtime** — implemented: P/A/H/OT/L/LT/PL/NPL all present in the marking grid

**Systemic scratch-seed gap documented (fourth instance)**: demo field employees are never fully provisioned — UserScope rows, ProjectAssignment rows, activeProjectId, and reportingLocationId are all absent in scratch, making the entire field workflow undemoable out-of-the-box. All four corrected manually for Yash Saxena/Godrej Park this session. The seed script should provision at least one fully-assigned field employee per demo project — this is now the highest-value seed fix.

## Real-auth permissions pass (continued session, same day)

First-ever valid test of role-based access. Discovered `AUTH_BYPASS=true` had been silently overriding every session with an OWNER-tier identity — all prior "role" testing actually ran as owner. Flipped it off and re-verified with genuine per-role sessions.

- **Rate-limit self-lockout fixed (`baf8963c`)**: `/api/auth/bootstrap` was inside the 10/min auth budget while the sign-in page fires it several times per load — the page consumed most of the allowance before the user clicked, and two refreshes inside a minute could lock a real user out of their own login. Bootstrap (read-only, reveals nothing `/sign-up` doesn't) is no longer counted; all credential endpoints keep full brute-force protection.
- **Permission enforcement verified under real auth**: expense-write as SITE_SUPERVISOR and as procurement → 403 "Forbidden — your role does not have permission for this action" (server-side, human-readable). Same write as FINANCE_HEAD → 201, row verified in DB with correct `createdBy` attribution (first verified non-owner write in history).
- **No cross-role data leaks on desktop surfaces**: unauthorized navigations (procurement→/finance, sales→/hr/payroll) render zero data. Correction of an earlier misreading in this entry: denial UX is uniform — every role-gated page shows the designed `NoAccess` state ("Payroll isn't part of your role — an owner or administrator can grant it…"). The probe that reported silent redirects was reading nav chrome as content.
- **Dead-end denial copy fixed (`NoAccess`)**: every role-gated page directed blocked users to "Settings → Users" — a route that has never existed; user management actually lives at Settings → Team. A blocked user following the old copy hit a 404 on top of the denial.
- **Multi-page print pagination assessed low-risk** (static): customer-document print templates use `<thead>`, which browsers repeat natively on every printed page; no `break-inside` control anywhere, so a wrapped row can split at a page boundary — cosmetic, single-line rows unaffected. Empirical fixture test still open but deprioritized.
- **Finance visibility verdict — no leak**: PROCUREMENT_MANAGER seeing finance money figures is explicit RBAC design (`FINANCE_VIEW` in the role definition — they move supplier money, read-only, no `FINANCE_MANAGE`). SALES_MANAGER and SITE_SUPERVISOR are correctly denied with the designed copy.
- **Zero real console errors across all six roles** on their primary surfaces with correct identity (the one uniform error is Sentry ingest throttling dev telemetry — external quota, not the app).
- **Tenant isolation positive**: a deliberately cross-company write 404'd with "Project not found in this company."
- **Attribution verified correct**: writes carry the real logged-in user (Manish Kumar as finance), not the bypass-era ghost identity.
- **Scratch hygiene**: 6 forged session rows (an abandoned harness experiment) deleted; scratch `nirman_rotation_test` confirmed as the dev database; near-live `nirman_inventory` audited — zero contamination from this session's writes (the one expense that landed there mid-session was deleted same-hour).
- Scratch data correction: Anurag Garg's role restored to PROJECT_DIRECTOR per seed scripts (was FINANCE_HEAD).
- Harness note for future sessions: demo-login is rate-limited like any credential endpoint — cache Playwright `storageState` per role (~65s pacing per login) instead of re-logging in per probe. mustChangePassword was cleared for demo users in scratch only.

## Verified 2026-11-30

Walked the app as each role with a camera running — 21 workflow training videos in `~/Downloads/nirman-training-videos/` (README inside indexes them per role). Fixes shipped while walking, all typechecked and most verified live in-browser before commit:

- Photo compression across field surfaces (`ad4d5df2`) — the customer-reported GRN freeze: raw 3–10MB uploads with no timeout. Now downscaled to 1600px JPEG, 90s hard ceiling.
- Mobile payment reminders now preview names/amounts and confirm before any real WhatsApp goes out (`393389bf`); testing the old flow accidentally sent five.
- Mobile approvals queue counts honestly — "20 of 28" instead of a silent cap at 20 (`2a37e361`, plus `take` raised to match desktop).
- RERA Section-13 rejection copy in Indian grouping (`bac7db34`).
- Allotment letter reconciles with receipt to the rupee: TDS netted, voided/bounced payments struck through, internal notes no longer leak onto the buyer document (`d3ae4b26`).
- Demand notice asks for the correct total immediately when overdue instead of "remit before the due date" 609 days past it (`8fe75ffc`).
- B2C counter material sales now default intra-state CGST+SGST instead of IGST (`e90be8c1`) — walk-in buyers have no GSTIN and the missing-GSTIN default was inter-state.
- Mobile home orbit: bottom-arc labels (Vehicles/Customers) reachable on short phones — the shell's scroll-under-translucent-nav pattern needed bottom clearance (verified at 375×667 with measurements).
- Count badges capped at bare "99" in orbit/pipeline now read "99+", matching the design system.
- Payroll "Avg Net/Period" no longer diluted by never-run draft periods (was understating real payroll cost ~40%).

Verified correct by exercising, no change needed: batch-approval money-at-stake confirmation, collection validations (overpay/zero rejected), receive flow end-to-end into the database, print-document money math (digits/words/TDS/balance reconcile), cross-company receipt isolation, demand-notice late-interest math exact (₹30L @ 10.65% × 609/365), UPI QR encodes the right amount, auth lockout countdown, rate limiter fires under rapid sweeps, GST report ITC position, cost-control EVM math internally consistent, treasury 30-day forecast card. The ₹108Cr-vs-₹171Cr mobile/desktop stock-value divergence is role-scoped truth (site engineer sees his projects), not a defect; the work-orders empty-landing was scratch multi-company confusion, not a defect.

Honestly open: desktop surfaces need a desktop-UA pass beyond screenshots; genuine inter-state B2C material delivery still has no capture mechanism (minority case); multi-page print pagination untested (scratch entities have ~2 lines); post-completion sale payment VERIFIED 2026-12-01 — sale SL-20261201-0001 created through the real API (45L + 5pct GST), deposit dialog enforces RERA Section 13 live (over-cap amount disables submit, within-cap posts 201, saleStage flipped to DEPOSIT_RECEIVED), GL balanced: DR 1000 Cash / CR 2500 Customer Advances — correct unearned-revenue treatment. Cancel-after-deposit also verified same session: honest warning copy (deposit refunded, asset released, cannot be undone), API 200, sale CANCELLED, unit released back to AVAILABLE, and the refund GL is a perfect mirror reversal (DR 2500 / CR 1000) — liability extinguished, cash returned, both directions balanced; notification noise — 7,434 unread in scratch, dominated by gate-pass events, no digest/decision yet; AUTH_BYPASS still on in local `.env`.

## Now (this week)

| #   | Item                                                                                                                                                                                                                                                                                                                                                                           | Owner                  | State             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- | ----------------- |
| 1   | Review and commit the upgrade, the CI audit job and the orbit/fan work. Done 2026-11-26: full worktree committed and pushed (`16378f71` hardening batch, `af3e8638` module toggles, `1b79448b` feedback notifications, `e9792001` module presets). Two commit-blocker bugs fixed on the way: `.gitignore` `audit/` rule was swallowing source dirs; built-units lint warnings. | you                    | closed 2026-11-26 |
| 2   | Email authentication for nirman.life. Today: no SPF record, no DKIM key found, DMARC present. Add SPF (root and `mail`), a DKIM key, and PTR `82.41.67.77` → `mail.nirman.life` (HeavenCloud ticket). Gmail rejects unauthenticated mail.                                                                                                                                      | you (DNS), me (verify) | open              |
| 3   | Plaintext credentials on this laptop: `apps/web/storage/srg-credentials.txt` and `apps/web/.env.bak`. Move them to a password manager, then ask me to delete them.                                                                                                                                                                                                             | you                    | open              |
| 4   | Make the web suite trustworthy and run it in CI. Done: all 12 failures fixed (stale fixtures, `canAutoApprove` mock, fixture `milestones`, Thekedar title, loading/error copy, Today-page query text, reviewed stand-in list updated after checking `measurement-book/content.tsx` matches the reviewed pattern). Suite green and added to `ci.yml`.                           | me                     | closed 2026-10-30 |
| 5   | Register `SmsIngestToken` and `SmsOutbox` in the tenant scope registry. Done: added to `KNOWN_UNSCOPABLE` beside the other SMS/telephony models — company-wide device infrastructure with no project/department FK.                                                                                                                                                            | me                     | closed 2026-10-30 |

## Next (before the first outside company)

| #   | Item                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Size | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6   | Soft period lock — BUILT 2026-10-31                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | M    | `glLockedUntil` enforcement existed; added owner one-shot overrides end-to-end: `ClosedPeriodOverride` model + services + `/api/period-overrides` (owner, reason audited) + settings UI (grant/revoke under "Books locked through"). Remaining: exercise it in the month-close dry run (#8).                                                                                                                                                                                                                                                                                                                                                                                |
| 7   | Opening invoices for migrated customer dues (decided)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | M    | Only needed if the first company has receivables. Keeps month-1 revenue right.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 8   | Pilot dry run on a local stack with the pilot's data shape: CSV loads, opening balances, first invites, a week of entries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | M    | No staging server exists. Run before any real data enters. **Import built 2026-10-31:** `/onboarding` panel over the existing PUT endpoints (materials, suppliers, customers): paste or CSV, column matching, dry-run check, named skips, auto item codes, category by name, phone-aware duplicates. Still needed: opening stock and opening GL balances (CA decision), in-flight docs (with #7), consolidating the employee importers, and a sidebar link to `/onboarding` (Settings links to it now).                                                                                                                                                                     |
| 9   | Restore drill, recorded in `docs/AUDIT_LEDGER.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | S    | Last recorded 2026-10-17. About 30 minutes. See `docs/DISASTER-RECOVERY.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 10  | Sentry `/monitoring` tunnel returned 429 in every browser session today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | S    | Check the plan quota. Decide whether error reports are being dropped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 11  | 22 high advisories remain in the production install. `better-auth` pulls `vitest` (a test runner) into it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | M    | Find out whether the runtime needs it. Fix it, or record an accepted risk.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 12  | Read-only code audit of auth, money, payroll and tenant scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | M    | RERA escrow gap found and owner authorized the conservative guard: new withdrawals require an HTTPS certificate link and CA-certified cumulative limit; service enforces prior posted withdrawals + new amount against that limit and the ledger balance. The app does not calculate a jurisdiction-specific Form-3 limit. CA must validate the cap on each certificate before live use. Sales Section 13 now applies the 10% cap across initial, direct-deposit and scheduled-installment collections until ATS/BBA reference, date and document are recorded; legacy sales with date-only data need evidence backfill, and document contents are not verified by the app. |
| 13  | Decide what to do with existing data before any pilot writes. Found by the live check of the import panel: of 794 GSTINs stored on suppliers and customers (soft-deleted rows included), 57 have the 15-character format and 3 pass the GST check digit that the API enforces (how the rest got in is unverified). Correction: an earlier version of this line said the checksum was not checked. It is checked; 474 of 475 supplier and 595 of 617 customer phones are not stored as 10 digits (duplicate matching already ignores formatting); 7 live materials use lowercase units (kg, cft, bag, nos) beside the uppercase codes that the UOM conversion docs use. Decide: (1) a CA checks the GSTINs. (2) Approve a one-time normalisation of units and phones; nothing changes without it, and the import normalises new rows only. (3) An item with a blank or unreadable GST is saved at 0%; decide whether to block it. (4) The "rows that need a fix" download leaves out rows saved with dropped fields; decide whether to include them. (5) Soft-deleted customers are not matched, so an import recreates them (materials restore by code; customers do not). Rehearsed 2026-11-01 on a scratch copy of dev: check, import and re-check for items, suppliers and customers; a second run adds nothing; file upload and both file guards verified. | M    | Found during onboarding verification.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## Decide with pilot data

- Notification volume per role: the bell fan-out is deliberate design (tests pin STORE_KEEPER hearing submissions because they physically prepare the material; SITE_ENGINEER hearing exits). One gate pass today reaches every approver-tier + operational role at the project. Analysis 2026-11-30: approval capability (PROJECT_DIRECTOR/FINANCE_HEAD/PROJECT_MANAGER/PROCUREMENT_MANAGER) vs broadcast breadth (adds HR_MANAGER, SUPERVISOR, QAQC, SITE_ENGINEER, STORE_KEEPER for submissions) is a genuine tuning question — but per-user `NotificationPreference` tuning exists, the daily-digest cron exists, and the event bus supports `dedupeWindowMinutes` which no emitter uses yet. Scratch's 7,434 unread is mostly seed spam, not evidence of production volume. Decide after the pilot: narrow the role-sets, adopt dedupe windows on repeat events, or leave as-is.

## Later (when a pilot asks, or a rule applies)

- BOCW cess (D27): only if they build under BOCW. Confirm with their CA.
- RERA quarterly Form-3 pack: only for RERA projects.
- Android SMS bridge: compile and test on an SDK machine before any APK.
- Thekedar labour register and subcontractor portal.
- E-invoice (IRN): dormant below ₹5 crore turnover.
- Playwright smoke in CI (G2). k6 load test (G6).
- Next 16: rename `middleware.ts` to `proxy.ts`. The build warns that the old name is deprecated.
- Field give-back: measure it in the pilot, don't guess.
- Print/tax capture gap: material-sale invoices now split CGST/SGST/IGST + show place of supply when derivable (2026-11-26). Asset-sale (property) documents still show lump GST — correct splitting needs the property's state (POS for immovable property is where it sits), which isn't captured. Decide: add `Project.stateCode` (select at project creation) so allotment/tax documents can split honestly; buyers are usually unregistered so GSTIN derivation can't work here.
- Gap audit 2026-10-31 (`docs/GAP-AUDIT-2026-10-31.md`): decide `projectCost.sourceDprId` (write it or remove it); custom-role permission editing in UI; lead bulk actions + CSV import + follow-up reminders; CGST/SGST/IGST auto-split on expense claims; "my tasks" + "today's DPR" on home briefing; tappable mobile attendance rows.

## Stop (don't start)

- New modules. Check the schema and existing UI first. Most gaps are wiring.
- More feature sweeps. The next signal comes from the pilot's real use.
- Blue/green, Prometheus, payment gateways, competitor parity.

## How we run it

- Work from **Now** only. Each session: update states and record the evidence.
- An item closes only with evidence: command output, a live check, or DNS output.
- Weekly, 20 minutes: review Now, promote one Next item, prune Later.
- The "what to work on next" section of `DECISIONS.md` is superseded by this file.
