#!/usr/bin/env node
/**
 * Coverage ledger generator.
 *
 * Reads scripts/coverage-registry.mjs (the declared map of workflows →
 * surfaces → proofs), validates EVERY claim against the repo, and writes
 * docs/COVERAGE.md — the requirement→proof truth table.
 *
 * Row status:
 *   PROVEN            ≥1 executable proof resolves, no drift
 *   MANUAL-ONLY       only proof is a doc/runbook pointer (weakest tier)
 *   WIRED-UNVERIFIED  surface(s) exist but NO proof → the visible gap list
 *   UNMAPPED          row declares no resolvable surface and no proof
 *   DRIFT             a declared path/proof does NOT resolve → registry claim
 *                     falsified (feature removed? registry wrong? investigate)
 *
 * Proof strength: verify/e2e > test > manual. The tier shown is the STRONGEST
 * resolved proof on the row.
 *
 * Usage:  node scripts/coverage-ledger.mjs [--check]
 *   --check   exit 1 if any row is DRIFT (for CI: registry must match repo)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { REGISTRY } from "./coverage-registry.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASES = {
  service: "packages/services/src",
  api: "apps/web/src/app/api",
  desktop: "apps/web/src/app",
  mobile: "apps/web/src/app/m",
};

const verifyFull = safeRead("scripts/verify-workflows-full.sh");
const verifyLive = safeRead("scripts/verify-workflows-live.sh");
const verifyText = verifyFull + "\n" + verifyLive;

function safeRead(p) {
  try {
    return readFileSync(join(ROOT, p), "utf8");
  } catch {
    return "";
  }
}
const exists = (p) => existsSync(join(ROOT, p));

/** Resolve one proof tuple → "ok" | "manual" | "missing" */
function resolveProof([kind, ref]) {
  switch (kind) {
    case "verify":
      return verifyText.includes(ref) ? "ok" : "missing";
    case "e2e":
    case "script":
      return exists(ref) ? "ok" : "missing";
    case "test": {
      const p = ref.includes("/") ? ref : `${BASES.service}/${ref}`;
      return exists(p) ? "ok" : "missing";
    }
    case "manual":
      return exists(ref) ? "manual" : "missing";
    default:
      return "missing";
  }
}
const proofPath = ([kind, ref]) =>
  kind === "verify" ? `verify:"${ref}"`
  : kind === "test" && !ref.includes("/") ? `${BASES.service}/${ref}`
  : ref;

/** Resolve one surface list → {ok, missing} */
function resolveSurface(kind, names = []) {
  const ok = [], missing = [];
  for (const n of names) (exists(`${BASES[kind]}/${n}`) ? ok : missing).push(n);
  return { ok, missing };
}

const rows = REGISTRY.map((row) => {
  const surfaces = {}, missingSurfaces = [];
  let surfaceCount = 0;
  for (const kind of Object.keys(BASES)) {
    const r = resolveSurface(kind, row[kind]);
    surfaces[kind] = r;
    missingSurfaces.push(...r.missing.map((m) => `${kind}:${m}`));
    surfaceCount += r.ok.length;
  }

  const proofs = (row.proofs ?? []).map((p) => ({ p, res: resolveProof(p) }));
  const okProofs = proofs.filter((x) => x.res === "ok");
  const manualProofs = proofs.filter((x) => x.res === "manual");
  const missingProofs = proofs.filter((x) => x.res === "missing");

  let status;
  if (missingSurfaces.length || missingProofs.length) status = "DRIFT";
  else if (okProofs.length) status = "PROVEN";
  else if (manualProofs.length) status = "MANUAL-ONLY";
  else if (surfaceCount) status = "WIRED-UNVERIFIED";
  else status = "UNMAPPED";

  const tier = okProofs.some((x) => x.p[0] === "verify" || x.p[0] === "e2e")
    ? "e2e"
    : okProofs.length ? "test"
    : manualProofs.length ? "manual" : "none";

  return { row, surfaces, missingSurfaces, proofs, okProofs, manualProofs, missingProofs, status, tier, surfaceCount };
});

const byStatus = (s) => rows.filter((r) => r.status === s);
const badge = { PROVEN: "🟢", "MANUAL-ONLY": "🟡", "WIRED-UNVERIFIED": "🟠", UNMAPPED: "⚪", DRIFT: "🔴" };

// ── Emit docs/COVERAGE.md ──
const now = new Date().toISOString().slice(0, 10);
const domains = [...new Set(rows.map((r) => r.row.domain ?? "misc"))];
const cell = (kind, r) => {
  const s = r.surfaces[kind];
  if (!s || (s.ok.length === 0 && s.missing.length === 0)) return "—";
  return s.ok.map(() => "✅").join("") + (s.missing.length ? ` ❌${s.missing.length}` : "") || "—";
};
const proofCell = (r) => {
  if (!r.proofs.length) return "—";
  const ok = r.okProofs.length, man = r.manualProofs.length, miss = r.missingProofs.length;
  return [ok && `${ok}✓`, man && `${man}doc`, miss && `${miss}✗`].filter(Boolean).join(" ");
};

let md = `# Coverage ledger — requirement → proof truth table

> **GENERATED — do not edit.** Run \`node scripts/coverage-ledger.mjs\` (or \`pnpm coverage\`).
> Edit \`scripts/coverage-registry.mjs\` to add/change rows. Protocol: \`docs/GAP-AUDIT-PROTOCOL.md\`.
>
> Generated ${now} from ${rows.length} registered workflows.

A row is **PROVEN** when its surfaces exist and at least one proof is linked. It does
not mean the proof passed in this run. Unit-test proofs (\`*.test.ts(x)\`) run in CI's
Unit Tests job. Playwright (\`e2e\`) and \`verify\` labels do not: they need a live stack
(\`pnpm verify:workflows\`, \`pnpm --filter web e2e\`). **WIRED-UNVERIFIED** rows are the
visible gap list: the feature exists but nothing proves it. **DRIFT** means the
registry claims a file that isn't there — investigate which side is wrong.

| Status | Count |
|---|---|
| 🟢 PROVEN | ${byStatus("PROVEN").length} |
| 🟡 MANUAL-ONLY | ${byStatus("MANUAL-ONLY").length} |
| 🟠 WIRED-UNVERIFIED | ${byStatus("WIRED-UNVERIFIED").length} |
| ⚪ UNMAPPED | ${byStatus("UNMAPPED").length} |
| 🔴 DRIFT | ${byStatus("DRIFT").length} |

`;

if (byStatus("DRIFT").length) {
  md += `## 🔴 Drift — declared but missing (fix the registry OR the code)\n\n`;
  for (const r of byStatus("DRIFT")) {
    md += `- **${r.row.id}** (${r.row.name})\n`;
    for (const m of r.missingSurfaces) md += `  - surface missing: \`${m}\`\n`;
    for (const x of r.missingProofs) md += `  - proof missing: \`${proofPath(x.p)}\`\n`;
  }
  md += `\n`;
}
if (byStatus("WIRED-UNVERIFIED").length || byStatus("UNMAPPED").length) {
  md += `## 🟠 Unverified — exists (or claimed) but nothing proves it\n\n`;
  for (const r of [...byStatus("WIRED-UNVERIFIED"), ...byStatus("UNMAPPED")]) {
    md += `- **${r.row.id}** — ${r.row.name} _(${r.row.req})_${r.row.notes ? ` — ${r.row.notes}` : ""}\n`;
  }
  md += `\n`;
}

md += `## Full matrix\n\n| | Workflow | Req source | Svc | API | Web | Mob | Proofs | Tier |\n|---|---|---|---|---|---|---|---|---|\n`;
for (const d of domains) {
  md += `| **${d.toUpperCase()}** | | | | | | | |\n`;
  for (const r of rows.filter((x) => (x.row.domain ?? "misc") === d)) {
    md += `| ${badge[r.status]} | **${r.row.id}** — ${r.row.name} | ${r.row.req} | ${cell("service", r)} | ${cell("api", r)} | ${cell("desktop", r)} | ${cell("mobile", r)} | ${proofCell(r)} | ${r.tier} |\n`;
  }
}
md += `\n`;

writeFileSync(join(ROOT, "docs/COVERAGE.md"), md);

// ── Console summary ──
console.log(`coverage: ${rows.length} workflows →`);
for (const s of ["PROVEN", "MANUAL-ONLY", "WIRED-UNVERIFIED", "UNMAPPED", "DRIFT"])
  console.log(`  ${badge[s]} ${s}: ${byStatus(s).length}`);
if (byStatus("DRIFT").length) {
  console.log(`\nDRIFT detail:`);
  for (const r of byStatus("DRIFT")) {
    console.log(`  ${r.row.id}: ${[...r.missingSurfaces, ...r.missingProofs.map((x) => proofPath(x.p))].join(", ")}`);
  }
}
console.log(`\nwrote docs/COVERAGE.md`);
if (process.argv.includes("--check") && byStatus("DRIFT").length) process.exit(1);
