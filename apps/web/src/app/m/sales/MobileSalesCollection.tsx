"use client";

import { useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { MobileLink as Link } from "@/components/mobile/mobile-link";
import {
  TrendingUp, CheckCircle2, Bell,
  IndianRupee, Loader2, Phone, ArrowRight, ChevronDown,
} from "lucide-react";
import { toast } from "sonner";
import { useConfirm } from "@/lib/use-confirm";
import { formatCurrencyCompact, formatDate, formatEnumLabel } from "@/lib/utils";
import {
  MobileSearchHeader,
  MobileFilterIcon,
  MobileNoResults,
} from "@/components/mobile/v2/scaffold";
import { MobileExportShareIcons, type MobileColumnSpec } from "@/components/mobile/v2/export-share-bar";
import { MobileSalesFab } from "./MobileSalesFab";
import { MobileChequeFields, EMPTY_MOBILE_CHEQUE, type MobileChequeState } from "./MobileChequeFields";

export interface SaleItem {
  id: string;
  saleNumber: string;
  customerName: string;
  customerId: string;
  customerPhone: string | null;
  assetLabel: string;
  saleDate: string;
  salePrice: number;
  totalPaid: number;
  balance: number;
  paymentStatus: string;
  saleStage: string;
}

export interface CollectionStats {
  totalValue: number;
  totalCollected: number;
  totalOutstanding: number;
  outstandingCount: number;
  settledCount: number;
  collectionPct: number;
}

const PAYMENT_MODES = ["CASH", "BANK_TRANSFER", "CHEQUE", "UPI", "OTHER"] as const;

const STATUS_META: Record<string, { color: string; label: string }> = {
  PENDING: { color: "var(--color-signal-dark)", label: "Pending" },
  PARTIAL: { color: "var(--color-steel)", label: "Partial" },
  PAID: { color: "var(--color-go)", label: "Paid" },
};

export function MobileSalesCollection({
  items,
  stats,
  canCreate = false,
  canManage = false,
  exportTitle,
  exportRows,
  exportColumns,
  exportSummary,
}: {
  items: SaleItem[];
  stats: CollectionStats;
  canCreate?: boolean;
  canManage?: boolean;
  exportTitle?: string;
  exportRows?: Record<string, unknown>[];
  exportColumns?: MobileColumnSpec[];
  exportSummary?: string;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"OUTSTANDING" | "SETTLED" | "ALL">("OUTSTANDING");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [reminderPhase, setReminderPhase] = useState<"idle" | "previewing" | "sending">("idle");
  const [confirm, confirmDialog] = useConfirm();

  const filtered = useMemo(() => {
    let result = items;
    if (filter === "OUTSTANDING") result = result.filter((s) => s.balance > 0);
    else if (filter === "SETTLED") result = result.filter((s) => s.balance <= 0);
    if (query.trim()) {
      const q = query.toLowerCase();
      result = result.filter(
        (s) =>
          s.customerName.toLowerCase().includes(q) ||
          s.saleNumber.toLowerCase().includes(q) ||
          s.assetLabel.toLowerCase().includes(q),
      );
    }
    // Sort: biggest outstanding first when viewing outstanding, newest first otherwise
    if (filter === "OUTSTANDING") {
      result = [...result].sort((a, b) => b.balance - a.balance);
    }
    return result;
  }, [items, filter, query]);

  const outstanding = filtered.filter((s) => s.balance > 0);
  const settled = filtered.filter((s) => s.balance <= 0);

  const FILTERS: { label: string; value: "OUTSTANDING" | "SETTLED" | "ALL"; count: number }[] = [
    { label: "Outstanding", value: "OUTSTANDING", count: stats.outstandingCount },
    { label: "Settled", value: "SETTLED", count: stats.settledCount },
    { label: "All", value: "ALL", count: items.length },
  ];

  return (
    <div className="pb-6">
      {/* ── Collection banner ── */}
      <div
        className="rounded-[0.5rem] border p-2.5 mb-2.5"
        style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
      >
        <div className="flex items-center justify-between mb-1.5">
          <p className="text-m-caption font-bold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
            Total Outstanding
          </p>
          <span
            className="text-m-caption font-bold tabular-nums px-1.5 py-0.5 rounded-full"
            style={{
              color: stats.collectionPct >= 80 ? "var(--color-go)" : "var(--color-signal-dark)",
              backgroundColor: `color-mix(in srgb, ${stats.collectionPct >= 80 ? "var(--color-go)" : "var(--color-signal)"} 10%, transparent)`,
            }}
          >
            {stats.collectionPct}% collected
          </span>
        </div>
        <p className="text-m-section font-bold tabular-nums mb-1.5" style={{ color: "var(--color-ink-950)" }}>
          {formatCurrencyCompact(stats.totalOutstanding)}
        </p>

        {/* Progress bar */}
        <div
          className="h-1.5 rounded-full overflow-hidden mb-1.5"
          style={{ backgroundColor: "var(--color-concrete)" }}
        >
          <div
            className="h-full rounded-full transition-[width]"
            style={{
              width: `${stats.collectionPct}%`,
              backgroundColor: "var(--color-go)",
            }}
          />
        </div>

        {/* Mini stats */}
        <div className="flex items-center gap-3 text-m-caption">
          <span className="flex items-center gap-1" style={{ color: "var(--color-go)" }}>
            <TrendingUp className="size-2.5" />
            {formatCurrencyCompact(stats.totalCollected)} collected
          </span>
          <span style={{ color: "var(--color-ink-500)" }}>
            {stats.outstandingCount} deals due
          </span>
        </div>

        {canManage && stats.outstandingCount > 0 && (
          <button
            type="button"
            disabled={reminderPhase !== "idle"}
            onClick={async () => {
              setReminderPhase("previewing");
              try {
                // Preview first — one tap must not fire real customer
                // messages blindly. Mirrors the desktop flow: show who and
                // how much, confirm, then send.
                const previewRes = await fetch("/api/sales/send-reminders");
                const preview = await previewRes.json().catch(() => ({}));
                if (!previewRes.ok) throw new Error(preview.error ?? "Failed to load reminder preview");
                const rent = preview.rentReminders;
                const sale = preview.saleReminders;
                const total = (rent?.count ?? 0) + (sale?.count ?? 0);
                if (total === 0) {
                  toast.info("Nothing to remind right now", {
                    description: "No overdue rent or due instalments are waiting on a reminder.",
                  });
                  return;
                }
                const ok = await confirm({
                  title: `Send ${total} customer reminder${total === 1 ? "" : "s"}?`,
                  description: (
                    <span className="block space-y-2">
                      <span className="block">Real WhatsApp/Email messages go out to customers:</span>
                      {(rent?.count ?? 0) > 0 && (
                        <span className="block">
                          • <strong>{rent.count} rent reminder{rent.count === 1 ? "" : "s"}</strong> — {formatCurrencyCompact(rent.totalAmount)} overdue
                          {rent.sample.length > 0 && ` (${rent.sample.map((x: { tenantName: string }) => x.tenantName).join(", ")}${rent.count > rent.sample.length ? ", …" : ""})`}
                        </span>
                      )}
                      {(sale?.count ?? 0) > 0 && (
                        <span className="block">
                          • <strong>{sale.count} instalment reminder{sale.count === 1 ? "" : "s"}</strong> — {formatCurrencyCompact(sale.totalAmount)} due
                          {sale.sample.length > 0 && ` (${sale.sample.map((x: { customerName: string }) => x.customerName).join(", ")}${sale.count > sale.sample.length ? ", …" : ""})`}
                        </span>
                      )}
                    </span>
                  ),
                  confirmLabel: `Send ${total}`,
                });
                if (!ok) return;

                setReminderPhase("sending");
                const res = await fetch("/api/sales/send-reminders", { method: "POST" });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.error ?? "Failed to send reminders");
                toast.success("Payment reminders sent", {
                  description: `${data.saleReminders?.sent ?? 0} sale reminders · ${data.rentReminders?.sent ?? 0} rent reminders · ${data.escalations?.escalated ?? 0} escalations`,
                });
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Failed to send reminders");
              } finally {
                setReminderPhase("idle");
              }
            }}
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-md border py-1.5 text-m-caption font-bold disabled:opacity-50"
            style={{ borderColor: "var(--color-line)", color: "var(--color-signal-dark)", backgroundColor: "var(--color-paper)" }}
          >
            {reminderPhase !== "idle" ? <Loader2 className="size-3.5 animate-spin" /> : <Bell className="size-3.5" />}
            {reminderPhase === "previewing" ? "Loading preview…" : reminderPhase === "sending" ? "Sending…" : "Send payment reminders"}
          </button>
        )}
      </div>

      {/* ── New sale FAB ── */}
      {canCreate && (
        <MobileSalesFab />
      )}

      {/* ── Search + filter + export ── */}
      <MobileSearchHeader
        query={query}
        onQueryChange={setQuery}
        placeholder="Search customer, sale no, or asset…"
        action={
          <div className="flex items-center gap-1 shrink-0">
            <MobileFilterIcon
              options={FILTERS.map((f) => ({ label: f.label, value: f.value }))}
              active={filter}
              defaultValue="OUTSTANDING"
              onChange={setFilter}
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
        showClear={!!query || filter !== "OUTSTANDING"}
        onClear={() => { setQuery(""); setFilter("OUTSTANDING"); }}
      />

      {/* ── Outstanding deals ── */}
      {outstanding.length > 0 && (
        <div className="flex flex-col gap-2 mb-4">
          {outstanding.map((sale) => (
            <OutstandingCard
              key={sale.id}
              sale={sale}
              expanded={expandedId === sale.id}
              onToggle={() => setExpandedId(expandedId === sale.id ? null : sale.id)}
              onPaid={() => {
                setExpandedId(null);
                router.refresh();
              }}
            />
          ))}
        </div>
      )}

      {/* ── Settled deals (compact) ── */}
      {settled.length > 0 && (
        <>
          <p
            className="text-m-caption font-bold uppercase tracking-wide mb-2 px-1"
            style={{ color: "var(--color-ink-500)" }}
          >
            Settled ({settled.length})
          </p>
          <div className="flex flex-col gap-1">
            {settled.map((sale) => (
              <SettledRow key={sale.id} sale={sale} />
            ))}
          </div>
        </>
      )}

      {/* ── Empty state ── */}
      {filtered.length === 0 && (
        <MobileNoResults
          title={items.length === 0 ? "No sales yet" : "No matches"}
          hint={items.length === 0
            ? "Create your first sale to start tracking collections"
            : "Try a different search or filter"}
        />
      )}
      {confirmDialog}
    </div>
  );
}

/* ─── Outstanding card with inline payment ─── */
function OutstandingCard({
  sale,
  expanded,
  onToggle,
  onPaid,
}: {
  sale: SaleItem;
  expanded: boolean;
  onToggle: () => void;
  onPaid: () => void;
}) {
  const [amount, setAmount] = useState(String(sale.balance));
  const [mode, setMode] = useState<string>("BANK_TRANSFER");
  const [reference, setReference] = useState("");
  const [cheque, setCheque] = useState<MobileChequeState>(EMPTY_MOBILE_CHEQUE);
  const [submitting, setSubmitting] = useState(false);

  const meta = STATUS_META[sale.paymentStatus] ?? { color: "var(--color-ink-500)", label: sale.paymentStatus };

  async function recordPayment() {
    const amt = Number(amount);
    if (!(amt > 0)) return toast.error("Enter a valid amount");
    if (amt > sale.balance) return toast.error(`Amount exceeds balance of ${formatCurrencyCompact(sale.balance)}`);
    if (mode === "CHEQUE" && !cheque.chequeNo.trim()) return toast.error("Cheque number is required");

    setSubmitting(true);
    try {
      // Pre-completion receipts are deposits (unearned-revenue liability);
      // the generic payment action rejects non-completed sales.
      const isPreCompletion = sale.saleStage !== "COMPLETED";
      const res = await fetch(`/api/sales/${sale.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isPreCompletion
            ? { action: "deposit", depositAmount: amt, paymentMode: mode }
            : { amount: amt, mode }),
          reference: reference || undefined,
          ...(mode === "CHEQUE" ? {
            chequeNo: cheque.chequeNo.trim() || undefined,
            chequeDate: cheque.chequeDate || undefined,
            chequeBank: cheque.chequeBank.trim() || undefined,
            chequePhotoUrl: cheque.chequePhotoUrl || undefined,
          } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to record payment");
      toast.success(
        data.paymentStatus === "PAID"
          ? "Payment recorded — fully paid"
          : `${formatCurrencyCompact(sale.balance - amt)} remaining`,
      );
      onPaid();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "An error occurred");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="rounded-[0.5rem] border overflow-hidden"
      style={{
        borderColor: expanded ? "var(--color-signal)" : "var(--color-line)",
        backgroundColor: "var(--color-paper)",
      }}
    >
      {/* Card header */}
      <button
        onClick={onToggle}
        disabled={submitting}
        className="w-full text-left p-2.5 active:scale-[0.99] transition-transform press"
      >
        <div className="flex items-center justify-between mb-0.5">
          <p className="text-m-section font-bold leading-tight truncate" style={{ color: "var(--color-ink-950)" }}>
            {sale.customerName}
          </p>
          <span className="flex items-center gap-1 shrink-0">
            <span
              className="text-m-caption font-bold uppercase px-1.5 py-0.5 rounded-full"
              style={{ color: meta.color, backgroundColor: `color-mix(in srgb, ${meta.color} 12%, transparent)` }}
            >
              {meta.label}
            </span>
            <ChevronDown
              className="size-3.5 transition-transform"
              style={{
                color: "var(--color-ink-300)",
                transform: expanded ? "rotate(180deg)" : undefined,
              }}
            />
          </span>
        </div>
        <p className="text-m-caption truncate mb-1.5" style={{ color: "var(--color-ink-500)" }}>
          {sale.assetLabel} · {sale.saleNumber}
        </p>

        {/* Amount row */}
        <div className="flex items-end justify-between">
          <div>
            <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
              Outstanding
            </p>
            <p className="text-m-section font-bold tabular-nums" style={{ color: "var(--color-signal-dark)" }}>
              {formatCurrencyCompact(sale.balance)}
            </p>
          </div>
          <div className="text-right">
            <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
              Collected
            </p>
            <p className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-go)" }}>
              {formatCurrencyCompact(sale.totalPaid)} / {formatCurrencyCompact(sale.salePrice)}
            </p>
          </div>
        </div>

        {/* Mini progress bar */}
        <div
          className="h-1 rounded-full overflow-hidden mt-1.5"
          style={{ backgroundColor: "var(--color-concrete)" }}
        >
          <div
            className="h-full rounded-full"
            style={{
              width: `${sale.salePrice > 0 ? (sale.totalPaid / sale.salePrice) * 100 : 0}%`,
              backgroundColor: "var(--color-go)",
            }}
          />
        </div>

        <div className="flex items-center justify-between mt-1.5">
          <span className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
            {formatDate(sale.saleDate)}
          </span>
          <div className="flex items-center gap-2">
            {sale.customerPhone ? (
              <a
                href={`tel:${sale.customerPhone}`}
                onClick={(e) => e.stopPropagation()}
                className="flex items-center gap-0.5 text-m-caption font-semibold text-m-body press"
                style={{ color: "var(--color-ink-600)" }}
              >
                <Phone className="size-2.5" />
                Call
              </a>
            ) : null}
            <Link
              href={`/m/sales/${sale.id}`}
              onClick={(e) => e.stopPropagation()}
              className="flex items-center gap-0.5 text-m-caption font-semibold text-m-body press"
              style={{ color: "var(--color-ink-600)" }}
            >
              Details
              <ArrowRight className="size-2.5" />
            </Link>
          </div>
        </div>
      </button>

      {/* Expanded payment form */}
      {expanded && (
        <div
          className="p-2.5 border-t"
          style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}
        >
          <div className="flex items-center justify-between mb-2.5 text-m-caption">
            <span style={{ color: "var(--color-ink-500)" }}>Sale price</span>
            <span className="tabular-nums font-semibold" style={{ color: "var(--color-ink-950)" }}>
              {formatCurrencyCompact(sale.salePrice)}
            </span>
          </div>
          <div className="flex items-center justify-between mb-2.5 text-m-caption">
            <span style={{ color: "var(--color-ink-500)" }}>Paid so far</span>
            <span className="tabular-nums font-semibold" style={{ color: "var(--color-go)" }}>
              {formatCurrencyCompact(sale.totalPaid)}
            </span>
          </div>
          <div className="flex items-center justify-between mb-3 text-m-caption font-bold border-t pt-2" style={{ borderColor: "var(--color-line)" }}>
            <span style={{ color: "var(--color-ink-950)" }}>Balance</span>
            <span className="tabular-nums" style={{ color: "var(--color-signal-dark)" }}>
              {formatCurrencyCompact(sale.balance)}
            </span>
          </div>

          {/* Amount input */}
          <div className="mb-2">
            <label className="text-m-caption font-semibold uppercase block mb-1" style={{ color: "var(--color-ink-500)" }}>
              Amount
            </label>
            <div className="relative">
              <IndianRupee
                className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3"
                style={{ color: "var(--color-ink-400)" }}
              />
              <input aria-label="Amount"
                type="text"
                inputMode="decimal"
                min="0"
                max={sale.balance}
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full h-9 rounded-[0.375rem] border pl-7 pr-2 text-m-body tabular-nums outline-none"
                style={{
                  borderColor: "var(--color-line)",
                  backgroundColor: "var(--color-paper)",
                  color: "var(--color-ink-950)",
                }}
                placeholder="0.00"
              />
            </div>
          </div>

          {/* Mode selector */}
          <div className="mb-2">
            <label className="text-m-caption font-semibold uppercase block mb-1" style={{ color: "var(--color-ink-500)" }}>
              Mode
            </label>
            <div className="flex flex-wrap gap-1">
              {PAYMENT_MODES.map((m) => (
                <button
                  key={m}
                  onClick={() => setMode(m)}
                  className="h-6 px-2 rounded-[0.25rem] text-m-caption font-semibold text-m-body press"
                  style={{
                    color: mode === m ? "var(--color-paper)" : "var(--color-ink-600)",
                    backgroundColor: mode === m ? "var(--color-ink-950)" : "var(--color-concrete)",
                  }}
                >
                  {formatEnumLabel(m)}
                </button>
              ))}
            </div>
          </div>

          {/* Reference */}
          <div className="mb-3">
            <label className="text-m-caption font-semibold uppercase block mb-1" style={{ color: "var(--color-ink-500)" }}>
              Reference (optional)
            </label>
            <input aria-label="Cheque no, UPI ID"
              type="text"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              className="w-full h-9 rounded-[0.375rem] border px-2.5 text-m-body outline-none"
              style={{
                borderColor: "var(--color-line)",
                backgroundColor: "var(--color-paper)",
                color: "var(--color-ink-950)",
              }}
              placeholder="Cheque no, UPI ID…"
            />
          </div>

          {/* Cheque fields (when mode is CHEQUE) */}
          {mode === "CHEQUE" && <MobileChequeFields value={cheque} onChange={setCheque} />}

          {/* Submit */}
          <button
            onClick={recordPayment}
            disabled={submitting}
            className="flex w-full items-center justify-center gap-1.5 h-9 rounded-[0.5rem] text-m-body font-bold text-m-body press disabled:opacity-50"
            style={{ backgroundColor: "var(--color-go)", color: "var(--color-paper)" }}
          >
            {submitting ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="size-3.5" />
            )}
            {submitting ? "Recording…" : "Record Payment"}
          </button>
        </div>
      )}
    </div>
  );
}

/* ─── Settled row (compact, view-only) ─── */
function SettledRow({ sale }: { sale: SaleItem }) {
  return (
    <Link
      href={`/m/sales/${sale.id}`}
      className="flex items-center gap-2 px-2 py-1.5 rounded-[0.375rem] text-m-body press"
      style={{ backgroundColor: "transparent" }}
    >
      <CheckCircle2 className="size-3 shrink-0" style={{ color: "var(--color-go)" }} />
      <span
        className="text-m-body font-medium truncate flex-1"
        style={{ color: "var(--color-ink-900)" }}
      >
        {sale.customerName}
      </span>
      <span
        className="text-m-caption tabular-nums font-semibold shrink-0"
        style={{ color: "var(--color-go)" }}
      >
        {formatCurrencyCompact(sale.salePrice)}
      </span>
    </Link>
  );
}