"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/field";
import { formatCurrency } from "@/lib/utils";
import { ChequeFields, EMPTY_CHEQUE, type ChequeFormState } from "./cheque-fields";
import type { AssetSaleRow } from "@/lib/types";
import { advanceCapApplies, RERA_PRE_AGREEMENT_CAP } from "@nirman/services/sale-policy";
import { useTodayDate, useTodayDateState } from "@/lib/use-today-date";

const PAYMENT_MODES = ["CASH", "BANK_TRANSFER", "CHEQUE", "UPI", "OTHER"] as const;
const roundMoney = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100;

export function DepositDialog({
  open,
  onOpenChange,
  sale,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sale: AssetSaleRow | null;
  onSuccess?: () => void;
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const today = useTodayDate();
  const [paymentDate, setPaymentDate] = useTodayDateState();
  const [form, setForm] = useState({
    depositAmount: "",
    paymentMode: "BANK_TRANSFER",
    reference: "",
  });
  const [cheque, setCheque] = useState<ChequeFormState>(EMPTY_CHEQUE);

  useEffect(() => {
    if (open && today) setPaymentDate(today);
  }, [open, today, setPaymentDate]);

  function set(key: keyof typeof form, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  if (!sale) return null;

  const amountNum = Number(form.depositAmount) || 0;
  const isCheque = form.paymentMode === "CHEQUE";
  const recordedPrincipal = sale.totalRecorded ?? Math.max(sale.depositAmount ?? 0, sale.totalPaid);
  const totalCollectible = Math.max(0, roundMoney(sale.salePrice + (sale.gstAmount ?? 0) - (sale.tdsAmount ?? 0)));
  const remainingCollectible = Math.max(0, roundMoney(totalCollectible - recordedPrincipal));
  const reraCapApplies = advanceCapApplies(sale);
  const remainingReraCap = reraCapApplies
    ? Math.max(0, roundMoney(sale.salePrice * Number(RERA_PRE_AGREEMENT_CAP) - recordedPrincipal))
    : Number.POSITIVE_INFINITY;
  const maxDepositAmount = Math.min(remainingCollectible, remainingReraCap);
  const amountError = reraCapApplies && remainingReraCap <= remainingCollectible && amountNum > remainingReraCap
    ? `RERA Section 13 allows only ${formatCurrency(remainingReraCap)} more before a registered ATS/BBA is on file.`
    : amountNum > remainingCollectible
      ? `Only ${formatCurrency(remainingCollectible)} remains after buyer TDS and recorded payments.`
      : undefined;
  const amountHint = reraCapApplies
    ? `Up to ${formatCurrency(maxDepositAmount)} can be recorded now. The 10% pre-agreement cap leaves ${formatCurrency(remainingReraCap)}; record the ATS/BBA number, date and agreement to collect above it.`
    : `Up to ${formatCurrency(maxDepositAmount)} can be recorded after buyer TDS and previous payments.`;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (amountNum <= 0) { toast.error("Deposit amount must be greater than 0"); return; }
    if (amountError) { toast.error(amountError); return; }
    if (isCheque && !cheque.chequeNo.trim()) { toast.error("Cheque number is required for cheque payments"); return; }
    setSaving(true);
    try {
      const res = await fetch(`/api/sales/${sale!.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "deposit",
          depositAmount: amountNum,
          paymentMode: form.paymentMode,
          reference: form.reference.trim() || null,
          paymentDate: paymentDate || null,
          ...(isCheque ? {
            chequeNo: cheque.chequeNo.trim() || null,
            chequeDate: cheque.chequeDate || null,
            chequeBank: cheque.chequeBank.trim() || null,
            chequePhotoUrl: cheque.chequePhotoUrl || null,
          } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to record deposit");
      toast.success("Deposit received", {
        description: `${formatCurrency(amountNum)} recorded as liability. Asset reserved.`,
      });
      onOpenChange(false);
      onSuccess?.();
      router.refresh();
    } catch (err: unknown) {
      toast.error((err instanceof Error ? err.message : "Something went wrong"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Record Deposit"
      description={`${sale.saleNumber} · ${sale.customerName}`}
      className="max-w-md"
    >
      <div className="mb-3 grid grid-cols-2 gap-3 rounded-md border bg-muted/40 p-3 text-body sm:grid-cols-4">
        <div>
          <p className="text-caption text-muted-foreground">Sale price</p>
          <p className="font-medium tnum">{formatCurrency(sale.salePrice)}</p>
        </div>
        <div>
          <p className="text-caption text-muted-foreground">GST</p>
          <p className="font-medium tnum">{formatCurrency(sale.gstAmount ?? 0)}</p>
        </div>
        <div>
          <p className="text-caption text-muted-foreground">Buyer TDS</p>
          <p className="font-medium tnum">{formatCurrency(sale.tdsAmount ?? 0)}</p>
        </div>
        <div>
          <p className="text-caption text-muted-foreground">Previously recorded</p>
          <p className="font-medium tnum">{formatCurrency(recordedPrincipal)}</p>
        </div>
      </div>
      <p className="mb-4 rounded-md bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
        <span className="font-medium text-foreground">Remaining collectible: {formatCurrency(remainingCollectible)}.</span>{" "}
        Sale price + GST - buyer TDS - recorded principal. Pending cheques count until cleared or bounced.
      </p>

      <form onSubmit={onSubmit} className="flex flex-col gap-3">
        <Field
          label="Date received"
          hint="Use the day the money arrived. You can backdate a collection entered later."
        >
          <Input
            id="d-payment-date"
            type="date"
            value={paymentDate}
            max={today || undefined}
            onChange={(e) => setPaymentDate(e.target.value)}
          />
        </Field>
        <Field label="Deposit amount" required hint={amountHint} error={amountError}>
          <Input
            id="d-amount"
            type="number"
            min="0"
            max={maxDepositAmount}
            step="0.01"
            value={form.depositAmount}
            onChange={(e) => set("depositAmount", e.target.value)}
            placeholder={`Max ${formatCurrency(maxDepositAmount)}`}
            aria-invalid={Boolean(amountError)}
            required
          />
        </Field>
        <Field label="Payment mode">
          <Select id="d-mode" value={form.paymentMode} onChange={(e) => set("paymentMode", e.target.value)}>
            {PAYMENT_MODES.map((m) => (
              <option key={m} value={m}>{m.replace("_", " ")}</option>
            ))}
          </Select>
        </Field>
        <Field label="Reference" hint="UTR, bank reference or receipt number, if available.">
          <Input id="d-ref" value={form.reference} onChange={(e) => set("reference", e.target.value)} placeholder="Optional" />
        </Field>
        {isCheque && <ChequeFields value={cheque} onChange={setCheque} />}
        <div className="flex gap-2 pt-2">
          <Button className="flex-1" type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button className="flex-1" type="submit" disabled={saving || amountNum <= 0 || Boolean(amountError)}>
            {saving ? "Recording…" : "Record Deposit"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
