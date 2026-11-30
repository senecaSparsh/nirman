# Gap-audit protocol — how we find real gaps without tracing logic

> **Purpose**: replace "reason about code until you feel confident" with a
> repeatable process whose output is _stored in artifacts and re-verifiable_.
> Companion pieces: `scripts/coverage-registry.mjs` (the declared map),
> `docs/COVERAGE.md` (the generated truth table), `docs/TESTING-AGENT-BRIEFS.md`
> (the live-app adversarial briefs this protocol complements).

## The one rule that makes this work

**Every finding from every agent is a hypothesis, not a verdict.** A claim of
"X is missing" or "X is broken" is falsified against source before it enters
the backlog. DECISIONS.md's #1 finding — most "gaps" are already wired — means
unverified brainstorm output is mostly noise. Round 2 exists to kill it.

## The artifacts (confidence lives here, not in chat)

| Artifact                                            | Role                                                            | Owner                          |
| --------------------------------------------------- | --------------------------------------------------------------- | ------------------------------ |
| `scripts/coverage-registry.mjs`                     | Declared map: workflow → requirement source → surfaces → proofs | whoever adds a feature         |
| `docs/COVERAGE.md`                                  | Generated truth table. Regenerate: `pnpm coverage`              | regenerated, never hand-edited |
| `docs/LAUNCH-BOARD.md`                              | The only work queue. Findings land here or they didn't happen   | session owner                  |
| `scripts/verify-workflows-full.sh`                  | Executable API-level proofs (labels are registry proof handles) | whoever closes a gap           |
| `apps/web/e2e/` + `packages/services/src/*.test.ts` | UI-level and unit-level proofs                                  | whoever closes a gap           |

Row statuses: 🟢 PROVEN (executable check exists) · 🟡 MANUAL-ONLY ·
🟠 WIRED-UNVERIFIED (exists, nothing proves it — the visible gap list) ·
⚪ UNMAPPED · 🔴 DRIFT (registry claims a path that isn't there — investigate
which side is wrong).

## The four rounds

### Round 0 — Inventory (deterministic, no agents)

`pnpm coverage`. The 🟠/⚪/🔴 sections are the starting gap list. If the
registry is missing entire features, add rows first — an unregistered feature
is invisible to every later round.

### Round 1 — Diverge (parallel agents, disjoint lenses)

Run agents in parallel. Each gets ONE lens and produces hypotheses only.
Over-lapping lenses are waste; give each a lane it owns.

| Lens                                        | Input                                                                                       | Question it answers                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **Transcript**                              | `docs/source-material/USER_SESSION_BUSINESS_LOGIC.md`, `docs/SRG_REALCON_TEAM_WORKFLOWS.md` | Which owner-stated requirements have no registry row / no proof?                  |
| **Persona**                                 | `docs/persona-findings/*.md` (7 personas)                                                   | Can each persona's real workday complete end-to-end?                              |
| **Competitor/domain**                       | `docs/competitor-map/`, Indian RE domain (RERA, TDS, e-invoice, RA bills, retention)        | What's genuinely missing vs already-decided-dormant?                              |
| **Code-completeness**                       | Schema state machines + route map                                                           | Which mandatory sequences can a user skip? Which API routes have no registry row? |
| **Cross-module**                            | Service layer + GL posting                                                                  | Which mutations fail to propagate (issue→job-costing, sale→revenue, payroll→GL)?  |
| **Live-app** _(optional, needs dev server)_ | `docs/TESTING-AGENT-BRIEFS.md` agents A–H                                                   | What breaks when a real user drives it?                                           |

**Finding format** (rigid — Round 2 parses these):

```
FINDING
TYPE: missing-feature | unverified | sequence-skip | dead-surface | propagation-gap
WORKFLOW: <registry id, or NEW: proposed-id>
CLAIM: <one sentence>
EVIDENCE: <exact files/sections checked>
SEVERITY: pilot-blocker | high | medium | low
SOURCE: <lens + doc section>
```

### Round 2 — Falsify (the round everyone skips; do not skip it)

For each Round-1 finding, an agent (or the session owner) answers: _against
the actual schema/service/UI, is this true?_ Specifically:

- `missing-feature` → grep schema.prisma + `packages/services/src` + the API
  route tree. Found wired? Reclassify as `unverified` (needs a proof, not a build).
- `unverified` → confirmed if no proof resolves for that workflow's surfaces.
- `sequence-skip` → confirmed only by pointing to the transition that lacks a
  guard (file + function), not by "the UI allows it" (UI may hide what the API blocks).
- `dead-surface` → confirmed only if no live caller exists.

Kill rate expectation: ~half of Round-1 output dies here. That's the point.

### Round 3 — Prioritize and file

Dedupe survivors, rank (owner-voice > pilot-blocker > parity — the DECISIONS.md
rule), and append to `docs/LAUNCH-BOARD.md` **Next** or **Later** with one line
each + the evidence pointer. Nothing lives in chat.

### Round 4 — Close with proof

A gap closes ONLY by adding a row element, not by a claim:

- new/changed workflow → add/update the registry row
- fix verified → add the executable proof: a `verify` label, an e2e spec, or a
  service test — then `pnpm coverage` shows the row go 🟢
- `sequence-skip` fix → prefer making the state impossible (service guard / DB
  constraint) over adding a test — an impossible state needs no re-checking

## When to run it

- **Full cycle**: before a pilot, after any merge that touches >1 module, monthly max.
- **Round 0 only**: every session start — 10 seconds, tells you where you stand.
- **After any feature work**: update the registry row in the same commit.

## What this does NOT do

Internal audit can only answer "missing vs intended" and "broken vs working."
It cannot answer "wrong vs what the market needs" — only pilot users can
(LAUNCH-BOARD Next #8, the pilot dry run, is the highest-value item on the
board for exactly this reason). Don't add rounds to compensate for a missing
pilot; run the pilot.
