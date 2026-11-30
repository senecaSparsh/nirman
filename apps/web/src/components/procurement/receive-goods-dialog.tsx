"use client";

import {useState, useEffect} from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {Package, ChevronDown, ChevronRight, Truck, Scale} from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea, Select } from "@/components/ui/input";
import { EditableGrid, type EditableColumn } from "@/components/ui/editable-grid";
import { formatCurrency, formatEnumLabel, formatNumber } from "@/lib/utils";
import type { PurchaseOrderDetail } from "@/lib/types";

type RecvLine = {
  lineId: string;
  materialId: string;
  materialName: string;
  unit: string;
  baseUnit: string;
  uomConversionFactor: number | null;
  isLotTracked: boolean;
  qtyOrdered: number;
  qtyReceived: number;
  remaining: number;
  defaultCost: number;
  qtyToReceive: string;
  unitCost: string;
  weightReceived: string;
  lotNumber: string;
};

/** Column definitions for the receive-goods editable grid. */
const recvColumns: EditableColumn<RecvLine>[] = [
  {
    key: "materialName",
    label: "Material",
    type: "readonly",
    width: "1fr",
  },
  {
    key: "qtyOrdered",
    label: "Ordered",
    type: "readonly",
    align: "right",
    format: (v) => formatNumber(v as number, 3),
  },
  {
    key: "remaining",
    label: "Remaining",
    type: "readonly",
    align: "right",
    format: (v) => formatNumber(v as number, 3),
  },
  {
    key: "weightReceived",
    label: "Weight (KG)",
    type: "number",
    align: "right",
    step: "0.001",
    min: 0,
    placeholder: "—",
    width: "100px",
    format: (v) => v ? formatNumber(Number(v), 3) : "",
  },
  {
    key: "qtyToReceive",
    label: "Qty to Receive",
    type: "number",
    align: "right",
    step: "0.001",
    min: 0,
    placeholder: "0",
    width: "110px",
    format: (v) => v ? formatNumber(Number(v), 3) : "",
  },
  {
    key: "unitCost",
    label: "Unit Cost (₹)",
    type: "number",
    align: "right",
    step: "0.01",
    min: 0,
    width: "110px",
    format: (v) => v ? formatCurrency(Number(v)) : "",
  },
  {
    key: "lineTotal",
    label: "Line Total",
    type: "computed",
    align: "right",
    compute: (r) => (Number(r.qtyToReceive) || 0) * (Number(r.unitCost) || 0),
    format: (v) => formatCurrency(v as number),
  },
];

export function ReceiveGoodsDialog({
  open,
  onOpenChange,
  po,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  po: PurchaseOrderDetail | null;
}) {
  const router = useRouter();
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  // Build receive lines from PO lines that still have remaining qty
  const [lines, setLines] = useState<RecvLine[]>([]);

  // ── Delivery details (collapsible) ──
  const [showDelivery, setShowDelivery] = useState(false);
  const [gateEntryNo, setGateEntryNo] = useState("");
  const [challanNo, setChallanNo] = useState("");
  const [invoiceNo, setInvoiceNo] = useState("");
  const [deliveryMode, setDeliveryMode] = useState("");
  const [vehicleNumber, setVehicleNumber] = useState("");
  const [vehicleType, setVehicleType] = useState("");
  const [driverName, setDriverName] = useState("");
  const [driverPhone, setDriverPhone] = useState("");
  const [transporterName, setTransporterName] = useState("");
  // Weighbridge
  const [wbTicketNo, setWbTicketNo] = useState("");
  const [wbGross, setWbGross] = useState("");
  const [wbTare, setWbTare] = useState("");
  const [wbNet, setWbNet] = useState("");
  // Unloading + shortage
  const [unloadingSlipNo, setUnloadingSlipNo] = useState("");
  const [unloadingLocation, setUnloadingLocation] = useState("");
  const [unloadingRemarks, setUnloadingRemarks] = useState("");
  const [gateInAt, setGateInAt] = useState("");
  const [maxArrival, setMaxArrival] = useState("");
  useEffect(() => {
    if (open) {
      const d = new Date();
      d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
      setMaxArrival(d.toISOString().slice(0, 16));
    }
  }, [open]);
  const [shortageRemarks, setShortageRemarks] = useState("");
  const [receivingPhotoUrl, setReceivingPhotoUrl] = useState("");

  // Populate receivable lines as soon as the dialog opens — previously this
  // ran on form `onFocus`, so the grid stayed empty until the user happened
  // to click inside the form (and the dialog looked broken).
  useEffect(() => {
    if (open && po && lines.length === 0) {
      setLines(
        po.lines
          .filter((l) => l.remaining > 0)
          .map((l) => ({
            lineId: l.id,
            materialId: l.materialId,
            materialName: l.materialName,
            unit: l.unit,
            baseUnit: l.baseUnit,
            uomConversionFactor: l.uomConversionFactor,
            isLotTracked: l.isLotTracked,
            qtyOrdered: l.qtyOrdered,
            qtyReceived: l.qtyReceived,
            remaining: l.remaining,
            defaultCost: l.unitCost,
            qtyToReceive: "",
            unitCost: String(l.unitCost),
            weightReceived: "",
            lotNumber: "",
          })),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, po]);

  // Intercept grid changes to auto-calc qty from weight
  function handleGridChange(newRows: RecvLine[]) {
    setLines(newRows.map((r) => {
      if (r.uomConversionFactor && r.uomConversionFactor > 0 && r.weightReceived) {
        const wt = Number(r.weightReceived);
        if (wt > 0) {
          return { ...r, qtyToReceive: (wt / r.uomConversionFactor).toFixed(3) };
        }
      }
      return r;
    }));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!po) return;
    const toReceive = lines.filter((l) => Number(l.qtyToReceive) > 0);
    if (toReceive.length === 0) return toast.error("Enter a quantity to receive for at least one line");
    // Mirrors the API contract — a receipt with zero proof can't be audited.
    const hasProof =
      gateEntryNo.trim().length > 0 ||
      challanNo.trim().length > 0 ||
      wbTicketNo.trim().length > 0 ||
      unloadingSlipNo.trim().length > 0 ||
      receivingPhotoUrl.trim().length > 0;
    if (!hasProof) {
      return toast.error("Add proof of delivery — gate pass no., challan no., kanta parchi no., unloading slip, or a receiving photo URL");
    }

    // Validate no over-receipt
    for (const l of toReceive) {
      if (Number(l.qtyToReceive) > l.remaining) {
        return toast.error(`Cannot receive ${l.qtyToReceive} ${l.unit} of ${l.materialName} — only ${l.remaining} remaining`);
      }
      // Lot-tracked materials must have a lot number
      if (l.isLotTracked && !l.lotNumber.trim()) {
        return toast.error(`Lot/Batch number required for ${l.materialName} (lot-tracked material)`);
      }
    }

    // Validate weighbridge consistency
    if (wbGross && wbTare) {
      const g = Number(wbGross);
      const t = Number(wbTare);
      if (!isNaN(g) && !isNaN(t) && t > g) {
        return toast.error("Tare weight cannot exceed gross weight");
      }
    }

    setSaving(true);
    try {
      const isHandCarry = deliveryMode === "HAND_CARRY";
      const res = await fetch(`/api/purchase-orders/${po.id}/receive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          notes: notes.trim() || null,
          lines: toReceive.map((l) => ({
            purchaseOrderLineId: l.lineId,
            materialId: l.materialId,
            qtyReceived: Number(l.qtyToReceive),
            unitCost: Number(l.unitCost) || 0,
            lotNumber: l.lotNumber.trim() || undefined,
          })),
          // Gate entry / dispatch docs
          gatePassNo: gateEntryNo.trim() || undefined,
          challanNumber: challanNo.trim() || undefined,
          invoiceNumber: invoiceNo.trim() || undefined,
          // Delivery mode
          deliveryMode: deliveryMode || undefined,
          // Vehicle/transport — skip for hand carry
          vehicleType: isHandCarry ? undefined : (vehicleType || undefined),
          vehicleNumber: isHandCarry ? undefined : (vehicleNumber.trim() || undefined),
          driverName: isHandCarry ? undefined : (driverName.trim() || undefined),
          driverPhone: isHandCarry ? undefined : (driverPhone.trim() || undefined),
          transporterName: deliveryMode === "THIRD_PARTY" ? (transporterName.trim() || undefined) : undefined,
          // Weighbridge (kanta parchi)
          weighbridgeTicketNo: wbTicketNo.trim() || undefined,
          grossWeight: wbGross ? Number(wbGross) : undefined,
          tareWeight: wbTare ? Number(wbTare) : undefined,
          netWeight: wbNet ? Number(wbNet) : undefined,
          // Unloading + shortage
          gateInAt: gateInAt ? new Date(gateInAt).toISOString() : undefined,
          unloadedAt: gateInAt ? new Date(gateInAt).toISOString() : undefined,
          unloadingSlipNo: unloadingSlipNo.trim() || undefined,
          unloadingLocation: unloadingLocation.trim() || undefined,
          unloadingRemarks: unloadingRemarks.trim() || undefined,
          shortageRemarks: shortageRemarks.trim() || undefined,
          receivingPhotoUrl: receivingPhotoUrl.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to receive goods");

      // Build a detailed confirmation toast with stock landing info
      const receivedSummary = toReceive
        .map((l) => `${l.qtyToReceive} ${l.unit} ${l.materialName}`)
        .join(", ");
      const isProjectScoped = po.procurementScope === "PROJECT" && po.projectId;
      toast.success(`GRN done — PO is now ${data.newStatus}`, {
        description: `${receivedSummary} → ${po.destinationLocation.name}`,
        action: {
          label: isProjectScoped ? "Issue to Project" : "View Stock Movements",
          onClick: () => router.push(isProjectScoped ? `/stock?issue=1&project=${po.projectId}` : "/stock?tab=movements"),
        },
      });
      onOpenChange(false);
      // Reset all form fields
      setLines([]);
      setNotes("");
      setGateEntryNo(""); setChallanNo(""); setInvoiceNo("");
      setDeliveryMode(""); setVehicleNumber(""); setVehicleType("");
      setDriverName(""); setDriverPhone(""); setTransporterName("");
      setWbTicketNo(""); setWbGross(""); setWbTare(""); setWbNet("");
      setUnloadingSlipNo(""); setUnloadingLocation(""); setUnloadingRemarks(""); setShortageRemarks(""); setReceivingPhotoUrl(""); setGateInAt("");
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setSaving(false);
    }
  }

  if (!po) return null;
  // APPROVED counts too — receiving an APPROVED PO auto-marks it ORDERED
  // (the truck's arrival proves the order was communicated).
  const canReceive = po.status === "ORDERED" || po.status === "PARTIAL" || po.status === "APPROVED";
  const receivableLines = po.lines.filter((l) => l.remaining > 0);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => { onOpenChange(o); if (!o) { setLines([]); setNotes(""); setGateEntryNo(""); setChallanNo(""); setInvoiceNo(""); setDeliveryMode(""); setVehicleNumber(""); setVehicleType(""); setDriverName(""); setDriverPhone(""); setTransporterName(""); setWbTicketNo(""); setWbGross(""); setWbTare(""); setWbNet(""); setUnloadingSlipNo(""); setUnloadingLocation(""); setUnloadingRemarks(""); setShortageRemarks(""); setReceivingPhotoUrl(""); setGateInAt(""); } }}
      title={`Make GRN — ${po.poNumber}`}
      description={`Supplier: ${po.supplier.name} · Receiving at: ${po.destinationLocation.name}`}
      className="max-w-2xl"
    >
      {!canReceive ? (
        <div className="space-y-3">
          <p className="text-body text-muted-foreground">
            This PO is in status <strong>{formatEnumLabel(po.status)}</strong>. Goods can only be
            received against POs that are Approved, Ordered or Partial.
          </p>
          <div className="flex gap-2">
            <a href={`/procurement/${po.id}`} className="inline-flex">
              <Button variant="default" size="sm">
                {po.status === "DRAFT" ? "Approve / Order this PO →" : "View PO →"}
              </Button>
            </a>
            <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          </div>
        </div>
      ) : receivableLines.length === 0 ? (
        <div className="space-y-3">
          <p className="text-body text-muted-foreground">All lines on this PO have been fully received.</p>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-3">
          {lines.length > 0 && (
            <>
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setLines((ls) => ls.map((l) => ({
                      ...l,
                      qtyToReceive: l.remaining > 0 ? String(l.remaining) : "",
                    })));
                    toast.success("Filled all remaining quantities");
                  }}
                >
                  Receive All Remaining
                </Button>
              </div>
              <div className="rounded-lg border border-border overflow-hidden">
                <EditableGrid
                  rows={lines}
                  onChange={handleGridChange}
                  columns={recvColumns}
                  getRowId={(r) => r.lineId}
                  sumColumns={["qtyToReceive", "lineTotal"]}
                  className="max-h-[50vh]"
                />
              </div>
              {lines.some((l) => l.uomConversionFactor && l.uomConversionFactor > 0) && (
                <p className="text-xs text-muted-foreground">
                  💡 Enter weight in the &quot;Weight&quot; column — qty auto-calculates from the material&apos;s UOM conversion factor (e.g., 5000 KG ÷ 50 = 100 BAG).
                </p>
              )}
              {/* Lot/Batch numbers for lot-tracked materials */}
              {lines.filter((l) => l.isLotTracked && Number(l.qtyToReceive) > 0).length > 0 && (
                <div className="rounded-md border border-border/60 bg-muted/20 p-3 space-y-2">
                  <div className="flex items-center gap-1.5 text-sm font-medium">
                    <Package className="size-3.5 text-muted-foreground" />
                    Lot / Batch Numbers
                  </div>
                  <p className="text-xs text-muted-foreground">Required for lot-tracked materials — used for expiry tracking and FIFO issuance.</p>
                  {lines.filter((l) => l.isLotTracked && Number(l.qtyToReceive) > 0).map((l) => (
                    <div key={l.lineId} className="flex items-center gap-2">
                      <span className="text-sm text-foreground min-w-0 flex-1 truncate">{l.materialName}</span>
                      <span className="text-xs text-muted-foreground tnum">{l.qtyToReceive} {l.unit}</span>
                      <Input aria-label="Lines"
                        type="text"
                        placeholder="Lot/Batch #"
                        value={l.lotNumber}
                        onChange={(e) => setLines((ls) => ls.map((rl) => rl.lineId === l.lineId ? { ...rl, lotNumber: e.target.value } : rl))}
                        className="font-mono text-sm w-40"
                      />
                    </div>
                  ))}
                </div>
              )}
              {/* Compact impact strip — receiving value + GST at a glance */}
              {(() => {
                const recvLines = lines.filter((l) => Number(l.qtyToReceive) > 0);
                if (recvLines.length === 0) return null;
                // Compute GST per-line — PO lines may have different GST rates
                let subtotal = 0, gst = 0;
                for (const l of recvLines) {
                  const lineSub = (Number(l.qtyToReceive) || 0) * (Number(l.unitCost) || 0);
                  const poLine = po.lines.find((pl) => pl.materialId === l.materialId);
                  const rate = poLine?.gstRate ?? 0;
                  subtotal += lineSub;
                  gst += lineSub * rate / 100;
                }
                const total = subtotal + gst;
                return (
                  <div className="flex items-center justify-end gap-2 text-caption text-muted-foreground">
                    <span className="tnum">{recvLines.length} line{recvLines.length !== 1 ? "s" : ""}</span>
                    <span className="text-muted-foreground/40">·</span>
                    <span className="tnum">Subtotal <span className="font-semibold text-foreground">{formatCurrency(subtotal)}</span></span>
                    {gst > 0 && (
                      <>
                        <span className="text-muted-foreground/40">·</span>
                        <span className="tnum">GST <span className="font-semibold text-foreground">{formatCurrency(gst)}</span></span>
                      </>
                    )}
                    <span className="text-muted-foreground/40">·</span>
                    <span className="tnum font-semibold text-foreground">{formatCurrency(total)}</span>
                    <span className="text-muted-foreground">→ {po.destinationLocation.name}</span>
                  </div>
                );
              })()}
            </>
          )}
          <div className="space-y-1.5">
            <Label>GRN notes</Label>
            <Textarea aria-label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Optional — any additional remarks" />
          </div>

          {/* ── Delivery details (collapsible) ── */}
          <button
            type="button"
            onClick={() => setShowDelivery((v) => !v)}
            className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
          >
            {showDelivery ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
            <Truck className="size-4" />
            Delivery details
            {(gateEntryNo || challanNo || vehicleNumber || wbTicketNo) ? (
              <span className="ml-1 text-xs font-bold text-success">✓ filled</span>
            ) : null}
          </button>

          {showDelivery && (
            <div className="space-y-3 rounded-lg border border-border p-3 bg-muted/30">
              {/* Gate entry + challan + invoice */}
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <Label className="text-xs">Gate Entry No.</Label>
                  <Input aria-label="Gate Entry No"
                    placeholder="GE-2026-081"
                    value={gateEntryNo}
                    onChange={(e) => setGateEntryNo(e.target.value)}
                    className="font-mono text-sm mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">Challan No.</Label>
                  <Input aria-label="Supplier dispatch no"
                    placeholder="Supplier dispatch no."
                    value={challanNo}
                    onChange={(e) => setChallanNo(e.target.value)}
                    className="font-mono text-sm mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">Invoice No.</Label>
                  <Input aria-label="Supplier invoice no"
                    placeholder="Supplier invoice no."
                    value={invoiceNo}
                    onChange={(e) => setInvoiceNo(e.target.value)}
                    className="font-mono text-sm mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">Goods arrived at (actual)</Label>
                  <Input aria-label="Goods arrived at"
                    type="datetime-local"
                    value={gateInAt}
                    max={maxArrival}
                    onChange={(e) => setGateInAt(e.target.value)}
                    className="text-sm mt-1"
                  />
                  <p className="text-[10px] text-muted-foreground mt-0.5">Only if goods came earlier — entry time is auto-saved</p>
                </div>
              </div>

              {/* Delivery mode */}
              <div>
                <Label className="text-xs">Delivery Mode</Label>
                <Select aria-label="Delivery Mode"
                  value={deliveryMode}
                  onChange={(e) => setDeliveryMode(e.target.value)}
                  className="mt-1"
                >
                  <option value="">Select…</option>
                  <option value="SUPPLIER_VEHICLE">Supplier Vehicle</option>
                  <option value="OWN_VEHICLE">Own Vehicle</option>
                  <option value="THIRD_PARTY">3rd Party Transport</option>
                  <option value="HAND_CARRY">Hand Carry</option>
                </Select>
              </div>

              {/* Vehicle details — hidden for hand carry */}
              {deliveryMode && deliveryMode !== "HAND_CARRY" && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label className="text-xs">Vehicle No.</Label>
                    <Input aria-label="Vehicle Number"
                      placeholder="MH-12-AB-1234"
                      value={vehicleNumber}
                      onChange={(e) => setVehicleNumber(e.target.value)}
                      className="font-mono text-sm mt-1"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Vehicle Type</Label>
                    <Select aria-label="Vehicle Type"
                      value={vehicleType}
                      onChange={(e) => setVehicleType(e.target.value)}
                      className="mt-1"
                    >
                      <option value="">Select…</option>
                      <option value="TRUCK">Truck</option>
                      <option value="TEMPO">Tempo</option>
                      <option value="PICKUP">Pickup</option>
                      <option value="TRACTOR">Tractor</option>
                      <option value="MINI_TRUCK">Mini Truck</option>
                      <option value="OTHER">Other</option>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">Driver Name</Label>
                    <Input aria-label="Driver name"
                      placeholder="Driver name"
                      value={driverName}
                      onChange={(e) => setDriverName(e.target.value)}
                      className="text-sm mt-1"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Driver Phone</Label>
                    <Input aria-label="Driver Phone"
                      placeholder="9876543210"
                      value={driverPhone}
                      onChange={(e) => setDriverPhone(e.target.value)}
                      className="font-mono text-sm mt-1"
                    />
                  </div>
                  {deliveryMode === "THIRD_PARTY" && (
                    <div className="col-span-2">
                      <Label className="text-xs">Transporter Name</Label>
                      <Input aria-label="Transport company name"
                        placeholder="Transport company name"
                        value={transporterName}
                        onChange={(e) => setTransporterName(e.target.value)}
                        className="text-sm mt-1"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Weighbridge (kanta parchi) — for bulk materials */}
              <div className="border-t border-border pt-2">
                <div className="flex items-center gap-1.5 mb-1.5">
                  <Scale className="size-3.5 text-muted-foreground" />
                  <Label className="text-xs">Weighbridge (Kanta Parchi)</Label>
                  <span className="text-xs text-muted-foreground">— for bulk materials</span>
                </div>
                <div className="grid grid-cols-4 gap-2">
                  <div>
                    <Label className="text-xs">Slip No.</Label>
                    <Input aria-label="Wb Ticket No"
                      placeholder="KP-001"
                      value={wbTicketNo}
                      onChange={(e) => setWbTicketNo(e.target.value)}
                      className="font-mono text-sm mt-1"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Gross (kg)</Label>
                    <Input aria-label="Wb Gross"
                      type="number"
                      step="0.001"
                      min="0"
                      placeholder="0"
                      value={wbGross}
                      onChange={(e) => {
                        setWbGross(e.target.value);
                        const g = Number(e.target.value);
                        const t = Number(wbTare);
                        if (wbTare && !isNaN(g) && !isNaN(t) && g - t >= 0) setWbNet(String(g - t));
                      }}
                      className="text-right text-sm mt-1"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Tare (kg)</Label>
                    <Input aria-label="Wb Tare"
                      type="number"
                      step="0.001"
                      min="0"
                      placeholder="0"
                      value={wbTare}
                      onChange={(e) => {
                        setWbTare(e.target.value);
                        const g = Number(wbGross);
                        const t = Number(e.target.value);
                        if (wbGross && !isNaN(g) && !isNaN(t) && g - t >= 0) setWbNet(String(g - t));
                      }}
                      className="text-right text-sm mt-1"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Net (kg)</Label>
                    <Input aria-label="Wb Net"
                      type="number"
                      step="0.001"
                      min="0"
                      placeholder="0"
                      value={wbNet}
                      onChange={(e) => setWbNet(e.target.value)}
                      className="text-right text-sm mt-1"
                    />
                  </div>
                </div>
              </div>

              {/* Unloading + Shortage */}
              <div className="border-t border-border pt-2">
                <div className="flex items-center gap-1.5 mb-1.5">
                  <Package className="size-3.5 text-muted-foreground" />
                  <Label className="text-xs">Unloading & Shortage</Label>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label className="text-xs">Unloading Slip No.</Label>
                    <Input aria-label="Nloading Slip No"
                      placeholder="US-2024-001"
                      value={unloadingSlipNo}
                      onChange={(e) => setUnloadingSlipNo(e.target.value)}
                      className="font-mono text-sm mt-1"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Unloading Location</Label>
                    <Input aria-label="Nloading Location"
                      placeholder="Bay 1, Yard A…"
                      value={unloadingLocation}
                      onChange={(e) => setUnloadingLocation(e.target.value)}
                      className="text-sm mt-1"
                    />
                  </div>
                </div>
                <div className="mt-2">
                  <Label className="text-xs">Unloading Remarks</Label>
                  <Textarea aria-label="Damage during unloading, stacking notes"
                    placeholder="Damage during unloading, stacking notes…"
                    value={unloadingRemarks}
                    onChange={(e) => setUnloadingRemarks(e.target.value)}
                    rows={2}
                    className="mt-1"
                  />
                </div>
                <div className="mt-2">
                  <Label className="text-xs">Shortage Remarks</Label>
                  <Textarea aria-label="Shortages, missing items, quantity discrepancies"
                    placeholder="Shortages, missing items, quantity discrepancies…"
                    value={shortageRemarks}
                    onChange={(e) => setShortageRemarks(e.target.value)}
                    rows={2}
                    className="mt-1"
                  />
                </div>
                <div className="mt-2">
                  <Label className="text-xs">Receiving Photo URL</Label>
                  <Input aria-label="Receiving Photo Url"
                    placeholder="https://… (photo of receiving slip when no gate pass)"
                    value={receivingPhotoUrl}
                    onChange={(e) => setReceivingPhotoUrl(e.target.value)}
                    className="text-sm mt-1"
                  />
                </div>
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Receiving…" : "Receive goods"}</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}