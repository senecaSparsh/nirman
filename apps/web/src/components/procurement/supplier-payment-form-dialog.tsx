"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { IndianRupee, Loader2, } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { compressPhoto } from "@/lib/compress-photo";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/field";
import { SelectWithCreate } from "@/components/ui/select-with-create";
import { SupplierFormDialog } from "@/components/procurement/supplier-form-dialog";
import { formatCurrency } from "@/lib/utils";
import { useTodayDateState } from "@/lib/use-today-date";
import { required, positiveNumber, type ValidationErrors } from "@/lib/validate";
import type { SupplierRow } from "@/lib/types";

type PaymentFormValues = {
  supplierId: string;
  amount: string;
  paymentMode: string;
  paymentDate: string;
};

const errorBorder = "border-danger focus-visible:border-danger focus-visible:ring-danger/25";

export function SupplierPaymentFormDialog({
  open,
  onOpenChange,
  suppliers,
  purchaseOrderId,
  purchaseOrderNumber,
  defaultSupplierId,
  defaultAmount,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  suppliers: SupplierRow[];
  /** If set, the payment is linked to this PO and supplier is locked. */
  purchaseOrderId?: string;
  purchaseOrderNumber?: string;
  defaultSupplierId?: string;
  defaultAmount?: number;
  onSuccess?: () => void;
}) {
  const router = useRouter();
  const [supplierId, setSupplierId] = useState(defaultSupplierId ?? "");
  const [localSuppliers, setLocalSuppliers] = useState<SupplierRow[]>(suppliers);
  useEffect(() => { setLocalSuppliers(suppliers); }, [suppliers]);
  const [amount, setAmount] = useState(defaultAmount ? String(defaultAmount) : "");
  // The dialog component stays mounted while closed (its inner Dialog returns null),
  // so the initial useState ran before the parent's async PO detail resolved. Re-sync
  // the locked supplier + suggested amount from the live defaults each time it opens.
  useEffect(() => {
    if (open) {
      setSupplierId(defaultSupplierId ?? "");
      setAmount(defaultAmount != null ? String(Math.max(0, defaultAmount)) : "");
    }
  }, [open, defaultSupplierId, defaultAmount]);
  const [tdsAmount, setTdsAmount] = useState("");
  const [tdsSection, setTdsSection] = useState("");
  const [paymentDate, setPaymentDate] = useTodayDateState();
  const [paymentMode, setPaymentMode] = useState("BANK");
  const [referenceNo, setReferenceNo] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [chequePhotoUrl, setChequePhotoUrl] = useState<string | null>(null);
  const [errors, setErrors] = useState<ValidationErrors<PaymentFormValues>>({});

  function validateField(key: keyof PaymentFormValues): string | undefined {
    const values: PaymentFormValues = { supplierId, amount, paymentMode, paymentDate };
    const rules: Partial<Record<keyof PaymentFormValues, (v: string) => string | undefined>> = {
      supplierId: (v) => required(v, "Supplier"),
      amount: (v) => required(v, "Amount") ?? positiveNumber(v, "Amount"),
      paymentMode: (v) => required(v, "Payment mode"),
      paymentDate: (v) => required(v, "Payment date"),
    };
    const rule = rules[key];
    return rule ? rule(values[key]) : undefined;
  }

  function onBlur(key: keyof PaymentFormValues) {
    const error = validateField(key);
    setErrors((prev) => ({ ...prev, [key]: error }));
  }

  const selectedSupplier = suppliers.find((s) => s.id === supplierId);
  const parsedAmount = Number(amount) || 0;
  const parsedTds = Number(tdsAmount) || 0;
  const netPaid = parsedAmount - parsedTds;

  // Failed-inspection warn — the supplier can be paid even with rejected
  // material on the gate (warn-not-block); the flag keeps the risk visible.
  const [failedInspectionLines, setFailedInspectionLines] = useState(0);
  const [supplierTds, setSupplierTds] = useState<{ pan: string | null; tdsSection: string | null; tdsRate: number | null } | null>(null);
  useEffect(() => {
    setFailedInspectionLines(0);
    setSupplierTds(null);
    if (!supplierId) return;
    let live = true;
    fetch(`/api/suppliers/${supplierId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!live || !d) return;
        setFailedInspectionLines(d.failedInspectionLines ?? 0);
        setSupplierTds({ pan: d.pan ?? null, tdsSection: d.tdsSection ?? null, tdsRate: d.tdsRate != null ? Number(d.tdsRate) : null });
      })
      .catch(() => {});
    return () => { live = false; };
  }, [supplierId]);

  // TDS suggestion — mirrors suggestSupplierTds in @nirman/services (the
  // dialog is a client component; the service barrel pulls server deps).
  // Supplier defaults prefill the section; the statutory rate resolves to
  // supplier.tdsRate ?? section default; missing PAN triggers the 206AA
  // 20% floor. Always editable — the payer keeps final say.
  const TDS_SUGGEST: Record<string, number> = { "194C": 2, "194J": 10, "194I": 10, "194A": 10 };
  useEffect(() => {
    if (!supplierTds || parsedAmount <= 0) return;
    // Only prefill while the user hasn't typed their own figures.
    if (tdsAmount !== "" || tdsSection !== "") return;
    if (supplierTds.tdsSection) setTdsSection(supplierTds.tdsSection);
    const base = supplierTds.tdsRate ?? (supplierTds.tdsSection ? TDS_SUGGEST[supplierTds.tdsSection] : undefined);
    if (base == null) return;
    const rate = supplierTds.pan ? base : Math.max(base, 20);
    setTdsAmount(((parsedAmount * rate) / 100).toFixed(2));
    if (!supplierTds.pan && rate === 20) {
      toast.warning("Supplier PAN not on file — TDS suggested at 20% u/s 206AA");
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supplierTds, parsedAmount]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const newErrors: ValidationErrors<PaymentFormValues> = {};
    (["supplierId", "amount", "paymentMode", "paymentDate"] as (keyof PaymentFormValues)[]).forEach((key) => {
      const error = validateField(key);
      if (error) newErrors[key] = error;
    });
    setErrors(newErrors);
    if (Object.keys(newErrors).length > 0) {
      toast.error("Please fix the errors in the form");
      return;
    }
    // TDS cannot exceed payment amount
    if (parsedTds > 0 && parsedTds > parsedAmount) {
      toast.error("TDS amount cannot exceed the payment amount");
      return;
    }
    // Warn (but allow) overpayment against balance owed
    if (selectedSupplier && parsedAmount > selectedSupplier.balanceOwed && selectedSupplier.balanceOwed > 0) {
      // Allow overpayment — supplier may have un-billed dues. Just warn.
      toast.warning(`Payment exceeds balance owed (${formatCurrency(selectedSupplier.balanceOwed)})`);
    }
    setSaving(true);
    try {
      let finalChequeUrl = chequePhotoUrl;
      // If a file was selected, upload it first
      const fileInput = document.getElementById("sp-cheque-photo") as HTMLInputElement | null;
      if (fileInput?.files?.[0]) {
        setUploading(true);
        try {
          const formData = new FormData();
          formData.append("file", await compressPhoto(fileInput.files[0]), fileInput.files[0].name);
          const uploadRes = await fetch("/api/uploads", { method: "POST", body: formData });
          const uploadData = await uploadRes.json();
          if (!uploadRes.ok) throw new Error(uploadData.error ?? "Upload failed");
          finalChequeUrl = uploadData.url ?? null;
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Cheque photo upload failed");
          setSaving(false);
          setUploading(false);
          return;
        } finally {
          setUploading(false);
        }
      }
      const res = await fetch("/api/supplier-payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          supplierId,
          purchaseOrderId: purchaseOrderId ?? undefined,
          amount: parsedAmount,
          tdsAmount: parsedTds > 0 ? parsedTds : undefined,
          tdsSection: tdsSection || undefined,
          paymentDate,
          paymentMode,
          referenceNo: referenceNo || undefined,
          chequePhotoUrl: finalChequeUrl,
          notes: notes || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to record payment");
      toast.success(`Payment ${data.paymentNumber} recorded`, {
        action: data.id ? {
          label: "Print Voucher",
          onClick: () => window.open(`/print/supplier-payment/${data.id}`, "_blank"),
        } : undefined,
      });
      onOpenChange(false);
      onSuccess?.();
      // Reset form
      setAmount(""); setReferenceNo(""); setNotes("");
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to record payment");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) { setAmount(""); setReferenceNo(""); setNotes(""); setErrors({}); }
      }}
      title="Record Supplier Payment"
      description={
        purchaseOrderNumber
          ? `Payment against PO ${purchaseOrderNumber}`
          : "Record a payment made to a supplier. This reduces Accounts Payable and Cash."
      }
      className="max-w-lg"
    >
      <form onSubmit={onSubmit} className="space-y-3">
        <Field label="Supplier" required error={errors.supplierId}>
          <SelectWithCreate
            value={supplierId}
            onChange={setSupplierId}
            onBlur={() => onBlur("supplierId")}
            disabled={!!purchaseOrderId}
            required
            aria-invalid={!!errors.supplierId}
            className={errors.supplierId ? errorBorder : undefined}
            placeholder="Select supplier…"
            createLabel="supplier"
            options={localSuppliers.map((s) => ({ value: s.id, label: s.balanceOwed > 0 ? `${s.name} (Owes: ${formatCurrency(s.balanceOwed)})` : s.name }))}
            renderCreateDialog={({ open: o, onCreated, onClose }) => (
              <SupplierFormDialog open={o} onOpenChange={onClose} onCreated={(e) => { setLocalSuppliers((p) => [...p, { id: e.id, name: e.label ?? "", gstin: null, phone: null, email: null, address: null, balanceOwed: 0, openPOs: 0, poCount: 0, leadTimeDays: null }]); onCreated(e); }} supplier={null} />
            )}
          />
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Amount" required error={errors.amount}>
            <div className="relative">
              <IndianRupee className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input aria-label="Amount"
                type="number"
                step="0.01"
                min="0"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                onBlur={() => onBlur("amount")}
                placeholder="0.00"
                className={`pl-8 tnum ${errors.amount ? errorBorder : ""}`}
                required
                aria-invalid={!!errors.amount}
              />
            </div>
            {selectedSupplier && selectedSupplier.balanceOwed > 0 && (
              <button
                type="button"
                onClick={() => setAmount(String(selectedSupplier.balanceOwed))}
                className="mt-1 text-caption text-primary hover:underline"
              >
                Pay full outstanding: {formatCurrency(selectedSupplier.balanceOwed)}
              </button>
            )}
          </Field>
          <Field label="Payment Date" required error={errors.paymentDate}>
            <Input aria-label="Payment Date"
              type="date"
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              onBlur={() => onBlur("paymentDate")}
              required
              aria-invalid={!!errors.paymentDate}
              className={errors.paymentDate ? errorBorder : undefined}
            />
          </Field>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Payment Mode" required error={errors.paymentMode}>
            <Select value={paymentMode} onChange={(e) => setPaymentMode(e.target.value)} onBlur={() => onBlur("paymentMode")} aria-invalid={!!errors.paymentMode} className={errors.paymentMode ? errorBorder : undefined}>
              <option value="BANK">Bank Transfer</option>
              <option value="NEFT">NEFT</option>
              <option value="RTGS">RTGS</option>
              <option value="UPI">UPI</option>
              <option value="CHEQUE">Cheque</option>
              <option value="CASH">Cash</option>
            </Select>
          </Field>
          <Field label="Reference No.">
            <Input aria-label="Reference No"
              value={referenceNo}
              onChange={(e) => setReferenceNo(e.target.value)}
              placeholder="UTR / Cheque no / Transaction ID"
            />
          </Field>
        </div>

        {/* Cheque photo upload (only for CHEQUE payments) */}
        {paymentMode === "CHEQUE" && (
          <Field label="Cheque Photo">
            <div className="flex items-center gap-2">
              <input
                id="sp-cheque-photo"
                type="file"
                accept="image/*,application/pdf"
                className="text-caption text-muted-foreground file:mr-2 file:rounded file:border-0 file:bg-primary file:px-2 file:py-1 file:text-primary-foreground"
                disabled={uploading}
              />
              {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
            </div>
          </Field>
        )}

        {/* TDS Section */}
        <div className="rounded-md border border-border/60 bg-muted/20 p-3 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-label font-medium text-muted-foreground">TDS Deduction (optional)</p>
            {supplierTds && !supplierTds.pan && (
              <p className="text-caption text-warning">No PAN on file — 206AA applies 20%</p>
            )}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="TDS Amount">
              <div className="relative">
                <IndianRupee className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input aria-label="TDS Amount"
                  type="number"
                  step="0.01"
                  min="0"
                  value={tdsAmount}
                  onChange={(e) => setTdsAmount(e.target.value)}
                  placeholder="0.00"
                  className="pl-8 tnum"
                />
              </div>
            </Field>
            <Field label="TDS Section">
              <Select value={tdsSection} onChange={(e) => setTdsSection(e.target.value)}>
                <option value="">Select section…</option>
                <option value="194C">194C — Contract</option>
                <option value="194I">194I — Rent</option>
                <option value="194J">194J — Professional</option>
                <option value="194Q">194Q — Purchase of Goods</option>
                <option value="194H">194H — Commission</option>
              </Select>
            </Field>
          </div>
        </div>

        {parsedAmount > 0 && parsedTds > 0 && (
          <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-caption text-muted-foreground">
            <span className="font-medium text-foreground tnum">{formatCurrency(parsedAmount)}</span> settles
            the supplier balance — <span className="font-medium tnum">{formatCurrency(netPaid)}</span> cash
            goes out, <span className="font-medium tnum">{formatCurrency(parsedTds)}</span> TDS is deposited
            with the government against the supplier&apos;s PAN.
          </div>
        )}

        <Field label="Notes">
          <textarea aria-label="Optional notes"
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-body outline-none focus:ring-2 focus:ring-ring"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional notes…"
            rows={2}
          />
        </Field>

        {failedInspectionLines > 0 && (
          <div className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-caption text-warning">
            ⚠ {failedInspectionLines} receipt line{failedInspectionLines === 1 ? "" : "s"} from this supplier failed inspection and may still need a return — check before paying.
          </div>
        )}

        {selectedSupplier && selectedSupplier.balanceOwed > 0 && (
          <div className="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
            Current outstanding: <span className="tnum font-medium text-foreground">{formatCurrency(selectedSupplier.balanceOwed)}</span>
            {parsedAmount > 0 && parsedAmount <= selectedSupplier.balanceOwed && (
              <span className="ml-2 text-success">→ After payment: {formatCurrency(selectedSupplier.balanceOwed - parsedAmount)}</span>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Recording…" : "Record Payment"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}