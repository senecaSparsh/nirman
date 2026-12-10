"use client";
import { compressPhoto } from "@/lib/compress-photo";

import { useState, useEffect } from "react";
import { useFetch } from "@/lib/use-fetch";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus, FileText, RefreshCw, Check, X, AlertTriangle, SearchX, IndianRupee, Upload, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Input, Select, Label } from "@/components/ui/input";
import { EmptyState } from "@/components/empty-state";
import { DataTable, type Column } from "@/components/ui/data-table";
import { SelectWithCreate } from "@/components/ui/select-with-create";
import { SupplierFormDialog } from "@/components/procurement/supplier-form-dialog";
import { SupplierPaymentFormDialog } from "@/components/procurement/supplier-payment-form-dialog";
import { HsnSacSearch } from "@/components/hsn-sac-search";
import { localDateISO, formatCurrency, formatDate, cn, toNum} from "@/lib/utils";
import type { SupplierRow } from "@/lib/types";

// ── Types ──────────────────────────────────────────────────────────

interface SupplierInvoiceRow {
  id: string;
  invoiceNumber: string;
  supplierId: string;
  supplierName: string;
  purchaseOrderId: string | null;
  poNumber: string | null;
  invoiceDate: string;
  dueDate: string | null;
  subtotal: string;
  gstAmount: string;
  totalAmount: string;
  status: string;
  matchStatus: string | null;
  matchNotes: string | null;
  receivedByName: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
}

interface SupplierOption {
  id: string;
  name: string;
}

interface PoOption {
  id: string;
  poNumber: string;
  supplierId: string;
}

interface MatchVariance {
  line: number;
  field: "quantity" | "unitPrice" | "lineTotal";
  expected: string;
  actual: string;
  variance: string;
}

interface InvoiceDetail {
  id: string;
  invoiceNumber: string;
  supplier: { id: string; name: string; gstin: string | null; phone: string | null; email: string | null };
  purchaseOrder: {
    id: string;
    poNumber: string;
    status: string;
    subtotal: string;
    gstTotal: string;
    total: string;
    lines: {
      id: string;
      materialId: string;
      materialName: string;
      materialCode: string;
      unit: string;
      qtyOrdered: string;
      unitCost: string;
      gstRate: string;
      lineTotal: string;
    }[];
    goodsReceipts: {
      id: string;
      receiptDate: string;
      lines: { id: string; materialId: string; materialName: string; qtyReceived: string; unitCost: string }[];
    }[];
  } | null;
  invoiceDate: string;
  dueDate: string | null;
  subtotal: string;
  gstAmount: string;
  totalAmount: string;
  status: string;
  matchStatus: string | null;
  matchNotes: string | null;
  invoiceDocumentUrl: string | null;
  invoiceDocumentName: string | null;
  receivedBy: { id: string; name: string } | null;
  approvedBy: { id: string; name: string } | null;
  approvedAt: string | null;
  matchDetails: { matched: boolean; matchType: string; variances: MatchVariance[] } | null;
}

// ── Match Status Badge ─────────────────────────────────────────────

function MatchStatusBadge({ status }: { status: string | null }) {
  if (!status) return <span className="text-muted-foreground">—</span>;
  switch (status) {
    case "THREE_WAY_MATCH":
      return <Badge variant="success">3-Way Match</Badge>;
    case "TWO_WAY_MATCH":
      return <Badge variant="warning">2-Way Match</Badge>;
    case "MANUAL":
      return <Badge variant="info">Manual</Badge>;
    case "UNMATCHED":
      return <Badge variant="danger">Unmatched</Badge>;
    default:
      return <Badge variant="muted">{status}</Badge>;
  }
}

function StatusBadge({ status }: { status: string }) {
  switch (status) {
    case "PENDING":
      return <Badge variant="warning">Pending</Badge>;
    case "MATCHED":
      return <Badge variant="info">Matched</Badge>;
    case "DISPUTED":
      return <Badge variant="danger">Disputed</Badge>;
    case "APPROVED":
      return <Badge variant="success">Approved</Badge>;
    case "PAID":
      return <Badge variant="success">Paid</Badge>;
    default:
      return <Badge variant="muted">{status}</Badge>;
  }
}

// ── Main View ──────────────────────────────────────────────────────

export function SupplierInvoicesView({
  suppliers,
  purchaseOrders,
  permissions,
  currentUserId,
}: {
  suppliers: SupplierOption[];
  purchaseOrders: PoOption[];
  permissions: { canManage: boolean; canSelfApprove?: boolean };
  currentUserId?: string | null;
}) {
  const router = useRouter();
  const { data, loading, error, retry: fetchInvoices } = useFetch<SupplierInvoiceRow[]>("/api/supplier-invoices");
  const invoices = data ?? [];
  const [formOpen, setFormOpen] = useState(false);
  const [detail, setDetail] = useState<InvoiceDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);

  useEffect(() => {
    if (error) toast.error("Failed to load supplier invoices");
  }, [error]);

  async function openDetail(invoice: SupplierInvoiceRow) {
    setDetailLoading(true);
    setDetail(null);
    try {
      const res = await fetch(`/api/supplier-invoices/${invoice.id}`);
      const data = await res.json();
      if (res.ok) setDetail(data);
      else toast.error(data.error ?? "Failed to load invoice details");
    } catch {
      toast.error("Failed to load invoice details");
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleAction(action: "approve" | "reject" | "void") {
    if (!detail) return;
    const body: Record<string, unknown> = { action };
    if (action === "void") {
      const reason = window.prompt("Void this invoice? The AP/ITC/PPV legs reverse and the entry is withdrawn. Reason:");
      if (reason === null) return;
      body.reason = reason || undefined;
    }
    setActionLoading(true);
    try {
      const res = await fetch(`/api/supplier-invoices/${detail.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Action failed");
      toast.success(action === "approve" ? "Invoice approved" : action === "void" ? "Invoice voided — GL reversed" : "Invoice disputed");
      setDetail(null);
      fetchInvoices();
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setActionLoading(false);
    }
  }

  const invoiceColumns: Column<SupplierInvoiceRow>[] = [
    {
      key: "invoiceNumber",
      label: "Invoice #",
      sortable: true,
      render: (r) => <span className="font-medium text-foreground">{r.invoiceNumber}</span>,
      exportValue: (r) => r.invoiceNumber,
    },
    {
      key: "invoiceDate",
      label: "Date",
      sortable: true,
      sortValue: (r) => new Date(r.invoiceDate).getTime(),
      render: (r) => <span className="text-muted-foreground">{formatDate(r.invoiceDate)}</span>,
      exportValue: (r) => formatDate(r.invoiceDate),
    },
    {
      key: "supplierName",
      label: "Supplier",
      sortable: true,
      filterable: true,
      render: (r) => <span className="text-foreground">{r.supplierName}</span>,
      filterValue: (r) => r.supplierName,
      exportValue: (r) => r.supplierName,
    },
    {
      key: "poNumber",
      label: "PO #",
      sortable: true,
      render: (r) =>
        r.poNumber ? <span className="text-muted-foreground">{r.poNumber}</span> : <span className="text-muted-foreground/50">—</span>,
      exportValue: (r) => r.poNumber ?? "",
    },
    {
      key: "totalAmount",
      label: "Amount",
      align: "right",
      sortable: true,
      sortValue: (r) => Number(r.totalAmount),
      render: (r) => <span className="tnum font-medium text-foreground">{formatCurrency(Number(r.totalAmount))}</span>,
      exportValue: (r) => Number(r.totalAmount),
    },
    {
      key: "status",
      label: "Status",
      sortable: true,
      filterable: true,
      render: (r) => <StatusBadge status={r.status} />,
      filterValue: (r) => r.status,
      exportValue: (r) => r.status,
    },
    {
      key: "matchStatus",
      label: "Match",
      sortable: true,
      filterable: true,
      render: (r) => <MatchStatusBadge status={r.matchStatus} />,
      filterValue: (r) => r.matchStatus ?? "—",
      exportValue: (r) => r.matchStatus ?? "",
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-meta text-muted-foreground">
          Three-way matching: verify invoices against POs and goods receipts before payment.
        </p>
        <Button variant="outline" size="icon" onClick={fetchInvoices} title="Refresh" disabled={loading}>
          <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
        </Button>
      </div>

      {invoices.length === 0 && !loading ? (
        <EmptyState
          icon={<FileText className="h-5 w-5" />}
          title="No supplier invoices"
          description="Create a supplier invoice to run three-way matching against purchase orders and goods receipts."
          action={
            permissions.canManage ? (
              <Button size="sm" onClick={() => setFormOpen(true)}>
                <Plus className="h-3.5 w-3.5" /> New Invoice
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="rounded-lg border border-border overflow-hidden">
          <DataTable
            data={invoices}
            columns={invoiceColumns}
            storageKey="supplier-invoices"
            hideable
            exportFileName="supplier-invoices"
            onRowClick={openDetail}
            searchable
            searchPlaceholder="Search by invoice #, supplier, PO #…"
            initialSort={{ key: "invoiceDate", direction: "desc" }}
            toolbarTrailing={
              permissions.canManage ? (
                <Button size="sm" onClick={() => setFormOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> New Invoice
                </Button>
              ) : null
            }
            rowTone={(r) => {
              if (r.status === "DISPUTED") return "danger";
              if (r.status === "PENDING") return "warning";
              if (r.matchStatus === "UNMATCHED") return "danger";
              return null;
            }}
            emptyState={
              <EmptyState
                size="compact"
                icon={<SearchX />}
                title="No invoices match"
                description="Adjust the search or column filters to see all invoices."
              />
            }
            pageSize={50}
          />
        </div>
      )}

      {/* ── New Invoice Form Dialog ── */}
      <SupplierInvoiceFormDialog
        open={formOpen}
        onOpenChange={(o) => {
          setFormOpen(o);
          if (!o) fetchInvoices();
        }}
        suppliers={suppliers}
        purchaseOrders={purchaseOrders}
      />

      {/* ── Detail Dialog ── */}
      <Dialog
        open={detail !== null || detailLoading}
        onOpenChange={(o) => !o && setDetail(null)}
        title={detail ? `Invoice ${detail.invoiceNumber}` : "Loading…"}
        description={detail ? `${detail.supplier.name} · ${formatDate(detail.invoiceDate)}` : undefined}
        className="max-w-2xl"
      >
        {detailLoading ? (
          <div className="flex items-center justify-center py-12 text-muted-foreground">
            <RefreshCw className="h-5 w-5 animate-spin" />
          </div>
        ) : detail ? (
          <InvoiceDetailContent
            detail={detail}
            canManage={permissions.canManage}
            currentUserId={currentUserId}
            canSelfApprove={permissions.canSelfApprove}
            actionLoading={actionLoading}
            onAction={handleAction}
            suppliers={suppliers}
          />
        ) : null}
      </Dialog>
    </div>
  );
}

// ── Invoice Detail Content (match results) ─────────────────────────

function InvoiceDetailContent({
  detail,
  canManage,
  currentUserId,
  canSelfApprove,
  actionLoading,
  onAction,
  suppliers,
}: {
  detail: InvoiceDetail;
  canManage: boolean;
  currentUserId?: string | null;
  canSelfApprove?: boolean;
  actionLoading: boolean;
  onAction: (action: "approve" | "reject" | "void") => void;
  suppliers: SupplierOption[];
}) {
  // Hide approve/reject from the receiver — self-approval is blocked
  // server-side — unless a tier-1 approver (OWNER/ADMIN).
  const isSelfReceived = detail.receivedBy?.id === currentUserId;
  const canApprove = (detail.status === "PENDING" || detail.status === "MATCHED" || detail.status === "DISPUTED") && (!isSelfReceived || canSelfApprove);
  const canPay = canManage && (detail.status === "APPROVED" || detail.status === "PAID");
  const [showPayment, setShowPayment] = useState(false);
  return (
    <div className="space-y-4">
      {/* Summary row */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <DetailStat label="Subtotal" value={formatCurrency(Number(detail.subtotal))} />
        <DetailStat label="GST" value={formatCurrency(Number(detail.gstAmount))} />
        <DetailStat label="Total" value={formatCurrency(Number(detail.totalAmount))} accent="brand" />
        <div className="space-y-1">
          <p className="text-micro text-muted-foreground">Status</p>
          <StatusBadge status={detail.status} />
        </div>
      </div>

      {/* Match result */}
      <div className="rounded-md border border-border p-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-label font-medium text-foreground">Three-Way Match</span>
          <MatchStatusBadge status={detail.matchStatus} />
        </div>
        {detail.matchDetails && (
          <>
            {detail.matchDetails.matched ? (
              <p className="text-meta text-success flex items-center gap-1.5">
                <Check className="h-3.5 w-3.5" />
                All lines matched — invoice agrees with PO and goods receipt.
              </p>
            ) : (
              <div className="space-y-1.5">
                <p className="text-meta text-danger flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {detail.matchDetails.variances.length} variance(s) found:
                </p>
                <div className="rounded-md bg-muted/40 p-2 space-y-1">
                  {detail.matchDetails.variances.map((v, i) => (
                    <div key={i} className="text-micro text-muted-foreground">
                      <span className="font-medium text-foreground">Line {v.line}</span> · {v.field}: expected{" "}
                      <span className="tnum">{v.expected}</span>, actual <span className="tnum">{v.actual}</span>{" "}
                      (variance <span className="tnum text-danger">{v.variance}</span>)
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
        {!detail.matchDetails && (
          <p className="text-meta text-muted-foreground">
            No purchase order linked — match not run. This invoice requires manual review.
          </p>
        )}
        {detail.matchNotes && (
          <p className="text-micro text-muted-foreground border-t border-border pt-2">{detail.matchNotes}</p>
        )}
      </div>

      {/* PO + GRN details */}
      {detail.purchaseOrder && (
        <div className="space-y-2">
          <p className="text-label font-medium text-foreground">
            PO {detail.purchaseOrder.poNumber}{" "}
            <Badge variant="muted" className="ml-1">{detail.purchaseOrder.status}</Badge>
          </p>
          <div className="rounded-md border border-border overflow-hidden">
            <table className="w-full text-meta">
              <thead className="bg-muted/30 text-muted-foreground">
                <tr>
                  <th className="px-2 py-1.5 text-left font-medium">Material</th>
                  <th className="px-2 py-1.5 text-right font-medium">Ordered</th>
                  <th className="px-2 py-1.5 text-right font-medium">Received</th>
                  <th className="px-2 py-1.5 text-right font-medium">Unit Cost</th>
                </tr>
              </thead>
              <tbody>
                {detail.purchaseOrder.lines.map((l) => {
                  const received = detail.purchaseOrder!.goodsReceipts
                    .flatMap((gr) => gr.lines)
                    .filter((gl) => gl.materialId === l.materialId)
                    .reduce((s, gl) => s + Number(gl.qtyReceived), 0);
                  return (
                    <tr key={l.id} className="border-t border-border">
                      <td className="px-2 py-1.5 text-foreground">{l.materialName}</td>
                      <td className="px-2 py-1.5 text-right tnum">{l.qtyOrdered}</td>
                      <td className="px-2 py-1.5 text-right tnum">{received.toFixed(3)}</td>
                      <td className="px-2 py-1.5 text-right tnum">{formatCurrency(Number(l.unitCost))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Approval info */}
      {detail.approvedBy && (
        <p className="text-micro text-muted-foreground">
          Approved by {detail.approvedBy.name}
          {detail.approvedAt ? ` on ${formatDate(detail.approvedAt)}` : ""}
        </p>
      )}

      {/* Original bill document */}
      <InvoiceDocumentSection invoiceId={detail.id} docUrl={detail.invoiceDocumentUrl} docName={detail.invoiceDocumentName} />

      {/* Actions */}
      <div className="flex justify-end gap-2 border-t border-border pt-3">
        <a href={`/print/supplier-invoice/${detail.id}`} target="_blank" rel="noopener noreferrer">
          <Button variant="outline" size="sm">
            <FileText className="h-3.5 w-3.5" /> Print Invoice
          </Button>
        </a>
        {canManage && canApprove && (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onAction("reject")}
              disabled={actionLoading}
            >
              <X className="h-3.5 w-3.5" /> Dispute
            </Button>
            <Button size="sm" onClick={() => onAction("approve")} disabled={actionLoading}>
              <Check className="h-3.5 w-3.5" /> Approve
            </Button>
          </>
        )}
        {canPay && (
          <Button size="sm" onClick={() => setShowPayment(true)}>
            <IndianRupee className="h-3.5 w-3.5" /> Record Payment
          </Button>
        )}
        {canManage && detail.status !== "VOID" && detail.status !== "PAID" && (
          <Button variant="outline" size="sm" className="text-danger" onClick={() => onAction("void")} disabled={actionLoading}>
            <X className="h-3.5 w-3.5" /> Void
          </Button>
        )}
      </div>
      {canPay && (
        <SupplierPaymentFormDialog
          open={showPayment}
          onOpenChange={setShowPayment}
          suppliers={suppliers as unknown as SupplierRow[]}
          defaultSupplierId={detail.supplier.id}
          defaultAmount={Number(detail.totalAmount)}
        />
      )}
    </div>
  );
}

// ── Invoice Document Section — shows the uploaded original bill + allows upload ──
function InvoiceDocumentSection({
  invoiceId,
  docUrl,
  docName,
}: {
  invoiceId: string;
  docUrl: string | null;
  docName: string | null;
}) {
  const [uploading, setUploading] = useState(false);
  const [currentDoc, setCurrentDoc] = useState<{ url: string; name: string } | null>(
    docUrl ? { url: docUrl, name: docName ?? "Invoice" } : null,
  );

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      // Step 1: Upload the file
      const formData = new FormData();
      formData.append("file", await compressPhoto(file), file.name);
      const uploadRes = await fetch("/api/uploads", { method: "POST", body: formData });
      const uploadData = await uploadRes.json();
      if (!uploadRes.ok) throw new Error(uploadData.error ?? "Upload failed");

      // Step 2: Link it to the invoice
      const res = await fetch(`/api/supplier-invoices/${invoiceId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upload-document",
          invoiceDocumentUrl: uploadData.url,
          invoiceDocumentName: file.name,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to link document");
      setCurrentDoc({ url: uploadData.url, name: file.name });
      toast.success("Original bill uploaded");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to upload");
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  }

  return (
    <div className="rounded-md border border-border p-3 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-label font-medium text-foreground">Original Bill / Invoice Copy</span>
      </div>
      {currentDoc ? (
        <div className="flex items-center gap-2">
          <FileText className="size-4 shrink-0 text-muted-foreground" />
          <a
            href={currentDoc.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm text-brand hover:underline truncate flex-1"
          >
            {currentDoc.name}
          </a>
          <label className="text-micro text-muted-foreground cursor-pointer hover:text-foreground">
            Replace
            <input type="file" className="hidden" onChange={handleUpload} accept="image/*,.pdf" disabled={uploading} />
          </label>
        </div>
      ) : (
        <label className="flex items-center gap-2 rounded-md border border-dashed border-border px-3 py-2.5 text-sm text-muted-foreground cursor-pointer hover:bg-muted/20">
          {uploading ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
          {uploading ? "Uploading…" : "Upload the supplier's original bill (PDF / image)"}
          <input aria-hidden="true" tabIndex={-1} type="file" className="hidden" onChange={handleUpload} accept="image/*,.pdf" disabled={uploading} />
        </label>
      )}
    </div>
  );
}

function DetailStat({ label, value, accent }: { label: string; value: string; accent?: "brand" }) {
  return (
    <div className="space-y-1">
      <p className="text-micro text-muted-foreground">{label}</p>
      <p className={`text-body font-semibold tnum ${accent === "brand" ? "text-brand" : "text-foreground"}`}>{value}</p>
    </div>
  );
}

// ── New Invoice Form Dialog ────────────────────────────────────────

function SupplierInvoiceFormDialog({
  open,
  onOpenChange,
  suppliers,
  purchaseOrders,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  suppliers: SupplierOption[];
  purchaseOrders: PoOption[];
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [localSuppliers, setLocalSuppliers] = useState<SupplierOption[]>(suppliers);
  useEffect(() => { setLocalSuppliers(suppliers); }, [suppliers]);
  const [form, setForm] = useState({
    invoiceNumber: "",
    supplierId: "",
    purchaseOrderId: "",
    invoiceDate: localDateISO(),
    dueDate: "",
    subtotal: "",
    gstAmount: "",
    totalAmount: "",
    hsnCode: "",
  });
  // Invoice lines for three-way matching — auto-filled from PO when selected
  type InvLine = { materialId: string; materialName: string; unit: string; quantity: string; unitPrice: string; gstRate: string };
  const [invLines, setInvLines] = useState<InvLine[]>([]);

  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [docFile, setDocFile] = useState<{ url: string; name: string } | null>(null);

  useEffect(() => {
    if (open) {
      setForm({
        invoiceNumber: "",
        supplierId: "",
        purchaseOrderId: "",
        invoiceDate: localDateISO(),
        dueDate: "",
        subtotal: "",
        gstAmount: "",
        totalAmount: "",
        hsnCode: "",
      });
      setInvLines([]);
      setDocFile(null);
    }
  }, [open]);

  // When a PO is selected, fetch its lines and auto-fill invoice lines
  type PoLine = { materialId: string; materialName: string; unit: string | null; qtyOrdered: number; unitCost: number; gstRate: number };
  const { data: poDetail, loading: poLinesLoading } = useFetch<{ lines?: PoLine[] }>(
    form.purchaseOrderId ? `/api/purchase-orders/${form.purchaseOrderId}` : null,
  );
  useEffect(() => {
    if (!form.purchaseOrderId) {
      setInvLines([]);
      return;
    }
    if (!poDetail?.lines) return;
    setInvLines(poDetail.lines.map((l) => ({
      materialId: l.materialId,
      materialName: l.materialName,
      unit: l.unit ?? "",
      quantity: String(l.qtyOrdered),
      unitPrice: String(l.unitCost),
      gstRate: String(l.gstRate),
    })));
    // Auto-fill subtotal from lines
    const sub = poDetail.lines.reduce((s, l) => s + toNum(l.qtyOrdered * l.unitCost), 0);
    const gst = poDetail.lines.reduce((s, l) => s + toNum(l.qtyOrdered * l.unitCost * (l.gstRate / 100)), 0);
    setForm((f) => ({ ...f, subtotal: sub.toFixed(2), gstAmount: gst.toFixed(2), totalAmount: (sub + gst).toFixed(2) }));
  }, [poDetail, form.purchaseOrderId]);

  // Filter POs by selected supplier
  const filteredPos = form.supplierId
    ? purchaseOrders.filter((p) => p.supplierId === form.supplierId)
    : purchaseOrders;

  function set(key: keyof typeof form, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  async function handleDocUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingDoc(true);
    try {
      const formData = new FormData();
      formData.append("file", await compressPhoto(file), file.name);
      const res = await fetch("/api/uploads", { method: "POST", body: formData });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Upload failed");
      setDocFile({ url: data.url, name: file.name });
      toast.success("Document uploaded");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to upload document");
    } finally {
      setUploadingDoc(false);
      e.target.value = "";
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.invoiceNumber.trim()) {
      toast.error("Invoice number is required");
      return;
    }
    if (!form.supplierId) {
      toast.error("Supplier is required");
      return;
    }
    const subtotal = Number(form.subtotal);
    const gstAmount = form.gstAmount ? Number(form.gstAmount) : 0;
    // If the user didn't type a total, compute it as subtotal + GST so the
    // recorded total always matches the supplier's actual bill.
    const totalAmount = form.totalAmount ? Number(form.totalAmount) : subtotal + gstAmount;
    if (Number.isNaN(subtotal) || subtotal < 0) {
      toast.error("Subtotal must be a valid number >= 0");
      return;
    }
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        invoiceNumber: form.invoiceNumber.trim(),
        supplierId: form.supplierId,
        invoiceDate: form.invoiceDate,
        subtotal,
        totalAmount,
      };
      if (form.purchaseOrderId) payload.purchaseOrderId = form.purchaseOrderId;
      if (form.dueDate) payload.dueDate = form.dueDate;
      if (form.gstAmount) payload.gstAmount = Number(form.gstAmount);
      if (form.hsnCode.trim()) payload.hsnCode = form.hsnCode.trim();
      if (docFile) {
        payload.invoiceDocumentUrl = docFile.url;
        payload.invoiceDocumentName = docFile.name;
      }
      // Send invoice lines for three-way matching (only if we have them)
      if (invLines.length > 0) {
        payload.lines = invLines
          .filter((l) => l.materialId && l.quantity && l.unitPrice)
          .map((l) => ({
            materialId: l.materialId,
            quantity: Number(l.quantity),
            unitPrice: Number(l.unitPrice),
            gstRate: l.gstRate ? Number(l.gstRate) : undefined,
          }));
      }

      const res = await fetch("/api/supplier-invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to create invoice");
      toast.success("Supplier invoice created");
      onOpenChange(false);
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New Supplier Invoice"
      description="Record a supplier invoice and run three-way matching against the linked purchase order."
      className="max-w-lg"
    >
      <form onSubmit={onSubmit} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="si-number">Invoice # *</Label>
            <Input
              id="si-number"
              value={form.invoiceNumber}
              onChange={(e) => set("invoiceNumber", e.target.value)}
              placeholder="e.g. INV-2024-001"
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="si-date">Invoice Date *</Label>
            <Input
              id="si-date"
              type="date"
              value={form.invoiceDate}
              onChange={(e) => set("invoiceDate", e.target.value)}
              required
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="si-supplier">Supplier *</Label>
          <SelectWithCreate
            value={form.supplierId}
            onChange={(v) => {
              set("supplierId", v);
              set("purchaseOrderId", ""); // reset PO when supplier changes
            }}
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
          <Label htmlFor="si-po">Purchase Order (optional)</Label>
          <Select
            id="si-po"
            value={form.purchaseOrderId}
            onChange={(e) => set("purchaseOrderId", e.target.value)}
            disabled={!form.supplierId}
          >
            <option value="">No PO (manual match)</option>
            {filteredPos.map((p) => (
              <option key={p.id} value={p.id}>{p.poNumber}</option>
            ))}
          </Select>
          {form.supplierId && filteredPos.length === 0 && (
            <p className="text-micro text-muted-foreground">No purchase orders for this supplier.</p>
          )}
        </div>

        {/* HSN/SAC code — for service invoices or header-level classification */}
        <div className="space-y-1.5">
          <Label htmlFor="si-hsn">HSN/SAC Code</Label>
          <HsnSacSearch
            value={form.hsnCode}
            onCodeChange={(code) => set("hsnCode", code)}
            placeholder="Search or type HSN/SAC code…"
          />
          <p className="text-micro text-muted-foreground">
            Optional — used for service invoices or header-level GST classification.
          </p>
        </div>

        {/* Invoice lines — auto-filled from PO, editable for three-way matching */}
        {form.purchaseOrderId && (
          <div className="space-y-1.5">
            <Label>Invoice Lines (for three-way match)</Label>
            {poLinesLoading ? (
              <p className="text-micro text-muted-foreground">Loading PO lines…</p>
            ) : invLines.length > 0 ? (
              <div className="rounded-md border border-border overflow-hidden">
                <table className="w-full text-meta">
                  <thead className="bg-muted/30 text-muted-foreground">
                    <tr>
                      <th className="px-2 py-1.5 text-left font-medium">Material</th>
                      <th className="px-2 py-1.5 text-right font-medium">Qty</th>
                      <th className="px-2 py-1.5 text-right font-medium">Rate</th>
                      <th className="px-2 py-1.5 text-right font-medium">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invLines.map((l, i) => (
                      <tr key={i} className="border-t border-border">
                        <td className="px-2 py-1.5 text-foreground">
                          {l.materialName}
                          {l.unit && <span className="text-muted-foreground"> /{l.unit}</span>}
                        </td>
                        <td className="px-2 py-1.5">
                          <input aria-label="Quantity"
                            type="number"
                            min="0"
                            step="any"
                            value={l.quantity}
                            onChange={(e) => {
                              const next = [...invLines];
                              next[i] = { ...l, quantity: e.target.value };
                              setInvLines(next);
                            }}
                            className="w-20 rounded border border-border px-1.5 py-0.5 text-right tnum text-sm"
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <input aria-label="Unit Price"
                            type="number"
                            min="0"
                            step="0.01"
                            value={l.unitPrice}
                            onChange={(e) => {
                              const next = [...invLines];
                              next[i] = { ...l, unitPrice: e.target.value };
                              setInvLines(next);
                            }}
                            className="w-24 rounded border border-border px-1.5 py-0.5 text-right tnum text-sm"
                          />
                        </td>
                        <td className="px-2 py-1.5 text-right tnum text-foreground">
                          {(Number(l.quantity) * Number(l.unitPrice)).toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-micro text-muted-foreground">No lines on this PO.</p>
            )}
            <p className="text-micro text-muted-foreground">
              Adjust qty/rate to match the actual invoice. The system will run three-way matching against the PO and GRN.
            </p>
          </div>
        )}

        <div className="grid grid-cols-3 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="si-subtotal">Subtotal *</Label>
            <Input
              id="si-subtotal"
              type="number"
              min="0"
              step="0.01"
              value={form.subtotal}
              onChange={(e) => set("subtotal", e.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="si-gst">GST Amount</Label>
            <Input
              id="si-gst"
              type="number"
              min="0"
              step="0.01"
              value={form.gstAmount}
              onChange={(e) => set("gstAmount", e.target.value)}
              placeholder="0"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="si-total">Total *</Label>
            <Input
              id="si-total"
              type="number"
              min="0"
              step="0.01"
              value={form.totalAmount}
              onChange={(e) => set("totalAmount", e.target.value)}
              placeholder={form.subtotal || "0"}
              required
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="si-due">Due Date</Label>
          <Input
            id="si-due"
            type="date"
            value={form.dueDate}
            onChange={(e) => set("dueDate", e.target.value)}
          />
        </div>

        {/* Original bill document upload */}
        <div className="space-y-1.5">
          <Label>Original Bill / Invoice Copy</Label>
          {docFile ? (
            <div className="flex items-center gap-2 rounded-md border border-border bg-muted/20 px-3 py-2">
              <FileText className="size-4 shrink-0 text-muted-foreground" />
              <span className="text-sm truncate flex-1">{docFile.name}</span>
              <button aria-label="Close" type="button" onClick={() => setDocFile(null)} className="text-muted-foreground hover:text-danger">
                <X className="size-3.5" />
              </button>
            </div>
          ) : (
            <label className="flex items-center gap-2 rounded-md border border-dashed border-border px-3 py-2.5 text-sm text-muted-foreground cursor-pointer hover:bg-muted/20">
              {uploadingDoc ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
              {uploadingDoc ? "Uploading…" : "Upload PDF / image of the supplier's bill"}
              <input type="file" className="hidden" onChange={handleDocUpload} accept="image/*,.pdf" />
            </label>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Creating…" : "Create Invoice"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}