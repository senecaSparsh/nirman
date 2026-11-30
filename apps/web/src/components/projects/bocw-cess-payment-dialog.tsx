"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Landmark } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import { formatCurrency } from "@/lib/utils";

/**
 * Record a BOCW welfare-board cess payment (BOCW Cess Act 1996). The cess
 * is self-assessed at the project's state rate on construction cost; the
 * challan/receipt number is what the board and the auditor ask for. Posts
 * Dr 6500 BOCW Cess Expense / Cr Cash in the same transaction.
 */
export function BocwCessPaymentDialog({
  open,
  onOpenChange,
  projectId,
  outstanding,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  /** Outstanding assessed cess — null when the assessment can't be computed. */
  outstanding: number | null;
}) {
  const router = useRouter();
  const [amount, setAmount] = useState("");
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [challanNo, setChallanNo] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const amt = Number(amount);
  const overDue = outstanding != null && amt > 0 && amt > outstanding;

  async function submit() {
    setSubmitting(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/bocw-cess`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: amt,
          paymentDate: paymentDate || undefined,
          challanNo: challanNo || undefined,
          notes: notes || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Failed to record cess payment");
      toast.success("Cess payment recorded — posted to the ledger");
      onOpenChange(false);
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to record cess payment");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="BOCW cess payment" description="Welfare-board remittance — self-assessed">
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <Landmark className="h-4 w-4 text-muted-foreground" />
          <h3 className="font-medium">BOCW cess payment</h3>
        </div>
        <p className="text-caption text-muted-foreground">
          {outstanding != null
            ? `Outstanding assessed cess ${formatCurrency(outstanding)} — late payment draws 2%/month interest.`
            : "Self-assessed payment — set the cess rate on the project to compute the assessed due."}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <Label htmlFor="bc-amount">Amount (₹)</Label>
            <Input id="bc-amount" type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
            {overDue && <p className="mt-1 text-xs text-destructive">Exceeds the outstanding assessment — the payment will be refused.</p>}
          </div>
          <div>
            <Label htmlFor="bc-date">Payment date</Label>
            <Input id="bc-date" type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} />
          </div>
        </div>
        <div>
          <Label htmlFor="bc-challan">Challan / e-receipt no.</Label>
          <Input id="bc-challan" value={challanNo} onChange={(e) => setChallanNo(e.target.value)} placeholder="Welfare-board challan number" />
        </div>
        <div>
          <Label htmlFor="bc-notes">Notes (optional)</Label>
          <Textarea id="bc-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. assessment period, board office" />
        </div>
        <div className="flex gap-2 pt-1">
          <Button variant="outline" className="flex-1" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            className="flex-1"
            disabled={submitting || overDue || !(amt > 0)}
            onClick={submit}
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Record payment
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
