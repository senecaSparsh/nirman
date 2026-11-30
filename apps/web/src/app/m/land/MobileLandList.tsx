"use client";

import { useState, useMemo } from "react";
import { useUrlFilter } from "@/lib/use-url-filter";
import { MobileLink as Link } from "@/components/mobile/mobile-link";
import {
  TrendingUp,
  CheckCircle2, PauseCircle, Split, Maximize, DollarSign, Building2,
  Banknote, MapPin,
} from "lucide-react";
import { formatCurrencyCompact, formatNumber } from "@/lib/utils";
import {
  MobileSearchHeader,
  MobileFilterIcon,
  MobileFab,
  MobileNoResults,
} from "@/components/mobile/v2/scaffold";
import { MobileExportShareIcons, type MobileColumnSpec } from "@/components/mobile/v2/export-share-bar";
import { MobileEmptyState } from "@/components/mobile/v2/primitives";
import { MobileNewLandDialog } from "./MobileNewLandDialog";
import { MobileLandWizard } from "./MobileLandWizard";
import { MobileLandPurchaseOrderDialog } from "./MobileLandPurchaseOrderDialog";
import type { ActionPermissions } from "@/lib/server";

interface ParcelItem {
  id: string;
  number: string;
  status: string;
  purpose?: "SELL" | "PROJECT" | "HOLD" | null;
  area: number;
  currentValuation: number;
  askingPrice: number | null;
  parentParcelId: string | null;
  childCount: number;
}

interface LandPurchaseItem {
  id: string;
  sellerName: string;
  sellerContact: string | null;
  purchaseDate: string;
  totalArea: number;
  areaUnit: string;
  totalCost: number;
  registryNo: string | null;
  location: string | null;
  projectId: string | null;
  projectName: string | null;
  mode?: "WHOLE" | "SUBDIVIDED" | "BOOKED" | null;
  landType?: "FREEHOLD" | "LEASEHOLD" | null;
  purchaseStage?: string | null;
  isPossessed?: boolean;
  parcelCount: number;
  availableCount: number;
  holdCount: number;
  reservedCount?: number;
  soldCount: number;
  partitionedCount: number;
  availableArea: number;
  unsoldValue: number;
  costBasis: number;
  valuationGain: number;
  parcels: ParcelItem[];
}

interface Portfolio {
  purchaseCount: number;
  totalArea: number;
  areaUnit: string;
  parcelCount: number;
  availableCount: number;
  holdCount: number;
  reservedCount?: number;
  soldCount: number;
  partitionedCount: number;
  availableArea: number;
  unsoldValue: number;
  costBasis: number;
}

const AREA_UNIT_SHORT: Record<string, string> = {
  SQFT: "sqft",
  SQM: "sqm",
  SQYD: "sqyd",
  ACRE: "acre",
  BIGHA: "bigha",
  KATHA: "katha",
  HECTARE: "ha",
};

/**
 * Land portfolio list — two vertical columns matching the desktop layout:
 * Whole (left) | Sub-divided (right). Each column has a header and a
 * vertical stack of cards. Cards don't carry a type badge since the
 * column itself tells you the classification.
 */
export function MobileLandList({
  items,
  portfolio,
  canManage,
  actions,
  projects,
  sellers,
  company,
  exportTitle,
  exportRows,
  exportColumns,
  exportSummary,
}: {
  items: LandPurchaseItem[];
  portfolio: Portfolio;
  canManage: boolean;
  actions?: ActionPermissions;
  projects: { id: string; name: string }[];
  sellers?: { id: string; name: string; phone?: string | null }[];
  company?: { id: string; name: string } | null;
  exportTitle?: string;
  exportRows?: Record<string, unknown>[];
  exportColumns?: MobileColumnSpec[];
  exportSummary?: string;
}) {
  const [query, setQuery] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [showWizard, setShowWizard] = useState(false);
  const [showBook, setShowBook] = useState(false);
  // ?f= deep link (next-action card) — URL is the source of truth even on
  // same-page client nav. Guard: an unrelated ?f value falls back to "all".
  const VALID_FILTERS = ["all", "booked", "possessed", "balance"] as const;
  const [f, setF] = useUrlFilter<string>("f", "all");
  const filter = (VALID_FILTERS as readonly string[]).includes(f) ? (f as (typeof VALID_FILTERS)[number]) : "all";

  // A purchase is "sub-divided" if it has been partitioned (root split into
  // sub-parcels) OR has more than 1 sellable parcel. "Whole" = single parcel.
  const isSubdivided = (p: LandPurchaseItem) =>
    p.partitionedCount > 0 || p.parcelCount > 1;

  const filtered = useMemo(() => {
    let result = items;
    // Apply filter chip
    if (filter === "booked") result = result.filter((p) => p.purchaseStage === "BOOKED" || p.purchaseStage === "BBA_SIGNED" || p.purchaseStage === "REGISTERED");
    else if (filter === "possessed") result = result.filter((p) => p.isPossessed);
    else if (filter === "balance") result = result.filter((p) => (p.purchaseStage === "BOOKED" || p.purchaseStage === "BBA_SIGNED" || p.purchaseStage === "REGISTERED") && !p.isPossessed);
    // Apply search query
    if (!query.trim()) return result;
    const q = query.toLowerCase();
    return result.filter(
      (p) =>
        p.sellerName.toLowerCase().includes(q) ||
        (p.location?.toLowerCase().includes(q) ?? false) ||
        (p.projectName?.toLowerCase().includes(q) ?? false) ||
        (p.registryNo?.toLowerCase().includes(q) ?? false),
    );
  }, [items, query, filter]);

  const wholeItems = filtered.filter((p) => !isSubdivided(p));
  const subdividedItems = filtered.filter((p) => isSubdivided(p));

  const unitShort = AREA_UNIT_SHORT[portfolio.areaUnit] ?? portfolio.areaUnit.toLowerCase();
  const totalParcels = portfolio.parcelCount + portfolio.partitionedCount;

  if (items.length === 0) {
    return (
      <>
        <MobileEmptyState
          icon={MapPin}
          title="No land purchases yet"
          hint={(actions?.canCreateLand ?? canManage) ? "Tap + to record your first land purchase" : "Land purchases will appear here once recorded."}
        />
        {(actions?.canCreateLand ?? canManage) ? (
          <>
            {/* Book Land (Token) — secondary action, sits above the FAB */}
            <button
              onClick={() => setShowBook(true)}
              className="fixed right-4 z-30 flex items-center gap-1.5 rounded-full shadow-lg text-m-body press pl-3 pr-4 py-2.5"
              style={{
                bottom: "calc(8.25rem + max(env(safe-area-inset-bottom), 0px))",
                backgroundColor: "var(--color-signal)",
                color: "var(--color-signal-foreground)",
                boxShadow: "0 4px 12px rgba(0,0,0,0.2)",
              }}
              aria-label="Book land with token"
            >
              <Banknote className="size-4" />
              <span className="text-m-caption font-bold">Book Land</span>
            </button>
            {/* New Land Purchase — primary FAB */}
            <MobileFab onClick={() => setShowWizard(true)} label="Record new land purchase" isOpen={showWizard} />
          </>
        ) : null}
        {showWizard && (
          <MobileLandWizard
            open={showWizard}
            onClose={() => setShowWizard(false)}
            projects={projects}
            sellers={sellers ?? []}
            company={company}
          />
        )}
        {showNew && (
          <MobileNewLandDialog
            open={showNew}
            onClose={() => setShowNew(false)}
            projects={projects}
          />
        )}
        {showBook && (
          <MobileLandPurchaseOrderDialog
            open={showBook}
            onClose={() => setShowBook(false)}
            projects={projects}
            sellers={sellers ?? []}
          />
        )}
      </>
    );
  }

  return (
    <div>
      {/* ── Portfolio summary — 4-column compact strip ── */}
      <div className="grid grid-cols-4 gap-1.5 mb-3">
        <SummaryStat
          label="Value"
          value={formatCurrencyCompact(portfolio.unsoldValue)}
        />
        <SummaryStat
          label="Area"
          value={`${formatNumber(portfolio.totalArea, 0)}`}
          unit={unitShort}
        />
        <SummaryStat
          label="Parcels"
          value={formatNumber(totalParcels, 0)}
        />
        <SummaryStat
          label="Avail"
          value={`${formatNumber(portfolio.availableArea, 0)}`}
          unit={unitShort}
        />
      </div>

      {/* ── Parcel status bar — proportional segments + legend ── */}
      {totalParcels > 0 ? (
        <div
          className="rounded-[0.5rem] border px-3 py-2.5 mb-3"
          style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
        >
          <div className="flex h-1.5 rounded-full overflow-hidden mb-2" style={{ backgroundColor: "var(--color-paper-2)" }}>
            {portfolio.availableCount > 0 ? (
              <div style={{ width: `${(portfolio.availableCount / totalParcels) * 100}%`, backgroundColor: "var(--color-go)" }} />
            ) : null}
            {portfolio.holdCount > 0 ? (
              <div style={{ width: `${(portfolio.holdCount / totalParcels) * 100}%`, backgroundColor: "var(--color-signal)" }} />
            ) : null}
            {portfolio.soldCount > 0 ? (
              <div style={{ width: `${(portfolio.soldCount / totalParcels) * 100}%`, backgroundColor: "var(--color-stop)" }} />
            ) : null}
            {portfolio.partitionedCount > 0 ? (
              <div style={{ width: `${(portfolio.partitionedCount / totalParcels) * 100}%`, backgroundColor: "var(--color-steel)" }} />
            ) : null}
          </div>
          <div className="flex items-center gap-2.5 text-m-caption font-semibold">
            <LegendDot color="var(--color-go)" label={`${portfolio.availableCount} avail`} />
            <LegendDot color="var(--color-signal)" label={`${portfolio.holdCount} hold`} />
            <LegendDot color="var(--color-stop)" label={`${portfolio.soldCount} sold`} />
            {portfolio.partitionedCount > 0 ? (
              <LegendDot color="var(--color-steel)" label={`${portfolio.partitionedCount} split`} />
            ) : null}
          </div>
        </div>
      ) : null}

      {/* ── Search ── */}
      <MobileSearchHeader
        query={query}
        onQueryChange={setQuery}
        placeholder="Search seller, location, project…"
        action={
          <div className="flex items-center gap-1 shrink-0">
            <MobileFilterIcon
              options={[
                { label: "All", value: "all" },
                { label: "Booked", value: "booked" },
                { label: "Balance Due", value: "balance" },
                { label: "Possessed", value: "possessed" },
              ]}
              active={filter}
              defaultValue="all"
              onChange={(v) => setF(v)}
            />
            {exportTitle && exportRows && exportColumns ? (
              <MobileExportShareIcons
                title={exportTitle}
                rows={exportRows}
                columns={exportColumns}
                summary={exportSummary}
              />
            ) : null}
          </div>
        }
        showClear={query !== "" || filter !== "all"}
        onClear={() => { setQuery(""); setF("all"); }}
      />

      {/* ── Two vertical columns: Whole | Sub-divided (matches desktop) ── */}
      {filtered.length === 0 ? (
        <MobileNoResults
          title={query ? "No matching land" : "No land purchases"}
          hint={query ? "Try a different search" : (actions?.canCreateLand ?? canManage) ? "Tap + to record your first land acquisition" : "Land acquisitions will appear here"}
        />
      ) : (
        <div>
          {(query || filter !== "all") && (
            <div className="flex items-center justify-end mb-1.5">
              <span
                className="text-m-label font-semibold"
                style={{ color: "var(--color-ink-500)" }}
              >
                {filtered.length} purchase{filtered.length !== 1 ? "s" : ""}
              </span>
            </div>
          )}
        <div className="grid grid-cols-2 gap-2 items-start">
          {/* ── Left column: Whole ── */}
          <div className="flex flex-col gap-2">
            <ColumnHeader
              icon={Maximize}
              label="Whole"
              count={wholeItems.length}
              color="var(--color-go)"
              hint="single parcel"
            />
            {wholeItems.length === 0 ? (
              <ColumnEmpty icon={Maximize} label="No whole land" />
            ) : (
              wholeItems.map((p) => (
                <PurchaseCard key={p.id} purchase={p} unitShort={unitShort} />
              ))
            )}
          </div>

          {/* ── Right column: Sub-divided ── */}
          <div className="flex flex-col gap-2">
            <ColumnHeader
              icon={Split}
              label="Sub-divided"
              count={subdividedItems.length}
              color="var(--color-steel)"
              hint="split into plots"
            />
            {subdividedItems.length === 0 ? (
              <ColumnEmpty icon={Split} label="No sub-divided" />
            ) : (
              subdividedItems.map((p) => (
                <PurchaseCard key={p.id} purchase={p} unitShort={unitShort} />
              ))
            )}
          </div>
        </div>
        </div>
      )}

      {/* ── FAB: New Land Purchase (opens guided wizard) ── */}
      {(actions?.canCreateLand ?? canManage) && (
        <>
          {/* Book Land (Token) — secondary action, sits above the FAB */}
          <button
            onClick={() => setShowBook(true)}
            className="fixed right-4 z-30 flex items-center gap-1.5 rounded-full shadow-lg text-m-body press pl-3 pr-4 py-2.5"
            style={{
              bottom: "calc(8.25rem + max(env(safe-area-inset-bottom), 0px))",
              backgroundColor: "var(--color-signal)",
              color: "var(--color-signal-foreground)",
              boxShadow: "0 4px 12px rgba(0,0,0,0.2)",
            }}
            aria-label="Book land with token"
          >
            <Banknote className="size-4" />
            <span className="text-m-caption font-bold">Book Land</span>
          </button>
          {/* New Land Purchase — primary FAB */}
          <MobileFab onClick={() => setShowWizard(true)} label="Record new land purchase" isOpen={showWizard} />
        </>
      )}

      {/* ── Guided Land Purchase Wizard (primary) ── */}
      {showWizard && (
        <MobileLandWizard
          open={showWizard}
          onClose={() => setShowWizard(false)}
          projects={projects}
          sellers={sellers ?? []}
          company={company}
        />
      )}

      {/* ── Simple Land Purchase Dialog (legacy/quick add) ── */}
      {showNew && (
        <MobileNewLandDialog
          open={showNew}
          onClose={() => setShowNew(false)}
          projects={projects}
        />
      )}

      {/* ── Book Land Purchase (token) dialog ── */}
      {showBook && (
        <MobileLandPurchaseOrderDialog
          open={showBook}
          onClose={() => setShowBook(false)}
          projects={projects}
          sellers={sellers ?? []}
        />
      )}
    </div>
  );
}

/* ─── Summary stat tile (4-column compact strip) ─── */
function SummaryStat({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div
      className="rounded-[0.375rem] border px-1.5 py-1.5"
      style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
    >
      <p className="text-m-caption font-semibold uppercase tracking-wide mb-0.5" style={{ color: "var(--color-ink-500)" }}>
        {label}
      </p>
      <p className="text-m-caption font-bold tabular-nums leading-tight truncate" style={{ color: "var(--color-ink-950)" }}>
        {value}
        {unit ? <span className="text-m-caption font-medium ml-0.5" style={{ color: "var(--color-ink-500)" }}>{unit}</span> : null}
      </p>
    </div>
  );
}

/* ─── Legend dot ─── */
function LegendDot({ color, label }: { color: string; label: string }) {
  const textColor = color === "var(--color-signal)" ? "var(--color-signal-dark)" : color;
  return (
    <span className="flex items-center gap-0.5" style={{ color: textColor }}>
      <span className="size-1.5 rounded-full" style={{ backgroundColor: color }} />
      {label}
    </span>
  );
}

/* ─── Column header — icon + label + count + hint ─── */
function ColumnHeader({
  icon: Icon,
  label,
  count,
  color,
  hint,
}: {
  icon: typeof Maximize;
  label: string;
  count: number;
  color: string;
  hint: string;
}) {
  return (
    <div className="flex items-center gap-1 mb-0.5">
      <Icon className="size-3 shrink-0" style={{ color }} />
      <span className="text-m-caption font-bold uppercase tracking-wide" style={{ color: "var(--color-ink-600)" }}>
        {label}
      </span>
      <span className="text-m-caption tabular-nums" style={{ color: "var(--color-ink-500)" }}>
        ({count})
      </span>
      <span className="text-m-caption truncate" style={{ color: "var(--color-ink-400)" }}>
        · {hint}
      </span>
    </div>
  );
}

/* ─── Column empty state ─── */
function ColumnEmpty({ icon: Icon, label }: { icon: typeof Maximize; label: string }) {
  return (
    <MobileEmptyState
      icon={Icon}
      title={label}
      size="compact"
    />
  );
}

/* ─── Purchase card — clean, no type badge (column tells you the type) ───
 * Structure:
 *   1. Name row  — location (bold, left) + Freehold/Leasehold (rightmost)
 *   2. Meta line — seller · project (merged, subtle)
 *   3. Metrics   — Area | Value (plain text, no boxes)
 *   4. Footer    — status counts + gain %
 */
function PurchaseCard({
  purchase: p,
  unitShort,
}: {
  purchase: LandPurchaseItem;
  unitShort: string;
}) {
  const gainPct = p.costBasis > 0
    ? Math.round((p.valuationGain / p.costBasis) * 100)
    : 0;
  const gainPositive = p.valuationGain >= 0;
  const isLeasehold = p.landType === "LEASEHOLD";

  return (
    <Link
      href={`/m/land/${p.id}`}
      className="block rounded-[0.5rem] border overflow-hidden active:scale-[0.99] transition-transform"
      style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
    >
      {/* 1. Name row — location (left) + Freehold/Leasehold (rightmost) */}
      <div className="px-2 pt-2">
        <div className="flex items-start justify-between gap-1.5">
          <p className="text-m-label font-bold leading-tight line-clamp-2 flex-1 min-w-0" style={{ color: "var(--color-ink-950)" }}>
            {p.location ?? p.sellerName}
          </p>
          <span
            className="shrink-0 inline-flex items-center gap-0.5 text-m-caption font-semibold leading-none mt-px"
            style={{ color: isLeasehold ? "var(--color-signal-dark)" : "var(--color-go)" }}
            title={isLeasehold ? "Leasehold" : "Freehold"}
          >
            <span className="size-1 rounded-full" style={{ backgroundColor: isLeasehold ? "var(--color-signal)" : "var(--color-go)" }} />
            {isLeasehold ? "Lease" : "Free"}
          </span>
        </div>
        {/* Stage + possession badges */}
        <div className="flex items-center gap-1 mt-1">
          {p.purchaseStage === "BOOKED" && (
            <span
              className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-m-caption font-bold"
              style={{ backgroundColor: "color-mix(in srgb, var(--color-signal) 12%, transparent)", color: "var(--color-signal-dark)" }}
            >
              BOOKED
            </span>
          )}
          {p.purchaseStage === "BBA_SIGNED" && (
            <span
              className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-m-caption font-bold"
              style={{ backgroundColor: "color-mix(in srgb, var(--color-steel) 12%, transparent)", color: "var(--color-steel)" }}
            >
              BBA SIGNED
            </span>
          )}
          {p.purchaseStage === "REGISTERED" && (
            <span
              className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-m-caption font-bold"
              style={{ backgroundColor: "var(--color-concrete)", color: "var(--color-ink-700)" }}
            >
              REGISTERED
            </span>
          )}
          {p.isPossessed && (
            <span
              className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-m-caption font-bold"
              style={{ backgroundColor: "color-mix(in srgb, var(--color-go) 12%, transparent)", color: "var(--color-go)" }}
            >
              POSSESSED
            </span>
          )}
        </div>
      </div>

      {/* 2. Meta line — seller · project (merged, subtle) */}
      <div className="px-2 pt-0.5 min-h-[0.75rem]">
        <div className="flex items-center gap-1 text-m-caption min-w-0" style={{ color: "var(--color-ink-500)" }}>
          <span className="truncate">{p.sellerName}</span>
          {p.projectName ? (
            <>
              <span style={{ color: "var(--color-ink-300)" }}>·</span>
              <span className="inline-flex items-center gap-0.5 shrink-0" style={{ color: "var(--color-steel)" }}>
                <Building2 className="size-1.5" />
                <span className="truncate max-w-[4.5rem]">{p.projectName}</span>
              </span>
            </>
          ) : null}
        </div>
      </div>

      {/* 3. Metrics — Area | Value (plain text, no boxes) */}
      <div className="px-2 pt-1.5 pb-1.5 flex items-baseline justify-between gap-2">
        <div className="min-w-0">
          <p className="text-m-caption font-semibold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
            Area
          </p>
          <p className="text-m-caption font-bold tabular-nums leading-tight" style={{ color: "var(--color-ink-950)" }}>
            {formatNumber(p.totalArea, 0)}
            <span className="text-m-caption font-medium ml-0.5" style={{ color: "var(--color-ink-500)" }}>{unitShort}</span>
          </p>
        </div>
        <div className="text-right min-w-0">
          <p className="text-m-caption font-semibold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
            Unsold val.
          </p>
          <p className="text-m-caption font-bold tabular-nums leading-tight" style={{ color: "var(--color-ink-950)" }}>
            {formatCurrencyCompact(p.unsoldValue)}
          </p>
        </div>
      </div>

      {/* 4. Footer — status counts + gain */}
      <div
        className="flex items-center gap-1.5 px-2 py-1"
        style={{ borderTop: "1px solid var(--color-line)", backgroundColor: "var(--color-paper-2)" }}
      >
        {p.availableCount > 0 ? (
          <span className="flex items-center gap-0.5 text-m-caption font-semibold" style={{ color: "var(--color-go)" }} title={`${p.availableCount} Available`}>
            <CheckCircle2 className="size-1.5" />
            {p.availableCount} Avail
          </span>
        ) : null}
        {p.holdCount > 0 ? (
          <span className="flex items-center gap-0.5 text-m-caption font-semibold" style={{ color: "var(--color-signal-dark)" }} title={`${p.holdCount} Hold`}>
            <PauseCircle className="size-1.5" />
            {p.holdCount} Hold
          </span>
        ) : null}
        {p.soldCount > 0 ? (
          <span className="flex items-center gap-0.5 text-m-caption font-semibold" style={{ color: "var(--color-stop)" }} title={`${p.soldCount} Sold`}>
            <DollarSign className="size-1.5" />
            {p.soldCount} Sold
          </span>
        ) : null}
        {p.partitionedCount > 0 ? (
          <span className="flex items-center gap-0.5 text-m-caption font-semibold" style={{ color: "var(--color-steel)" }} title={`${p.partitionedCount} Partitioned`}>
            <Split className="size-1.5" />
            {p.partitionedCount} Split
          </span>
        ) : null}

        {/* Gain — meaningless when nothing is left unsold; label by outcome */}
        {p.availableCount === 0 && ((p.soldCount ?? 0) + (p.reservedCount ?? 0)) > 0 ? (
          <span className="ml-auto text-m-caption font-bold" style={{ color: "var(--color-ink-700)" }}>
            {p.soldCount > 0 ? "Sold out" : "Reserved"}
          </span>
        ) : (
          <span
            className="ml-auto flex items-center gap-0.5 text-m-caption font-bold tabular-nums"
            style={{ color: gainPositive ? "var(--color-go)" : "var(--color-stop)" }}
          >
            <TrendingUp className="size-1.5" style={{ transform: gainPositive ? "none" : "scaleY(-1)" }} />
            {gainPct > 0 ? "+" : ""}{gainPct}%
          </span>
        )}
      </div>
    </Link>
  );
}
