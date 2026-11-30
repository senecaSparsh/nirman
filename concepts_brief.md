# Concepts Brief — Business-Logic Risk Hunt (EGM Brainstorm)

## Round 2 — "lifecycle gap" hypothesis (mostly refuted → small real ledger)

**Status:** Goldfish review + live verification complete — 8 fixes landed.
Elephant read all 7 owner transcripts + onboarding DOM and hypothesized that the
schema is ~95% done but "nav-as-workflow" is missing and 5 features are absent.
Four Goldfish reviewers (Contrarian, Structural-verify, Mobile-UX, Data/Migration)
refuted most of it — the workflow layer already shipped:

- `lib/flow-map.ts` — 18 lifecycle FlowDefs, permission-aware next actions
- `NextActionCard`/`PipelineStepper` on ~20 mobile detail pages; `/approvals`,
  `/m/pulse/attention`, 40-queue `dashboard-counts`, `/build` pipeline
- Bulk unit creation EXISTS (array POST + sequential/wing-matrix generators)
- Lead dedupe EXISTS (create-time 409 + `/api/leads/dedup` merge + dialog)
- Printable draft LOI EXISTS (`/print/tenancy-draft/[id]`, owner-verbatim ask)
- Live run: `verify-workflows-full.sh` **83/83 PASS** — all 29 state machines green

### Landed fixes (the real gaps)

| #   | Fix                                                                                                                                                                                                                                                                                      | Where                                                                            |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| F1  | **Late-night receive time** — `gateInAt`/`unloadedAt` plumbed end-to-end but never captured. Added optional "Goods arrived at (actual)" datetime input to desktop `receive-goods-dialog` + mobile `MobileReceiveDialog`; verified live: GRN persisted gateInAt 03:45 vs createdAt 08:15. | receive dialogs + `schemas.ts` (already accepted)                                |
| F2  | `/m/transfers` missing from `ROUTE_TO_FLOW` → NavSheet next-step resolver now fires there                                                                                                                                                                                                | `flow-map.ts`                                                                    |
| F3  | Attendance YELLOW rows non-tappable → batch-fetch pending DPR ids per project+date, link row → `/m/dprs/[id]`                                                                                                                                                                            | `hr.ts` + attendance page/list                                                   |
| F4  | Approved indent showed nothing to the non-manage raiser → perm-aware fallback resolver + "Quotes are being collected" track card                                                                                                                                                         | `flow-map.ts` (`nextActionFor` now skips perm-failed actions to later fallbacks) |
| F5  | **Hierarchy H1–H6 → H1–H10** (owner asked 7–10, shrinkable) — zod caps, 3 option lists, `??6` sentinel → `??10`, label arrays extended (Helper/Trainee/Contract/Daily Wage)                                                                                                              | schemas, custom-roles, 5 UI files                                                |
| F6  | Lead dedupe hardening — phone normalized to last-10 digits in grouping + create-time check; BOOKED/converted lead merge refused (conversion audit would orphan)                                                                                                                          | `leads/dedup` route + `crm.ts`                                                   |
| F7  | Quote gate ignored QR-attached quotes → OR `quotationRequest.requisitionId`                                                                                                                                                                                                              | `requisition.ts`                                                                 |
| F8  | Bulk-unit batch validated only first parcel → validates all distinct parcelIds                                                                                                                                                                                                           | `built-unit.ts`                                                                  |
| F9  | "Issue to site" navigate dropped PO context → carries `from`/`project` prefills into `/m/stock-out`                                                                                                                                                                                      | `flow-map.ts` + PO detail page                                                   |

### Live lifecycle proofs (driven over HTTP + verified in DB)

- **Land → plots → sale → registry → complete:** purchase created → partition
  (parent PARTITIONED, children AVAILABLE) → sale (parcel auto-RESERVED,
  payment PARTIAL, cheque RECEIVED) → markRegistry (REGISTRY_PENDING + deed
  persisted) → complete (COMPLETED + PAID, parcel SOLD, 4 JEs, 5 audit rows).
- **Late-night receive:** backdated `gateInAt`/`unloadedAt` persisted beside
  server `createdAt`/`receiptDate` — arrival vs entry distinguishable.
- Payment semantics confirmed live: `payment` = post-completion receivables
  only (refused on ACTIVE sales); `recordDeposit` = pre-completion;
  `complete` records the final payment itself.

### Deferred (sized, not started)

- **Desktop parity** — `NextActionCard`/stepper are mobile-only; port the
  flow-map layer to desktop dialogs (biggest single UX delta).
- **Land lifecycle FlowDef** — landPurchase/assetSale/lead/payroll flows
  absent from flow-map; land detail has no "ab kya" answer.
- **Issue-to-site deep-link** — PO "Issue to site" drops location/lines
  context (`flow-map.ts:185`).
- **Mandatory receive evidence** — schema comment says mandatory, all fields
  optional; needs offline-queue grandfathering design before enforcing.
- **Duplicate PO numbering in bulk create** surfaces as generic batch error
  (not per-row).

**Status (round 1):** Goldfish review complete — 7 of 8 execution steps landed (B1, B2, B3+M7, M1, M3+M4+M5, B4+M8, M9 + ops hardening)
**Method:** Elephant-Goldfish Model (google/elephant-goldfish-model). The Elephant
(read the full Gopalpur 3 transcript, audited every owner ask against code)
drafted the hypothesis; six zero-context Goldfish reviewers — Contrarian/YAGNI,
Cost/Scale, UX, Migration, SRE, Structural — stress-tested it in parallel.
Three reviewers converged independently on the same top finding.

## Verdict on the hypothesis

Half right. The "second-order decay" frame was wrong for 4 of 6 items — the
codebase has an extensive aging apparatus (18 sweeps every 15 min, daily digests,
approval backlog, stock/land aging reports). But the hunt surfaced something
sharper: **first-order wiring gaps in owner-requested features** — fields that
are stored, displayed, and printed in contracts but never read by the engine
that bills money. Those are worse than second-order risks: reachable on first
use, externally visible, and contradicted by the printed agreement itself.

## Ranked findings ledger

### BLOCKERS

**B1. `rentFreeDays` is write-only — tenants get billed AND WhatsApp-dunned during
the contractual fit-out period.** [3 lenses: Contrarian, Migration, Structural]
Schema comment promises "rent billing begins after rentFreeDays"; the printed
tenancy draft says rent starts `startDate + rentFreeDays`; but all three
schedule generators (`tenancy.ts:455,1073,1146`) mint dues from `max(startDate,
now)` — the field has zero service reads. A 30-day fit-out produces an instantly
OVERDUE rent row, and `sendRentDueReminders` WhatsApps the tenant during a
period the printed contract says is free. `updateTenancy` accepts and silently
drops the field (`:244` declared, never mapped). `changeTenant` resets it to 0.
_Fix:_ offset `schedBase` by `rentFreeDays` in the three mint sites; wire it
through `updateTenancy`/`changeTenant`; data surgery — delete unpaid fit-out
`RentalPayment` rows, audit+void RECEIVED ones (reversal JEs, not UPDATEs).

**B2. Two fulfilment pipelines mint double POs for one requisition.** [Structural]
`approveRequisition` auto-creates a `QuotationRequest`, but `VendorQuote`s under
it get `requisitionId: null` (`quotation.ts:468`) — invisible to the comparative
gate. `approveQuotation` auto-creates a PO but never marks the requisition
CONVERTED → `convertRequisitionToPo` mints a **second PO for the same demand**.
The min-quotes gate counts 0 for QR-path quotes; `convertRequisitionToPo` never
checks the PO supplier matches the winning quote; PO cancel never releases
`convertedPoId`; `DirectPurchase` is a third path that also never closes the
indent. _Fix:_ propagate `requisitionId` onto QR-path quotes; mark requisition
CONVERTED in `approveQuotation`'s tx; validate supplier = winning quote;
release on PO cancel; invariant `POs-per-requisition ≤ 1`.

**B3. Cron rent-escalation mutates `monthlyRent` with no audit trail and can
double-fire.** [SRE #1]
`logAction` is `if (input.userId)`-gated; the cron passes none — escalation is
untraceable after notification retention (90d). `nextEscalationDate <= now` is
checked outside the tx; a serialization-retry re-applies the raise. Next date
re-anchors to `Date.now()` (execution jitter compounds forever) instead of
`lastEscalatedAt`/`startDate`. _Fix:_ claim inside tx (`updateMany` with date
predicate), always `logAction` (system actor + `companyId`), anchor to
`COALESCE(lastEscalatedAt, startDate)`.

**B4. Rejected indent — "Fix & resubmit" instructs an action that does not
exist.** [UX Blocker]
flow-map tells the creator to "correct the quantities and resubmit" — but no
indent edit path exists anywhere (PATCH is lifecycle-only), delete requires
`PROCUREMENT_MANAGE`, and Resubmit sends the identical indent back unchanged.
`rejectReason` is optional, so a rejection can render bare "Rejected" with no
clue what to fix. _Fix:_ add edit (DRAFT/REJECTED) or "Duplicate as new
indent"; require `rejectReason` (DPR already does); fix the copy.

### MAJORS

**M1. Tenancy billing cluster.** [SRE #2, Structural, Migration #3]

- `RentalPayment` PENDING→OVERDUE **never transitions** — the dunning cron
  filters `status:"OVERDUE"` and is effectively dead for rent that ages after
  minting.
- Escalation doesn't re-price already-minted PENDING rows → silent
  under-billing; tenant reminder quotes a bare amount nobody can explain.
- Same-day double-settle guard ORs `paymentDate` → can't settle two months in
  one visit (409).
- `Tenancy` has no EXPIRED writer — the docstring promises "auto on end", a
  dead `changeTenant` branch already expects it; ended tenancies hold assets
  `RENTED` forever. Needs grace-period sweep + explicit asset-release
  semantics + deposit decision.
- Schedule-mint block copy-pasted 3×; `RentalPayment` lacks
  `@@unique([tenancyId, periodStart])` → concurrent mints can duplicate.

**M2. WhatsApp dunning is dead on arrival in production.** [Cost #4 + SRE #4]
`sendMessage` uses free-form `type:"text"` — Meta rejects business-initiated
texts outside the 24h window. Result: FAILED rows, retried every 15 min
forever (cooldown key is `sentAt`, null on failure). Meanwhile the PENDING
notification flush never claims rows → overlapping flushes double-send.
_Fix:_ approved utility templates; FAILED backoff (`retryAfter`); claim rows
`PENDING→SENDING` before send; pass logId through instead of writing a second
log row per flush.

**M3. Whole-sweep cron failure is invisible.** [SRE #3]
Every sweep in `/api/cron/reminders` ends `.catch(() => ({checked:0}))` — a
dead DB looks identical to an idle run. No `CronRun` record exists; even
`checkBooksHealth` can fail silently. _Fix:_ CronRun table or at minimum
per-sweep `console.error` + `failed:true` flag.

**M4. `checkBooksHealth` inside the 15-min reminders sweep.** [Cost #1]
~20 heavy queries (full-table scans, per-project loops) × 96 runs/day ×
companies — the largest recurring DB cost, duplicated by the nightly
`/api/cron/reconciliation`. Only cron route with no `withTimeout`. _Fix:_
remove from the 15-min sweep (nightly covers it).

**M5. Books-health invariants don't cover the second-order money paths.** [SRE #5]
Escalation drift, STO transfer-price correctness (qty reconciles, price
doesn't), SMS `MATCHED` rows pointing at voided payments, UNMATCHED aging,
notification FAILED/PENDING backlog — all unchecked. Small additions to
`runInvariantChecks`.

**M6. Inter-company STO is a one-way door.** [Structural]
No COMPLETED→REVERSED path: wrong STO = permanent wrong MAC + permanent
journals in both companies. Destination company never notified of incoming
stock. Markup blended anonymously into MAC — unrecoverable for future
elimination. _Fix:_ REVERSED transition (counter-movements + `reverseJournalEntry`
both companies); notify `toLocation.companyId`; persist markup component.

**M7. `nextEscalationDate` backfill is a prerequisite, not optional.** [Migration #1]
Stored computed value (not derived); seed already ships 365-day rows while the
service writes 360-day rows — mixed era today. `updateTenancy` can change
`startDate`/`escalationPercent` without recomputing it → escalation set on an
existing tenancy **never fires** (`nextEscalationDate` stays null). Backfill
SQL in the migration finding; must run before/with the anchor fix.

**M8. Wrong-actor copy is a pattern, not one bug.** [UX cross-cutting]
Three surfaces tell the reader to perform verbs belonging to another role:
"reject it to make changes" (engineer can't reject), "correct it with an
adjustment" (payroll action), "fix the quantities" (no edit exists). Rewrite
copy to name who acts + the reachable path.

**M9. Dual document stores split the truth.** [Structural]
Gates read bespoke columns only (`registryDocumentUrl` etc.) — a doc uploaded
via generic Attach does not satisfy the gate. Tenancy page mounts
`AttachmentList` without `extraDocuments` so the rent agreement never shows in
"Documents". _Fix:_ pass `extraDocuments` everywhere a column doc exists; later
converge on one write path.

**M10. Migration-side constraints for the fix wave.** [Migration]

- `REGISTRY_PENDING` has no stage-entry timestamp — needs `registryPendingAt`
  - AuditLog backfill; `markRegistryDone` accepts `registryDate` and drops it.
- `RequisitionStatus` has no owner exit (no withdraw/expire; requester can't
  even reject) — EXPIRED enum ADD is irreversible; grandfather decision needed;
  orphan `QuotationRequest`s on expiry.
- STO movements are append-only — pricing changes need era markers, never
  back-edits; `repair-books-dev.sh` formulas must become era-aware first.
- `Company.code` set after documents exist splits the sequence series.
- Books-lock read predicate re-implemented ≥5 places — expose via one API.

### NITS / REJECTED (documented YAGNI — do not build)

- **Registry-aging escalation channel** — money already collected; registry lags
  for reasons outside the builder's control; max one count line in daily-digest.
- **Inter-company consolidation elimination** — per-entity books are already
  correct for statutory filing; group consolidation is the CA's audit-time job.
- **Unit-number collision risk** — impossible: `@@unique([projectId,unitNumber])`
  - service pre-check + in-batch dedupe.
- **Auto-expire indents** — correctly absent; cement doesn't go stale like milk.
  The real gap is owner-side withdraw/edit (B4).
- **5-day escalation drift alone** — folds into B3/M7; worthless as a solo fix.
- Delegation liveness defined twice (`server.ts` vs `push.ts`); rejected-count
  missing from indent stats strip; STO labels say "MAC"/"Unit cost" to store
  keepers; auto-QR creation skips silently; `PENDING` written into payment mode.

## Recommended execution order

1. ~~**B1** (rentFreeDays)~~ — **DONE** `7276d224`. Billing anchored to
   `startDate + rentFreeDays` in all three mint sites; wired through
   `updateTenancy`/`changeTenant`; regression tests against a real DB.
2. ~~**B3 + M7** (escalation audit/claim/anchor + backfill)~~ — **DONE**
   `cf052351`. Atomic `updateMany` claim inside the tx, calendar-month
   anniversary anchor (`addMonthsUTC`), unconditional `logAction` with a
   system actor, `updateTenancy` recomputes `nextEscalationDate`. Backfill
   ran: **18 tenancies had escalation configured but `nextEscalationDate`
   NULL — they would have never escalated.**
3. ~~**M1 cluster**~~ — **DONE** `ec256b41`. PENDING→OVERDUE sweep added and
   ordered before the dunning sweep in both cron routes; minted PENDING rows
   re-priced on escalation; same-day settle guard uses `paymentDate` only as
   last-resort identity (two months settle in one visit now works).
4. ~~**B2** (double-PO)~~ — **DONE** `581f0634`. One-fulfilment-per-indent
   enforced across all three exits: QR-path quotes carry `requisitionId`,
   `approveQuotation` claims the indent + writes `convertedPoId`, manual
   conversion refuses fulfilled indents + validates the winning supplier,
   direct purchase claims/releases, PO cancel releases links. Real-DB
   invariant tests cover all four races.
5. ~~**B4 + M8**~~ — **DONE** `cc54cebf`. `updateRequisition` edits
   DRAFT/REJECTED indents (bounces to DRAFT, clears rejection stamp, fresh
   stock/rate snapshots, project/phase locked); reject requires a reason at
   service + all UIs; edit wired through API `action:edit`, desktop
   row/dialog Edit, mobile `?edit=` mode, flow-map REJECTED → edit form.
6. **M2** (WhatsApp templates + claim rows) — claim-before-send landed in
   `c37403a7`; **FAILED backoff landed in `cd0d6cfd`** (SENT cools 72h,
   queued/failed backs off 24h for both rent + sale reminders — no more
   15-min hot loop on a dead number). Remaining: approved Meta utility
   templates (ops task — needs template names registered in the company's
   WhatsApp Business account, then `type:"template"` sends).
7. ~~**M3, M4, M5**~~ — **DONE** `cd0d6cfd`. Every reminders-sweep failure
   logs + flags by name (`ok:false` + `failedSweeps` on the response);
   `checkBooksHealth` removed from the 15-min sweep (nightly reconciliation
   covers it); 4 new invariant checks (escalation-schedule drift, STO
   transfer price, SMS→voided-payment, notification backlog). A real
   `CronRun` table is still deferred — the named-failure surfacing is the
   minimum that makes partial failure visible.
8. ~~**M9**~~ — **DONE** `361f591d`. Every column-backed file is now
   reachable from at least one view surface: GRN receiving photos reach the
   PO detail API + documents list + mobile receipts card; vehicle photos
   flow through issue/sale/DP detail surfaces; cheque photos link on land,
   supplier, asset-sale, material-sale and expense surfaces; renovation
   costs gained both the receipt column and the upload path (was
   write-only in both directions). Generic `EntityAttachment` rows still
   coexist by design — `extraDocuments` is the convergence seam.
9. ~~**M6**~~ — **DONE**. Inter-company STO fixed + reversal shipped:
   - `postInterCompanyTransfer` no longer double-books freight/handling —
     they're allocated inside `unitTransferPrice` already, so the header
     charges are posted via the TP component split (markup → 4200,
     freight+handling recovery → 4100, previously lumped into revenue).
   - `StockTransferStatus.REVERSED` + `reversedAt`/`reversedById`/
     `reversalReason` columns + persisted `StockTransferLine.lineMarkup`.
   - `reverseCompletedTransfer` (destination-company only, mandatory
     reason): restores source MAC at the original receipt cost, removes
     destination stock, reverses both companies' journals as
     `STOCK_TRANSFER_REVERSAL` entries, audits, notifies the source
     company. Refuses when destination stock was consumed.
   - UI: desktop Reverse dialog + mobile reverse sheet + reversed banner,
     `REVERSED` in status unions/pills/filters. Also fixed a pre-existing
     mobile-list bug — it filtered on `PENDING`/`RECEIVED` while the API
     sends raw `DRAFT`/`COMPLETED`, so those filters/icons never matched.
   - Real-DB suite `transfer-reversal.test.ts` (5 cases incl. the GL
     split assertion). Zero completed IC transfers existed pre-fix, so no
     historical-journal repair was needed.
10. ~~**M10**~~ — **DONE** `1a52491e` + `79f64b67` + `043fa3f0`.
    - `AssetSale.registryDate` + `registryPendingAt` persisted by
      `markRegistryDone` (input was dropping `registryDate`; zero pending
      rows so no backfill needed).
    - `RequisitionStatus.CANCELLED` — owner withdraw on DRAFT/SUBMITTED
      only (APPROVED may hold an auto-created QR). Service + API +
      desktop/mobile UI + filters; real-DB tests incl. idempotent
      re-withdraw and the APPROVED refusal.
    - `Company.code` changes after numbered documents exist now 409 with
      `requiresConfirm` unless `confirmCodeChange:true` — silent series
      splits are impossible.
    - STO era markers resolved structurally by M6's REVERSED + journal
      reversal (append-only, no back-edits).

Each fix PR opens with `SELECT COUNT(*)` audits of pre-fix rows (Migration
lens: rows created now are tomorrow's legacy debt) and updates
`verify-workflows-full.sh` expectations in the same change.

---

## EGM Round 3 — live verification pass (2026-10-31)

Continued owner-style live testing. All proofs over HTTP + psql on the dev DB,
fixtures cleaned after each run.

### Proven live this round

- **Payroll lifecycle end-to-end** — generate → process → GL:
  - Sep 2026: 7 lines, mid-month joiners (Sep 10) correctly pro-rated to
    18 eligible working days; salaries pro-rated (₹83k gross on ~₹120k).
  - `process` → PROCESSED + POSTED `PAYROLL` journal, balanced ₹273,876.92.
  - Zero-line process guard already existed (`Cannot process a payroll with
no lines`); pre-existing PAID/0-line periods were SQL fixtures.
- **Notification bus end-to-end** — `PAYROLL_ZERO_GROSS`, `GOODS_RECEIVED`,
  `LAND_*`, `TASK_ASSIGNED` all landed in `InAppNotification` at event time.

### Fixes shipped (verified live, tests green)

11. **Zero-line payroll warns instead of silently succeeding** —
    `generatePayroll` now returns `skippedJoinAfter` / `skippedNoAttendance`
    counts; the API surfaces `warnings[]` like _"No payable employees —
    7 joined after this period; 1 daily-wage with no attendance marked."_
12. **Proof-of-delivery enforced on receives** —
    `receiveGoodsSchema.refine`: at least one of gatePassNo /
    receivingPhotoUrl / photos / unloadingSlipNo / challanNumber /
    weighbridgeTicketNo. Applies to both `/purchase-orders/[id]/receive` and
    `/goods-receipts` (offline replay). Verified both directions live.
    - Client parity added: `field-receive` (offline-queue path) and the
      desktop `receive-goods-dialog` now require ≥1 artifact before
      submit — poison ops never enter the queue. Failed queued ops are
      retained with the server error for fix-and-retry (existing design).

### Hygiene note

`StockMovement.refId` for `PURCHASE_RECEIPT` movements stores the **PO id**,
not the GRN id — fixture cleanup must delete movements by PO id. Removed
3 orphan movements from earlier test runs; `StockLocationItem` reconciled.

### RA bill + supplier-payment chains (live-proven, cleaned)

- **MB → verify → approve → RA bill → approve → GL** — MB-261031-0001
  (25 qty) → RA-261031-0001: gross ₹12,500, retention 5% ₹625, TDS 2%
  ₹250 → net ₹11,625. Approval posted `RA_BILL_APPROVAL` JE split:
  Dr contractor expense 12,500 / Cr retention 625 / Cr TDS 250 /
  Cr payable 11,625. Self-pay correctly refused (2-person integrity).
- **Supplier payment** — overpay refused with running math, exact-balance
  NEFT → invoice PAID → `SUPPLIER_PAYMENT` JE; duplicate UTR refused
  citing the existing payment number.
- `/approvals` is an 11-category decision inbox server-side (POs, indents,
  gate passes, DPRs, expenses, claims, RA bills, leaves, advances,
  corrections) — the owner's "staff works, I approve" core is real.

13. **Lead merge preserves scalars** — keeper now inherits the furthest
    stage, highest priority, max score, latest contact, earliest
    follow-up, backfilled email/unit/budget/assignee/lost-reason, and
    concatenated notes. Verified live (NEW keeper absorbed a NEGOTIATION/
    HOT dup's notes+budget). BOOKED/converted guard unchanged.

### Additional live proofs

- **Reject delivery** — reason required, `rejectedAt` persisted, zero
  stock movements (rejected goods never enter stock), PO stays ORDERED
  for redelivery.
- **Receive idempotency** — identical double-tap refused ("wait a few
  seconds"); a different gate-pass receive after ~18s succeeded — the
  debounce blocks fat-fingers, not real second trucks.
- **Unloading-slip sequence** — `US-2026-NNN` per location/year;
  foreign-location probe 404s (no cross-tenant leak).
- **Dedup merge unit tests** — 6 tests on the new preservation logic
  (furthest stage, earliest follow-up, notes concat, BOOKED guard,
  perms, auth).

### More chains proven live (Round 3 cont.)

- **Expense claim** — create+submit → OWNER auto-approve → pay → PAID +
  `EXPENSE_CLAIM_PAYMENT` JE (₹970).
- **Bank SMS ingest** — device-token auth → parse (₹25,000/HDFC) →
  hash-dedup on repost → UNMATCHED with explicit reason when no
  outstanding receivable exists.
- **Stock count** — count 505 vs system 509 → confirm → reconcile →
  `ADJUSTMENT_OUT` −4 + `STOCK_ADJUSTMENT` JE at moving-average cost;
  cache re-synced to physical.
- **GST reports** — GSTR-1 (10 inv, IGST ₹734, 7 credit notes) and 3B
  (outward ₹140.40, ITC avail ₹969.40, reversed ₹639, c/f ₹829)
  reconcile with each other.

## EGM Round 4 — land lifecycle guidance + staged dead-end fix (2026-10-31)

### The catch that mattered most

- **Stale dev server masked a working fix.** The orphaned `next dev`
  (PID 49719, survived wrapper SIGTERM at 13:42) served pre-edit compiles
  all afternoon — the card "didn't render" purely because the old process
  never saw the file change. Always confirm the _listener_ on :3000 is the
  wrapper's child before trusting a render result.

### Fixes shipped (verified live over HTTP + DB)

- **Land FlowDef shipped** (`landPurchase` flow): BOOKED→BBA_SIGNED→
  REGISTERED→COMPLETED→CANCELLED nodes + next-actions pointing at REAL
  anchors (`#documents`, `#payment`, `#parcels` — ids added around the
  existing CTAs in MobileLandDetailClient). Permless fallbacks added for
  viewers on BOOKED/BBA_SIGNED/COMPLETED; REGISTERED + CANCELLED give
  viewers no card (honest — payment actions are manage-only, cancelled is
  terminal). Resolution matrix verified for OWNER / SUPERVISOR / VIEWER.
- **Staged dead-end fixed (the real bug):** the Payments+Documents
  section, payment-progress banner, plan-edit/create, and "+ Payment"
  buttons were all gated on `isBooked` — a BBA_SIGNED or REGISTERED
  purchase with no payments had NO UI to upload the registry deed or pay.
  Widened to `isStaged` (BOOKED|BBA_SIGNED|REGISTERED). This was a
  lifecycle blocker, not just a guidance gap — the card pointing at
  `#documents` would have been a false affordance without it.
- Wired `/m/land/[id]` to `resolveNextAction(role, perms)` server-side +
  `NextActionCardView` — copied procurement's exact pattern (role +
  override array, not `perms.includes()`).

### Full staged lifecycle proven live (then cleaned)

BOOKED → upload BBA → BBA_SIGNED → upload REGISTRY → REGISTERED →
payment ₹30L + ₹20L (overpay guard fired at ₹50L>cost; balance guard
fired at complete-with-₹20L-due) → COMPLETED. Stage auto-transitions on
doc upload. Fixture + payments + JEs + legal doc all deleted; SRG land
count back to 0 (pre-test state — SRG never had land rows).

### Remaining honest gap

- `/m/land` list page has no `listNext` rendering wired (FlowDef carries
  listNext def, but the list page doesn't consume it — same for several
  flows; NavSheet may pick it up via route map, `/m/land` → `landPurchase`
  registered).

### Land list page — listNext wired (Round 4 cont.)

- `/m/land` now renders the landPurchase listNext card: "N land
  purchase(s) awaiting documents" → `/m/land?f=booked`. Added
  `initialFilter` prop to MobileLandList + `searchParams` plumbing so
  the card deep-links to the booked chip (pre-selected + Clear button
  visible). Verified live: card renders, chip active, row filtered.
- Verified the detail card visually in the browser (390px): label,
  reason, and verb button render with correct anchors; chip + Payment
  Progress + doc uploaders all present on BOOKED.

## Round 4 — guidance layer complete (all 20 flows)

**landPurchase flow** — full lifecycle wired + proven live:

- FlowDef BOOKED→BBA_SIGNED→REGISTERED→COMPLETED/CANCELLED with role-aware `resolveNextAction` (not `perms.includes` — honors `*`/delegation).
- Anchors `#documents`/`#payment`/`#parcels` on real sections; widened `isBooked`→`isStaged` gates (BBA_SIGNED/REGISTERED were dead ends — couldn't reach registry upload or payment).
- Permless fallbacks for viewers; CANCELLED shows nothing.
- Live: BOOKED→BBA→BBA_SIGNED→REGISTRY→REGISTERED→₹30L+₹20L payments→COMPLETED; overpay + balance-before-complete guards fire; fixture cleaned.
- `/m/land` listNext card + `?f=booked` deep-link → filtered chip view.

**assetSale flow** — same pattern:

- PENDING→"Record the deposit" `#actions`; DEPOSIT_RECEIVED→"Collect or complete" `#actions`; COMPLETED→"Documents & receipts" `#documents`; CANCELLED→nothing. Viewer fallbacks on all.
- `/m/sales` listNext card ("N sales awaiting collection") → `?tab=collections` deep-link matching the tab badge count.
- **Root cause of earlier "card absent" mystery**: orphaned `next dev` on :3000 serving stale Turbopack bundle (`flowKeys:19` vs 20). `.next` wipe + clean restart fixed it — always verify `lsof -i :3000` listener PID matches the current wrapper before trusting a render.

Every defined flow now has a rendering site: detail cards on all 20 + listNext queues on land/sales/procurement/etc.

## Round 4b — deep-link same-page-nav fix + export/search/assistant proofs

**Bug: guidance-card deep links dead on same-page client nav.** `MobileSalesHub` and `MobileLandList` both snapshotted `searchParams`/server props into `useState` once — a same-page `<a href="?tab=collections">` / `?f=booked` navigation never re-synced the view/filter, so the card landed the user on the unchanged list (false affordance). Fixed with URL-as-source-of-truth (matching `quick-actions-bar.tsx`'s existing syncUrl pattern): `useEffect` re-syncs on param/prop change; tab/chip clicks `router.replace` the param so it can't go stale. Verified in-browser round trips both directions (card→collections, Pipeline→card; card→booked-filter, Clear→unfiltered).

**Export/print surface proven live:** trial-balance→real xlsx (8.7KB), inventory-value→CSV w/ real stock rows, Tally XML export→218 well-formed balanced vouchers (`SVCURRENTCOMPANY=SRG REALCON`) — the CA-handoff works. DPR print→HTML doc; cross-company print correctly 404s.

**Global search:** company-scoped, live rows, typed hrefs, honest empty state.

**Sahayak assistant:** Hinglish verified — "stock kitna hai"→real stock+locations, "aaj ki sales"→totals math correct w/ status emoji+action cards, "po approve karo"→asks which PO (never acts blind), unknown intent→graceful phrasing hints. This is the low-literacy-owner interface working as designed.

## Round 5 — user-mgmt/company lifecycle + useUrlFilter refactor

**User onboarding proven end-to-end (live HTTP+DB, fixtures cleaned):**

- POST /api/users: scope MANDATORY (no scopeless users); company-scope restricted to owner/admin/PD/FH/accountant (field roles→project/dept); temp password + mustChangePassword on first login.
- phone-password sign-in works; PATCH role SUPERVISOR→STORE_KEEPER tier-checked.
- Scope enforcement bidirectional: project-scoped storekeeper sees Godrej Park only, NOT apex center — owner sees all. Verified via /api/search.
- Deactivate → session dies instantly (401 on all endpoints).
- POST /api/users/bulk: per-row results — invalid role refused, in-file duplicate employeeCode refused, non-mgmt rows fail-closed to zero-project scope.

**Multi-company switching proven:** SRG→Pilot→Pilot data renders; switch to non-member company → 403; switch back → SRG data. Cookie `nirman-company-id` 30d.

**Refactor — deep-link state now uses `useUrlFilter`:** replaced hand-rolled useEffect+selectView (MobileSalesHub) and prop+effect+selectFilter (MobileLandList + server `?f` parse + `initialFilter` prop) with the codebase's own tested hook. ~25 fewer lines, no effect-flash, and a real guard: `?tab=deals` (the OTHER param consumer on /m/sales — quick-actions bar) can't force an invalid view. Verified live both directions; 32/32 hook+flow-map tests pass.

**Dev-server stability:** two competing dev-with-recovery wrappers + orphan next devs were the crash source (that's why :3001 died mid-verification). One clean server now on :3000.
