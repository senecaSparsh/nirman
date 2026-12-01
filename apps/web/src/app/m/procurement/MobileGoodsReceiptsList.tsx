"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { PackageCheck, ChevronRight } from "lucide-react";
import { formatDate } from "@/lib/utils";
import {
  MobileSectionTitle,
  MobileStatusBadge,
  MobileEmptyState,
} from "@/components/mobile/v2/primitives";
import {
  MobileSearchHeader,
  MobileNoResults,
} from "@/components/mobile/v2/scaffold";

export type GoodsReceiptListItem = {
  id: string;
  purchaseOrderId: string;
  poNumber: string;
  supplierName: string;
  locationName: string;
  receiptDate: string;
  inspectionStatus: string;
  challanNumber: string | null;
  lineCount: number;
  receivedByName: string | null;
};

type InspectionFilter = "ALL" | "PENDING" | "PASSED" | "FAILED";

const FILTER_CHIPS: { label: string; value: InspectionFilter }[] = [
  { label: "All", value: "ALL" },
  { label: "Pending inspection", value: "PENDING" },
  { label: "Passed", value: "PASSED" },
  { label: "Failed", value: "FAILED" },
];

/**
 * Cross-PO goods-receipts archive — the receiving history a storekeeper or
 * procurement lead needs without remembering which PO a challan came against.
 * Desktop has /goods-receipts as a standalone surface; on mobile the archive
 * lives here as a procurement-hub tab. Rows deep-link into the PO where the
 * receipt's full detail (lines, inspection, bill matching) already lives.
 */
export function MobileGoodsReceiptsList({ items }: { items: GoodsReceiptListItem[] }) {
  const [query, setQuery] = useState("");
  const [inspectionFilter, setInspectionFilter] = useState<InspectionFilter>("ALL");

  const filtered = useMemo(() => {
    let result = items;
    if (inspectionFilter !== "ALL") {
      result = result.filter((r) => r.inspectionStatus === inspectionFilter);
    }
    if (query.trim()) {
      const q = query.toLowerCase();
      result = result.filter(
        (r) =>
          r.poNumber.toLowerCase().includes(q) ||
          r.supplierName.toLowerCase().includes(q) ||
          (r.challanNumber?.toLowerCase().includes(q) ?? false) ||
          r.locationName.toLowerCase().includes(q),
      );
    }
    return result;
  }, [items, query, inspectionFilter]);

  if (items.length === 0) {
    return (
      <MobileEmptyState
        icon={PackageCheck}
        title="No receipts yet"
        description="Goods receipts appear here as material arrives against purchase orders."
      />
    );
  }

  return (
    <div className="space-y-3">
      <MobileSearchHeader
        query={query}
        onQueryChange={setQuery}
        placeholder="Search PO, supplier, challan, location…"
      />
      <div className="flex flex-wrap gap-2">
        {FILTER_CHIPS.map((chip) => (
          <button
            key={chip.value}
            type="button"
            onClick={() => setInspectionFilter(chip.value)}
            className="rounded-full px-3 py-1 text-m-caption font-medium transition-colors"
            style={{
              backgroundColor: inspectionFilter === chip.value ? "var(--color-ink-950)" : "var(--color-paper)",
              color: inspectionFilter === chip.value ? "var(--color-paper)" : "var(--color-ink-600)",
              border: "1px solid var(--color-border)",
            }}
          >
            {chip.label}
          </button>
        ))}
      </div>
      <MobileSectionTitle>{filtered.length} receipts</MobileSectionTitle>
      {filtered.length === 0 ? (
        <MobileNoResults query={query} />
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {filtered.map((r) => (
            <Link
              key={r.id}
              href={`/m/procurement/${r.purchaseOrderId}`}
              className="flex items-center gap-3 px-3.5 py-3 transition-colors active:bg-subtle"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="truncate text-m-body font-semibold" style={{ color: "var(--color-ink-950)" }}>
                    {r.poNumber}
                  </p>
                  <MobileStatusBadge status={r.inspectionStatus} />
                </div>
                <p className="mt-0.5 truncate text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                  {r.supplierName} · {r.locationName}
                </p>
                <p className="mt-0.5 text-m-caption" style={{ color: "var(--color-ink-400)" }}>
                  {formatDate(new Date(r.receiptDate))}
                  {r.challanNumber ? ` · Challan ${r.challanNumber}` : ""}
                  {` · ${r.lineCount} item${r.lineCount === 1 ? "" : "s"}`}
                  {r.receivedByName ? ` · by ${r.receivedByName}` : ""}
                </p>
              </div>
              <ChevronRight className="size-4 shrink-0" style={{ color: "var(--color-ink-300)" }} />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
