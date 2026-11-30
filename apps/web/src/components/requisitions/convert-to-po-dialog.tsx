"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Trophy, AlertTriangle, Upload } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { SelectWithCreate } from "@/components/ui/select-with-create";
import { SupplierFormDialog } from "@/components/procurement/supplier-form-dialog";
import { QuoteUploadDialog } from "./quote-upload-dialog";
import { formatCurrency, formatNumber, toNum} from "@/lib/utils";
import type { RequisitionDetail } from "@/lib/types";

type SupplierOption = { id: string; name: string };
type LocationOption = {
  id: string;
  name: string;
  type: "CENTRAL_WAREHOUSE" | "COMPANY_WAREHOUSE" | "PROJECT_SITE" | "DEPARTMENT";
  projectId: string | null;
};

export function ConvertToPoDialog({
  open,
  onOpenChange,
  requisition,
  suppliers,
  locations,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  requisition: RequisitionDetail | null;
  suppliers: SupplierOption[];
  locations: LocationOption[];
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [supplierId, setSupplierId] = useState("");
  const [scope, setScope] = useState<"COMPANY" | "PROJECT">("PROJECT");
  const [locationId, setLocationId] = useState("");
  const [expectedDate, setExpectedDate] = useState("");
  const [notes, setNotes] = useState("");
  const [lineCosts, setLineCosts] = useState<Record<string, string>>({});
  // Local copy so freshly created suppliers appear without router.refresh
  const [localSuppliers, setLocalSuppliers] = useState<SupplierOption[]>(suppliers);
  useEffect(() => { setLocalSuppliers(suppliers); }, [suppliers]);

  // Quote gate state
  const [quoteUploadOpen, setQuoteUploadOpen] = useState(false);
  const [waiving, setWaiving] = useState(false);
  const [waiveReason, setWaiveReason] = useState("");
  const [showWaiveInput, setShowWaiveInput] = useState(false);

  const quotes = requisition?.quotes;
  const quoteGateMet = quotes ? (quotes.gateSatisfied || quotes.waived) : true;

  async function onWaiveQuotes() {
    if (!requisition) return;
    if (!waiveReason.trim()) return toast.error("Enter a reason for waiving the quote requirement");
    setWaiving(true);
    try {
      const res = await fetch(`/api/requisitions/${requisition.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "waiveQuotes", reason: waiveReason.trim(), waiveReason: waiveReason.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to waive quotes");
      toast.success("Quote requirement waived");
      setShowWaiveInput(false);
      setWaiveReason("");
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setWaiving(false);
    }
  }

  // Auto-fill line costs from last purchase rate when dialog opens
  useEffect(() => {
    if (open && requisition) {
      // Auto-set scope from LCI recommendation if available
      if (requisition.lciDecision?.recommendedScope) {
        setScope(requisition.lciDecision.recommendedScope);
      }
      // Pre-fill supplier from first line's preferred supplier
      const firstPreferred = requisition.lines.find((l) => l.preferredSupplier)?.preferredSupplier;
      if (firstPreferred) {
        setSupplierId(firstPreferred.id);
      }
      const prefilled: Record<string, string> = {};
      for (const line of requisition.lines) {
        if (line.lastRate && line.lastRate > 0) {
          prefilled[line.materialId] = String(line.lastRate);
        }
      }
      setLineCosts(prefilled);
      // Default expected date to today + 7 days
      setExpectedDate((cur) => cur || new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
    }
  }, [open, requisition]);

  // Auto-select first available location when scope changes or dialog opens
  useEffect(() => {
    if (open && requisition) {
      const scoped = locations.filter((l) =>
        scope === "COMPANY" ? l.type === "COMPANY_WAREHOUSE" : l.type === "PROJECT_SITE",
      );
      // If current location is not in the scoped list, auto-select the first one
      if (scoped.length > 0 && !scoped.some((l) => l.id === locationId)) {
        setLocationId(scoped[0]!.id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-run when scope or open changes
  }, [open, scope, requisition]);

  function fillAllFromLastRate() {
    if (!requisition) return;
    const prefilled: Record<string, string> = {};
    for (const line of requisition.lines) {
      if (line.lastRate && line.lastRate > 0) {
        prefilled[line.materialId] = String(line.lastRate);
      }
    }
    setLineCosts(prefilled);
    toast.success("Filled all line costs from last purchase rate");
  }

  // Filter locations by scope
  const availableLocations = locations.filter((l) =>
    scope === "COMPANY" ? l.type === "COMPANY_WAREHOUSE" : l.type === "PROJECT_SITE",
  );

  function onScopeChange(s: "COMPANY" | "PROJECT") {
    setScope(s);
    // Auto-select first available location for the new scope
    const scoped = locations.filter((l) =>
      s === "COMPANY" ? l.type === "COMPANY_WAREHOUSE" : l.type === "PROJECT_SITE",
    );
    setLocationId(scoped[0]?.id ?? "");
  }

  // Compute line totals + grand total
  const lineTotals = requisition
    ? requisition.lines.map((l) => {
        const cost = Number(lineCosts[l.materialId] ?? 0);
        return { ...l, lineTotal: l.qtyRequested * cost };
      })
    : [];
  const grandTotal = lineTotals.reduce((s, l) => s + toNum(l.lineTotal), 0);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!requisition) return;
    if (!supplierId) return toast.error("Select a supplier");
    if (!locationId) return toast.error("Select a destination location");

    const costs: Record<string, number> = {};
    for (const line of requisition.lines) {
      const cost = Number(lineCosts[line.materialId] ?? 0);
      if (cost <= 0) return toast.error(`Enter unit cost for ${line.materialName}`);
      costs[line.materialId] = cost;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/requisitions/${requisition.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "convert",
          supplierId,
          procurementScope: scope,
          destinationLocationId: locationId,
          lineCosts: costs,
          expectedDate: expectedDate || null,
          notes: notes.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to convert indent");
      toast.success(`PO ${data.poNumber} created from indent ${requisition.reqNumber}`, {
        description: "Approve the PO to mark it ordered. The app doesn't contact the supplier.",
        action: {
          label: "View in Procurement",
          onClick: () => router.push("/procurement"),
        },
      });
      onOpenChange(false);
      // Reset form
      setSupplierId(""); setLocationId(""); setExpectedDate(""); setNotes("");
      setLineCosts({});
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setSaving(false);
    }
  }

  if (!requisition) return null;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Convert Indent to PO"
      description={`${requisition.reqNumber} · ${requisition.projectName}${requisition.phaseName ? ` · ${requisition.phaseName}` : ""}`}
      className="max-w-3xl"
    >
      <form onSubmit={onSubmit} className="space-y-3">
        {/* LCI recommendation banner */}
        {requisition.lciDecision && (
          <div className="rounded-md border border-brand/30 bg-brand/5 px-3 py-2 text-caption">
            <span className="font-medium text-brand">Logistics Recommendation:</span>{" "}
            Ship to{" "}
            <span className="font-semibold">
              {requisition.lciDecision.recommendedScope === "PROJECT" ? "Project Site" : "Central Warehouse"}
            </span>
            {" "}(threshold: {requisition.lciDecision.threshold}). You can override this below.
          </div>
        )}

        {/* Quote gate — show status + inline unblock paths */}
        {quotes && !quoteGateMet && (
          <div className="rounded-md border border-warning/40 bg-warning/5 px-3 py-2.5 space-y-2">
            <div className="flex items-center gap-2 text-caption">
              <AlertTriangle className="size-3.5 text-warning shrink-0" />
              <span className="font-medium text-warning">Quote gate not met</span>
              <Badge variant="warning">{quotes.count}/{quotes.minRequired} quotes</Badge>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setQuoteUploadOpen(true)}>
                <Upload className="size-3.5" /> Upload quotes
              </Button>
              {!showWaiveInput ? (
                <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setShowWaiveInput(true)}>
                  Waive with reason
                </Button>
              ) : (
                <div className="flex items-center gap-2 w-full">
                  <Input aria-label="Reason for waiving quote requirement"
                    placeholder="Reason for waiving quote requirement…"
                    value={waiveReason}
                    onChange={(e) => setWaiveReason(e.target.value)}
                    className="text-caption"
                  />
                  <Button type="button" size="sm" onClick={onWaiveQuotes} disabled={waiving}>
                    {waiving ? "Waiving…" : "Confirm waive"}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => { setShowWaiveInput(false); setWaiveReason(""); }}>
                    Cancel
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}
        {quotes && quoteGateMet && quotes.count > 0 && (
          <div className="flex items-center gap-2 text-caption text-muted-foreground">
            <Trophy className="size-3.5 text-warning" />
            <span>{quotes.count}/{quotes.minRequired} quotes collected</span>
            {quotes.waived && <span className="text-muted-foreground">· waived: {quotes.waivedReason ?? "no reason"}</span>}
            {quotes.selected && (
              <span>· selected: <span className="font-medium text-foreground">{quotes.selected.supplierName}</span> ({formatCurrency(quotes.selected.landedTotal)})</span>
            )}
          </div>
        )}

        {/* Header fields */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Supplier *</Label>
            <SelectWithCreate
              value={supplierId}
              onChange={setSupplierId}
              required
              placeholder="Select supplier…"
              createLabel="supplier"
              options={localSuppliers.map((s) => ({ value: s.id, label: s.name }))}
              renderCreateDialog={({ open: o, onCreated, onClose }) => (
                <SupplierFormDialog open={o} onOpenChange={onClose} onCreated={(e) => { setLocalSuppliers((p) => [...p, { id: e.id, name: e.label ?? "" }]); onCreated(e); }} supplier={null} />
              )}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Procurement Scope</Label>
            <Select aria-label="Procurement Scope" value={scope} onChange={(e) => onScopeChange(e.target.value as "COMPANY" | "PROJECT")}>
              <option value="PROJECT">Project (direct to site)</option>
              <option value="COMPANY">Company (central warehouse)</option>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Destination Location *</Label>
            <Select aria-label="Destination Location" value={locationId} onChange={(e) => setLocationId(e.target.value)} required>
              <option value="" disabled>Select location…</option>
              {availableLocations.map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Expected Date</Label>
            <Input aria-label="Expected Date" type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} />
          </div>
        </div>

        {/* Line items with unit cost inputs */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label>Line Costs</Label>
            <Button type="button" variant="outline" size="sm" onClick={fillAllFromLastRate}>
              Use Last Rate
            </Button>
          </div>
          <div className="rounded-md border">
            <Table>
              <THead>
                <TR className="hover:bg-transparent">
                  <TH>Material</TH>
                  <TH className="text-right">Qty Requested</TH>
                  <TH className="text-right">Unit Cost</TH>
                  <TH className="text-right">Line Total</TH>
                </TR>
              </THead>
              <TBody>
                {requisition.lines.map((l) => {
                  const cost = Number(lineCosts[l.materialId] ?? 0);
                  const lineTotal = l.qtyRequested * cost;
                  return (
                    <TR key={l.id}>
                      <TD>
                        <div className="font-medium">{l.materialName}</div>
                        <div className="font-mono text-caption text-muted-foreground">{l.materialCode}</div>
                        {l.lastRate && l.lastRate > 0 && (
                          <div className="text-caption text-muted-foreground">
                            Last: {formatCurrency(l.lastRate)}{l.lastRateDate ? ` · ${new Date(l.lastRateDate).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}` : ""}
                          </div>
                        )}
                      </TD>
                      <TD className="text-right tnum">{formatNumber(l.qtyRequested, 3)} {l.unit}</TD>
                      <TD className="text-right">
                        <Input aria-label="Line Costs"
                          type="number"
                          step="0.01"
                          min="0"
                          placeholder="0.00"
                          value={lineCosts[l.materialId] ?? ""}
                          onChange={(e) => setLineCosts((c) => ({ ...c, [l.materialId]: e.target.value }))}
                          className="ml-auto w-28 text-right"
                          required
                        />
                      </TD>
                      <TD className="text-right font-medium tnum">{formatCurrency(lineTotal)}</TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </div>
          <div className="flex justify-end gap-4 text-body">
            <span className="text-base tnum">Grand Total: <strong>{formatCurrency(grandTotal)}</strong></span>
          </div>
        </div>

        {/* Notes */}
        <div className="space-y-1.5">
          <Label htmlFor="c-notes">Notes</Label>
          <Textarea
            id="c-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Converting…" : "Convert to PO"}
          </Button>
        </div>
      </form>

      {/* Quote upload — opened from the quote gate banner */}
      <QuoteUploadDialog
        open={quoteUploadOpen}
        onOpenChange={setQuoteUploadOpen}
        requisitionId={requisition.id}
        reqNumber={requisition.reqNumber}
        requisitionLines={requisition.lines.map((l) => ({
          materialId: l.materialId,
          materialCode: l.materialCode,
          materialName: l.materialName,
          unit: l.unit,
          qtyRequested: l.qtyRequested,
        }))}
        suppliers={localSuppliers}
        materials={requisition.lines.map((l) => ({ id: l.materialId, code: l.materialCode, name: l.materialName, unit: l.unit }))}
        onUploaded={() => router.refresh()}
      />
    </Dialog>
  );
}