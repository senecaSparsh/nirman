# How the business actually runs (India)

> **The question this doc answers:** what does an Indian real-estate developer
> actually do, what forces shape their money and their calendar, and how much of
> that does this schema model?
>
> Read this before scoping anything in land, projects, sales, procurement or
> statutory compliance. It is the external-reality counterpart to
> `docs/source-material/USER_SESSION_BUSINESS_LOGIC.md` (which is the owner's
> voice) and to `DECISIONS.md` (which is the ranked backlog). If a claim here
> and a claim in the schema disagree, the schema is wrong — but check the
> reality first, because the schema is right more often than expected.

---

## 1. Three engines, one balance sheet

Builders run a combination of three businesses. Confusing them is the reason
most construction software fails at this segment.

| Engine                      | What it does                                      | Revenue                                                          | Dominant risk                                      |
| --------------------------- | ------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------- |
| **Land trading / plotting** | Buy land, subdivide, sell plots. No construction. | Plot price − land − conversion cost                              | Title defect, land-use conversion, slow absorption |
| **Development**             | Build apartments on owned or JDA land, sell units | Unit price − land − construction − approvals − finance − selling | Delay, overrun, RERA penalties                     |
| **Rent / commercial**       | Hold and lease                                    | Rent, escalating yearly                                          | Vacancy, tenant default                            |

The land arm is usually the **cash engine early** (low capital, fast turnover);
development is the **margin engine later** (3–5 year cycle, capital-locked).
Most mid-sized builders cross-subsidise one with the other.

Two structural consequences the product must never break:

1. **Land exists before a project does.** Land is bought years before it becomes
   a project, may sit idle, may be flipped as-is, may be subdivided. So
   `LandPurchase.projectId` must stay nullable and land must be a first-class
   standalone surface. (It is — see land hub / land detail.)
2. **One SPV per project is normal.** Companies are created per project for
   financing and RERA isolation, often under a parent holding company. The
   `Company.parentCompanyId` group model, and group-scoped transfers, are the
   legal shape of the business — not a convenience feature.

---

## 2. The money model — cash, not profit, is the constraint

Funding order in a typical residential project:

1. **Own equity / family capital** — 20–30%.
2. **Landowner contribution via JDA** — landowner contributes land for a share
   of built area or revenue (60:40 / 40:60 depending on market and land value).
   Registered agreement; landowner's capital gain is recognised at completion
   certificate under **s.45(5A)**; GST on TDR/FSI is payable by the developer
   under **reverse charge** to the extent of unsold units.
3. **Customer advances** — the dominant source. This is the defining feature of
   Indian residential development.
4. **Construction finance** — 60–70% of construction cost, roughly 10–13% for
   banks, 15–20%+ for land / private credit. Land is mostly NBFC / AIF funded.

### RERA deliberately broke the free use of buyer money

- **s.4(2)(l)(D):** 70% of realisations into a separate escrow account, withdrawn
  only in proportion to **certified** construction progress — certified by an
  **engineer, an architect and a practising CA**. Max withdrawal at any stage =
  total estimated project cost × certified completion proportion.
- **s.13:** no more than **10% of the flat's cost** collected as advance before a
  **registered** agreement for sale exists.
- **s.18:** interest on delay = SBI MCLR + 2% p.a.

So the developer's own collections are locked behind a certification gate, and
the CA's certificate is the key. The monthly certificate pack and the withdrawal
register are not accounting niceties — they are what keeps the company liquid.

**Modelled:** `EscrowWithdrawal` (per-project `withdrawalNo`, engineer/architect/
CA names, required signed-certificate HTTPS link, CA-certified cumulative
withdrawal limit, POSTED/VOID + void reason) posting Dr Cash / Cr Escrow `1060`.
Each new withdrawal is blocked if it would exceed either the ledgered balance or
the cumulative limit recorded from the attached certificate; the app does not
calculate a jurisdiction-specific Form-3 limit.

### The liquidity shape

```
Collections (70% escrowed)
 − construction spend (must keep moving to keep the CA certificate moving)
 − land dues / JDA consideration
 − approvals, fees, cess
 − selling cost (channel partner 1–2% + 18% GST, marketing)
 − construction-finance interest
 = free cash (funds the next project)
```

The squeeze: buyers pay on milestones, suppliers and contractors must be paid in
30–60 days (45-day statutory cap for MSME). RERA turned "borrow from the buyer"
into "prove you spent it before you touch it." Builders who plan around that
survive; the ones who don't stall mid-tower.

---

## 3. The paper war before the first slab

Approvals are the longest lead time in the business and the most common cause of
schedule slippage.

**A. Land due diligence** (not a form — an investigation)

- **Title**: unbroken 30-year chain of deeds (mother deed + every sale / gift /
  partition / release).
- **Revenue record** — state-specific and corroborative, _not_ conclusive of
  title: **7/12 Satbara** (MH/GJ), **Khata** (KA), **Patta** (TN), **Form 1/14**
  (Goa), **Khasra** (north).
- **Encumbrance Certificate (EC)**, 13–30 years, from the Sub-Registrar.
- **Mutation records** (Ferfar / Naam Parivartan) — did each transfer get recorded?
- **Land-use conversion** if agricultural (CLU / NALA / diversion). Buying
  un-converted agricultural land is the classic fatal error.
- **Ground survey** against FMB / TSLR / village map — boundaries, access,
  encroachment.
- **Litigation check**; ceiling / settlement status where relevant.

**B. Sanctions (project)**

1. Layout / subdivision approval.
2. Building plan sanction (map approval) — signed by owner + builder + architect
   - structural engineer.
3. NOCs: fire (above ~15 m commercial / ~18 m residential), **AAI NOCAS height
   clearance**, environmental clearance (larger projects / EIA), pollution board
   **Consent to Establish** → **Consent to Operate**, tree cutting, drainage,
   water, electricity, archaeological / heritage where applicable.
4. **Commencement Certificate (CC)** — legal permission to start.
5. **RERA registration** — required before marketing or selling (projects over
   500 sq m or 8 units). The gate for legally taking money.

**C. Completion**

Plinth certificate → **Occupancy Certificate (OC)** / Completion Certificate
(conforms to sanctioned plan, fit to occupy) → functional certificate → possession.

Approvals routinely take **18–36 months**; an OC can lag construction by a year.
Construction often starts on a CC while the OC is chased in parallel — but
handover without an OC is not legal.

**Modelled:** `LegalDocument` — 25 `LegalDocType`s from `OWNERSHIP_CERTIFICATE`
and `MUTATION_ENTRY` through `COMMENCEMENT_CERTIFICATE` and `RERA_REGISTRATION`
to `OCCUPANCY_CERTIFICATE` and `FUNCTIONAL_CERTIFICATE`, with `prerequisiteType`
chaining, `sortOrder` for the guided checklist, and expiry tracking
(`EXPIRED` / `RENEWAL_DUE`). Two naming notes: `NON_ENCUMBRANCE` is the EC, and
`LAND_SANCTION` is the CLU / land-use conversion order.

---

## 4. The sale lifecycle

```
Enquiry / lead (often broker-introduced)
 → Booking: token, unit blocked
 → Allotment letter
 → ATS (registered)  or  BBA (RERA's required form)
 → Construction-linked (CLP) or time-linked (TLP) or down-payment (DPP) plan
 → Demand notices per milestone
 → Home loan: tripartite agreement, tranche disbursement
 → Sale deed registration at Sub-Registrar (stamp duty + registration fee)
 → Possession + handover (OC in hand)
```

### Three things that break naive software

**(a) Booked ≠ sold.** Money before completion is a **customer deposit — a
liability**, not revenue. Revenue + COGS land when control transfers (registry
done). Recognising at booking inflates revenue by crores.
**Modelled:** `AssetSale.saleStage` PENDING → DEPOSIT_RECEIVED →
REGISTRY_PENDING → COMPLETED, `depositAmount` / `depositDate`, GL to Customer
Deposit; revenue only on completion.

**(b) Two registered documents, not one.** Either an **ATS** (registered, with a
number, used when full payment hasn't arrived or conversion/sanction is pending)
**or** the **sale deed**. Owner's words: _"either ATS or registry, not both — but
if ATS is done, registry is pending."_ Completion is gated on the registry
document existing.
**Modelled:** `atsNo` / `atsDate` / `atsDocumentUrl` / `atsAcceptToken` (buyer
e-acceptance), `bbaNo` / `bbaDate` / `bbaDocumentUrl`, `saleDeedNo` /
`registryDate` / `registryDocumentUrl` (required for completion),
`expectedRegistryDate`, and `registryPendingAt` which ages the paid-but-unregistered
queue — the queue that produces the most disputes.

**(c) The buyer's money arrives in tranches.** For under-construction purchases
the buyer's home loan is disbursed to the developer **in tranches tied to
construction milestones** under a **tripartite agreement** (buyer + developer +
lender). RBI requires disbursal linked to construction stages and bars upfront
disbursal; 80:20 / 75:25 subvention schemes are restricted and were litigated to
the Supreme Court.
**Modelled:** `homeLoanBank` / `homeLoanAmount` / `homeLoanSanctionNo` /
`homeLoanSanctionDate`.
**Not modelled:** the **tranche schedule** and the tripartite agreement — which
are the objects a builder actually chases. A builder chases the bank's tranche
release as a separate task from chasing the buyer. See §10.

### Payment plans

TLP (fixed dates) · DPP (large upfront, discount) · **CLP (tied to construction
milestones — the RERA standard)**, because it aligns payment with progress.
**Modelled:** `PaymentScheduleItem` with `wbsNodeId`, so a completed construction
milestone can raise the demand. This is the mechanism that makes CLP work —
"slab 4 done" in the plan becomes "demand #4 raised" in the sales ledger.

### Channel partner / broker economics

- **1–2% of agreement value** paid by the developer (not the buyer); 3–4% for
  launch or slow inventory; resale 1–2% each side.
- **GST 18%** on brokerage — creditable against output GST on under-construction
  sales.
- **TDS 194H at 2%** on commission, threshold ₹20,000/year per broker (post-Oct
  2024; was 5%).
- Paid in **collection-linked tranches** (commonly ~50% on booking realisation,
  30% on agreement, 20% on registration), so a late payout is effectively a loan
  to the developer.
- Disputes about _who introduced the buyer_ are the norm → empanelment,
  RERA agent registration, and source-to-booking attribution.

**Modelled:** `Broker` (name, phone, agency, `defaultCommissionPercent`),
`AssetSale.dealSource` / `brokerId` / `commissionAmount` / `commissionTds` /
`commissionIsPartOfDeal` / `commissionPaid`.
**Not modelled:** RERA agent registration, volume slabs, milestone payout
schedule, lead attribution. See §10.

### Stamp duty and registration

Paid by the **buyer**, state-determined, on the **higher of consideration or
circle rate**. Delhi as a concrete example: **6% male / 4% female**, plus **1%
registration fee** + ₹100 pasting. Other states run 5–8% combined. On a ₹1 crore
flat that is ₹4–8 lakh of separate buyer outflow — so "is stamp duty inside the
deal price or on top?" is a per-deal negotiation.
**Modelled:** `SaleTerm` / `SaleExpenseHead` (REGISTRY, STAMP_DUTY, TRANSFER,
LEASE_RENT, GST, OTHER) with `ExpenseBorneBy` CLIENT / SELLER / NA per head.

### GST on the sale

Since 01.04.2019: **1% affordable** (carpet ≤60 sq m metro / ≤90 sq m elsewhere,
value ≤₹45 L), **5% other residential**, both **without ITC**; commercial in a
residential project (≤15% carpet) 5%, other commercial 12% with ITC; **nil once
OC is issued** (ready-to-move is GST-free).

No ITC on the 5% is the killer: cement/steel/contractor GST is a _cost_. And if a
supplier invoice stays unpaid past **180 days**, **Rule 37** forces an ITC
reversal with interest, re-avail on payment. So **supplier payment ageing is a
tax control**, not just a collections nicety.

**Modelled:** `gstRate` / `gstAmount` on `AssetSale` and on
`PaymentScheduleItem`; GST heads in the sale-expense terms; the purchase-side
ITC in the GL.

---

## 5. The construction floor

### Labour is not employees

The builder employs few workmen directly. Work is done by a **thekedar** (labour
contractor) who brings his own **mistri** + helpers and is paid by measurement at
a rate (per sq ft / cum / quintal / running metre), often in cash, daily.

So there are **two parallel labour truths**:

1. **Payroll attendance** — the builder's own staff (supervisors, engineers,
   accountants, storekeepers, drivers, security). Marked in HR.
2. **Contract labour at site** — headcount per trade per day, recorded in the
   DPR so the work is evidenced; the money flows through **RA bills** against a
   work order, never payroll.

Do not conflate them. **Attendance is the control for own staff; the measurement
book and RA bill are the control for contract labour.**

Statutory overlay: **BOCW Act 1996** (10+ building workers; register within 60
days of starting work), **EPF/ESI** thresholds, and principal-employer liability
for contractor labour.

### Work order → RA bill → retention

```
Work Order (scope, rate, qty, terms)
 → Measurement Book (MB) — joint measurement, site engineer + contractor
 → RA (Running Account) Bill — cumulative work done less previous bills
      − retention (typically 5–10%, released on completion / after DLP)
      − TDS 194C (1% individual/HUF, 2% others) on gross
      − GST on the service
      − material issued to the contractor (recovered or free issue)
 → Payment
```

The MB is the legal evidence of work done — "MB entry" is the site phrase.
**Modelled:** `WorkOrder`, RA bills with retention + TDS, measurement-book
entries.

### The store and the gate

- **Inbound:** material arrives with a **challan** (delivery note: material,
  qty, vehicle number, sometimes e-way bill). The storekeeper **physically
  counts/weighs** — every cement bag, TMT count _and_ weight, sand by
  volume/weight. Then raises a **GRN**. Challan = supplier's dispatch claim;
  **GRN = the buyer's receiving proof**; invoice = billing basis. Three separate
  documents; the GRN date is the ITC date.
- **Outbound:** only against an approved **gate pass**, checked by security. This
  covers issues to work, inter-site transfers, supplier returns and **scrap** —
  the primary control against pilferage.
- **The classic fraud** is supplier–storekeeper collusion: challan says 500 bags,
  GRN records 500, 480 arrive, the difference is split. Hence: never "receive
  what the challan says."
- **Scrap has real value**: steel offcuts ₹30–40/kg, cement bags ₹5–8 each,
  copper ₹400–500/kg. Unaccounted scrap is a major leakage channel.

**Modelled:** `receiveGoods` accepting APPROVED POs (auto-flips to ORDERED in the
same transaction — because a truck can land before anyone clicks "Mark
ordered"), challan/vehicle/driver capture, physical quantity entry, gate-pass
lifecycle with exit confirmation, `ScrapGeneration` with valuation and a
`SCRAP_GENERATED` movement.

### Consumption and variance

Materials are 60–70% of direct cost. Standard wastage: cement 3–5%, TMT 3–5%,
tiles 7–10%, BIS codes for the material itself (IS 8112 cement, IS 1786 TMT,
IS 383 aggregates). Variance against a standard benchmark is how theft and bad
workmanship surface.
**Modelled:** `StandardConsumption` + DPR variance analysis + optional
auto-scrap generation.

---

## 6. Procurement — culture, not just process

```
Indent (requisition: spec + qty + need-by)
 → Approval (value-tiered)
 → ≥3 quotations (comparative statement, landed cost)
 → Winner selected → PO lines auto-filled at winning rates
 → Dispatch with challan + e-way bill
 → GRN (physical verification)
 → Supplier invoice (3-way match: PO vs GRN vs invoice)
 → Payment (30–60 day norm; 45-day MSME cap)
```

Indian-specific realities:

- **Rate contracts** carry most cement/steel buying — pre-negotiated rate for a
  material over a period, released against by PO. (`RateContract` modelled.)
- **Credit terms**: established vendors 30–60 days; new suppliers want advance or
  **PDC** (post-dated cheques). Small urgent buys bypass the PO entirely — hence
  Cash Purchase auto-receiving stock.
- **The 3-quote rule is cultural.** The owner repeats it more than anything else:
  no PO without quotes collected and compared. Enforced with a min-quotes gate,
  cheapest-by-landed-cost flagging, override with reason, waiver with reason, and
  winner-rate auto-fill.
- **Supplier TDS**: 194Q 0.1% on goods >₹50 L/yr; 194C contractors; 194I rent;
  194J professional; 194H commission. s.40A(3) disallows cash expense >₹10,000,
  which is why cheque/UPI/RTGS evidence matters.

---

## 7. The full statutory ledger

| Obligation                           | Rate / rule                                                                               | Trigger                                   |
| ------------------------------------ | ----------------------------------------------------------------------------------------- | ----------------------------------------- |
| GST — under-construction residential | 1% affordable / 5% other, **no ITC**                                                      | Sale before OC                            |
| GST — commercial                     | 5% (≤15% of RERA project) / 12% with ITC                                                  | Sale                                      |
| GST — brokerage                      | 18%                                                                                       | Channel partner invoice                   |
| GST — TDR/FSI                        | Reverse charge, on unsold units                                                           | JDA                                       |
| ITC reversal                         | Rule 37 — 180-day non-payment                                                             | Supplier unpaid >180 days                 |
| 80% registered-supplier rule         | ≥80% from registered dealers                                                              | 1%/5% scheme                              |
| **RERA escrow**                      | 70% of collections, certified withdrawal                                                  | Every project                             |
| **RERA pre-agreement cap**           | 10% of flat cost                                                                          | Booking                                   |
| RERA delay interest                  | SBI MCLR + 2% p.a.                                                                        | Late possession                           |
| **BOCW cess**                        | **1% of construction cost**; 2%/month interest on delay; self-assessment since 21.11.2025 | Every construction                        |
| Stamp duty + registration            | 4–8% combined, state-wise, higher of consideration/circle rate                            | Sale deed                                 |
| TDS 194-IA                           | 1% on property purchase ≥₹50 L (higher of consideration / stamp value)                    | Land or unit purchase                     |
| TDS 194Q                             | 0.1% on goods >₹50 L/yr                                                                   | Supplier payments                         |
| TDS 194C / 194I / 194J / 194H        | 1–2% / 10% / 10% / 2%                                                                     | Contractors, rent, professionals, brokers |
| EPF / ESI                            | Statutory thresholds                                                                      | Employees + contract labour               |
| Income tax — JDA                     | s.45(5A) capital gain at OC                                                               | Landowner share                           |
| Revenue recognition                  | Ind AS 115 — POC + significant financing component                                        | Statutory accounts                        |
| Returns                              | GSTR-1 / 3B / 9, TDS returns, advance tax                                                 | Monthly / quarterly / annual              |

**BOCW cess is the most under-provisioned line in the industry.** 1% of
construction cost, 2%/month interest, penalty up to the cess amount, and CAG
audits repeatedly find large non-realisation. On a ₹10 crore build that is ₹10
lakh plus interest — it belongs accrued project-by-project, not discovered at
assessment. Currently `D27 — not started`.

---

## 8. How it runs today — the baseline being replaced

- **Tally** for the books (near-universal; the CA's language).
- **Excel** for the sales register, payment tracker, stock sheet, labour muster,
  broker ledger, approvals checklist.
- **WhatsApp** for site photos, "cement aa gaya", approval asks, buyer queries,
  the thekedar's headcount.
- **A physical site diary** and a **measurement book** at site.
- **The CA** as the month-end reconciliation engine — and the person who finds
  the books don't match.

Where the stress actually is (from owner transcripts + the audit trail):

1. "How much cash do I have?" — no single answer; a mental model plus a parallel
   Excel. **The #1 daily anxiety.**
2. "Who owes me, and for how long?" — sales team's Excel vs the CA's books
   disagree on TDS, interest, partial payments.
3. "Did the material actually arrive?" — challan vs GRN vs invoice, unprovable
   after the fact.
4. "Where is this file stuck?" — a physical folder and a peon's memory.
5. "Who did what?" — the audit trail is WhatsApp.
6. "The buyer is calling." — status spread across four registers.
7. "The thekedar's bill is wrong." — the most bitter recurring site argument.
8. "Month-end." — days of CA time, answer arrives too late to act on.

Note what is **not** on that list: a missing feature. The stress is
**disagreement between registers**, **no single source of truth**, and **no proof
after the fact**. That is the product thesis, stated from the business side.

---

## 9. The Indian calendar

The year has a shape and software must know it:

- **Akshaya Tritiya / Gudi Padwa / Navratri / Diwali** — booking peaks; launches
  are timed to them; collections pushed hard in the festive quarter.
- **March** — FY end: advance tax, revenue-recognition decisions, collection
  push, audit. Books must be clean and locked.
- **Monsoon (Jun–Sep)** — RCC work disrupted, labour availability drops. Slippage
  is structural; RERA penalties don't care.
- **Harvest seasons** — labour migrates (Bihar/UP/Odisha corridors), crews shrink,
  thekedar advances spike.
- **April** — new FY, new budgets, escalation clauses on rent and rate contracts
  kick in.

Any "this month vs last month" dashboard without seasonality is misleading.

---

## 10. Reality → model: what is covered, what is genuinely absent

### Modelled faithfully

| Reality                                              | Model                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------- |
| Land standalone, later convertible to a project      | `LandPurchase` with nullable `projectId`                            |
| Freehold vs leasehold, one-time vs yearly lease rent | `landType`, `leaseType`, `leasePeriodYears`                         |
| %-based cost breakup with manual override            | base + lease rent + GST + registration + stamp duty + transfer duty |
| Recurring / future land costs (EDC, IDC, escalation) | `LandCostComponent` accrual engine                                  |
| Subdivision with area conservation, owner-only undo  | `LandPartition`, `LAND_UNPARTITION`                                 |
| Full NOC chain with prerequisites and expiry         | `LegalDocument` (25 types, `prerequisiteType`, `RENEWAL_DUE`)       |
| Booked ≠ sold; deposit is a liability                | `saleStage`, deposit GL, revenue on completion                      |
| ATS **or** registry, not both                        | `atsNo` / `saleDeedNo`, `expectedRegistryDate`, completion gate     |
| Construction-linked plans bound to construction      | `PaymentScheduleItem.wbsNodeId`                                     |
| Buyer TDS 194-IA on higher of price / stamp value    | `stampDutyValue`, `tdsAmount`, Form 16B, 26AS reconciliation        |
| Home loan capture                                    | `homeLoanBank/Amount/SanctionNo/SanctionDate`                       |
| Cost borne by client vs seller, per head             | `SaleExpenseHead` + `ExpenseBorneBy`                                |
| Broker commission + 194H TDS                         | `Broker`, `commissionTds`, `commissionIsPartOfDeal`                 |
| RERA 70% escrow, 3-signatory certificate             | `EscrowWithdrawal` + `ACCT.ESCROW`                                  |
| Rent with yearly escalation, tenant change           | `Tenancy.escalationPercent` / `escalationIntervalMonths`            |
| Indent → 3 quotes → PO → GRN → issue                 | quote engine + min-quotes gate + auto-fill                          |
| Thekedar work order, RA bill, retention, MB          | `WorkOrder`, RA bill, `MeasurementBook`                             |
| Per-location MAC, immutable movements                | `StockLocationItem` + `StockMovement`                               |
| Gate pass for every outbound movement                | gate-pass lifecycle with exit confirmation                          |
| Scrap as valued material                             | `ScrapGeneration` (`SCRAP_GENERATED`)                               |
| Standard consumption variance → auto scrap           | `StandardConsumption` + DPR variance                                |
| Contract labour headcount vs employee attendance     | `DprLaborLine` separate from `WorkerAttendance`                     |
| One SPV per project, group transfers                 | `parentCompanyId` + group transfer pricing                          |

### Genuinely absent (domain gaps, not UI-wiring gaps)

These are worth separating from the backlog's "almost everything is wiring"
finding. They are real missing models.

1. **JDA (Joint Development Agreement).** No model. Landowner area/revenue share,
   cost-allocation waterfall, s.45(5A) gain at OC, RCM on TDR — all absent. A
   builder who acquires land by JDA (very common) has no home for the _primary_
   deal structure. `LandPurchase.sellerName` cannot represent a share obligation.
2. **Channel partner as an entity.** `Broker` lacks RERA agent registration,
   volume slabs, milestone payouts, source-to-booking lead attribution.
3. **Home-loan tranche + tripartite agreement.** Sanction is captured; the
   tranche schedule that actually delivers the money is not.
4. **BOCW cess accrual.** `D27`, not started — and it carries a 2%/month interest
   meter.
5. **Allottee possession / handover.** `isPossessed` / `possessionDate` on land and
   project is **site** possession (do we control the land). Handing a specific
   unit to a specific buyer — snag list, handover checklist, meter readings, keys
   acknowledgment, possession letter — is a different object and is missing. It
   is the last mile of every sale.
6. **Sub-Registrar registration workflow.** Stamping and the document set are
   cost heads + an upload; the 2–6 week operational process per unit is untracked.
7. **Refund / transfer / surrender workflows.** `CANCELLED` statuses and a
   sale-cancel route exist (`verify-workflows` exercises it), but the _money
   side_ is unmodelled — refund computation, cancellation fees, transfer to
   family/third-party (different stamp-duty treatment), and unit surrender.
8. **Ind AS 115 revenue recognition.** Completion-based recognition is
   conservative and correct for management accounts, but statutory accounts need
   POC + significant-financing-component computation.
9. **RERA quarterly Form-3 / QPR pack.** `D28` core (escrow + certificates) is
   done; the quarterly filing pack is deferred.

### The honest completeness read

For a **land-and-development builder who buys land outright**, the schema is
~95% of the described business, as `DECISIONS.md` says. For a builder who
acquires via **JDA and sells through channel partners**, the practical figure is
closer to **70–85%** — because those are the two structures that segment runs on.
Both are additive, not architectural (a JDA is a share obligation + a waterfall;
a channel partner is a `Broker` with registration, slabs, payouts and
attribution) — but they should be tracked as domain gaps so they aren't
dismissed as "already modelled."

---

## 11. What this implies for the product

Given the above, the changes that would actually alter how the team works are
not features. They are consistency and proof:

1. **One answer to "how much cash do I have?"** — bank + escrow + cheques in hand
   - PDCs − supplier dues − statutory dues, with the bridge visible. The escrow is
     the owner's money but not his to spend, and that must be shown, not footnoted.
2. **One answer to "who owes me, and how late?"** — computed from the schedule and
   actual receipts, TDS-aware, with the RERA interest accrual.
3. **One answer to "what needs me today?"** — every approval including records
   with no creator.
4. **Proof of receipt that survives a dispute** — GRN with vehicle, driver,
   challan number, photo, signature. (Built.)
5. **The measurement book that ends the thekedar fight** — digital, jointly
   signed, RA bill computed from it. (Built — this is a bigger deal than any
   dashboard.)
6. **The approval file that tells you where it's stuck** — which NOC, which
   authority, days pending. Missing a festive launch costs a quarter.
7. **The buyer's timeline** — "your next payment is ₹X on Y, because slab 4
   completed on Z." Pre-emptive, not a demand after the due date. Removes most
   inbound buyer calls.
8. **A month-end that closes itself** — every register reconciling to the GL by
   construction, so the CA reviews instead of reconstructs.

The through-line: **in this business, trust is the product.** The builder's
anxiety is never "can the software do X" — it is "do the numbers agree, and can I
prove it." That is why `docs/TRUST-AUDIT-2026-10-24.md`'s conclusion — _everyone
can do the work, nobody can yet trust the summary_ — is the right diagnosis, and
why the fix is one owned computation per business fact rather than more modules.

---

_Schema claims verified against `packages/db/prisma/schema.prisma` on
2026-11-08: JDA absent (no model), Broker lacks registration/slabs/attribution,
BOCW cess absent (only a wage-multiplier comment), `isPossessed`/`possessionDate`
exist only on `Project` + `LandPurchase` (site possession, not allottee), no
Form-3/QPR model. Item 7 corrected: cancel statuses exist; the gap is
refund/transfer/surrender._

## Sources

- [RERA Act 2016 (India Code)](https://www.indiacode.nic.in/bitstream/123456789/2158/3/A2016-16.pdf)
- [MoHUA RERA FAQ](https://rera.mohua.gov.in/faqs.html)
- [GST Council 34th meeting — 1%/5% residential rates](https://www.pib.gov.in/PressReleasePage.aspx?PRID=1569106)
- [CGST Rule 37 — ITC reversal on non-payment](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter5/rule37_v1.00.html)
- [Section 194-IA — TDS on immovable property](https://www.incometaxindia.gov.in/w/tds-from-sum-paid-to-buy-an-immovable-property)
- [Joint Development Agreements / s.45(5A)](https://www.incometaxindia.gov.in/w/joint-development-agreements-jda-)
- [BOCW Cess Act 1996](https://labour.delhi.gov.in/it/building-and-other-construction-worker-welfare-cess-act-1996)
- [CAG audit — BOCW cess realisation](https://cag.gov.in/uploads/download_audit_report/2025/9-Chapter-4-0693e9ae0c42141.45446790.pdf)
- [KPMG — Ind AS 115 revenue recognition in real estate](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2025/09/chapter-1-revenue-recognition-in-realestate-companies.pdf.coredownload.pdf)
- [RBI Master Circular — Housing Finance](https://avantiscdnprodstorage.blob.core.windows.net/legalupdatedocs/16306/Master_Circular_Housing_Finance_APR012022.pdf)
- [Delhi — stamp duty and registration](https://revenue.delhi.gov.in/revenue/important-information-regarding-registration-property)
