"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useUrlFilter } from "@/lib/use-url-filter";
import { useConfirm } from "@/lib/use-confirm";
import { toast } from "sonner";
import { Plus, ShoppingCart, Users, Download, FileSpreadsheet, ChevronDown, ContactRound, FileText, Bell, LayoutGrid, Rows3, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { useTabParam } from "@/lib/use-tab-param";
import { EmptyState } from "@/components/empty-state";
import { DataTable, type Column } from "@/components/ui/data-table";
import { StatusPill } from "@/components/page";
import { CustomersView } from "./customers-view";
import { LeadPipelineView } from "./lead-pipeline-view";
import { SellAssetDialog } from "./sell-asset-dialog";
import { SaleDetailDialog } from "./sale-detail-dialog";
import { BbaPipelineBoard } from "./bba-pipeline-board";
import { CustomerFormDialog } from "./customer-form-dialog";
import { SmsView, type SmsRow } from "@/components/sms/sms-view";
import { isSaleInstallmentOverdue } from "@/lib/sale-dues";
import { localDateISO, formatCurrency, formatDate } from "@/lib/utils";
import { downloadCSV, downloadExcel } from "@/lib/export";
import { useHydratedDate } from "@/lib/use-hydrated-date";
import type { AssetSaleRow, CustomerRow, LeadRow } from "@/lib/types";

export function SalesView({
  leads,
  sales,
  customers,
  projects,
  units,
  assignees,
  defaultTab = "pipeline",
  smsItems,
  smsPermissions,
  permissions,
}: {
  leads: LeadRow[];
  sales: AssetSaleRow[];
  customers: CustomerRow[];
  projects: { id: string; name: string }[];
  units: { id: string; projectId: string; projectName: string; label: string }[];
  assignees: { id: string; name: string }[];
  defaultTab?: string;
  smsItems?: SmsRow[];
  smsPermissions?: { canCreate: boolean; canManage?: boolean };
  permissions?: { canCreateSale?: boolean; canManage?: boolean };
}) {
  const initialTab = defaultTab === "customers" ? "customers" : defaultTab === "sales" ? "sales" : defaultTab === "bank-sms" ? "bank-sms" : "pipeline";
  const [tab, setTab] = useTabParam(
    ["pipeline", "sales", "customers", "bank-sms"] as const,
    initialTab,
  );
  const router = useRouter();
  const searchParams = useSearchParams();
  const autoOpenSaleId = searchParams.get("sale");
  const autoOpenNewSale = searchParams.get("newSale") === "1";
  const initialCustomerId = searchParams.get("customer");
  const initialUnitId = searchParams.get("unit");

  const customerOptions = useMemo(
    () => customers.map((c) => ({ id: c.id, name: c.name })),
    [customers],
  );
  const [customerCreateOpen, setCustomerCreateOpen] = useState(false);

  // Lifted sale-detail state — shared across Sales and Customers tabs so
  // clicking a sale from the customer detail dialog works from either tab.
  const [globalSelectedSale, setGlobalSelectedSale] = useState<AssetSaleRow | null>(null);

  return (
    <div className="space-y-5">
      {/* Tab order mirrors the funnel (Lead → Customer → Sale); Bank SMS stays last. */}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="pipeline">
            <span className="flex items-center gap-1.5"><ContactRound className="h-3.5 w-3.5" /> Pipeline</span>
          </TabsTrigger>
          <TabsTrigger value="customers">
            <span className="flex items-center gap-1.5"><Users className="h-3.5 w-3.5" /> Customers</span>
          </TabsTrigger>
          <TabsTrigger value="sales">
            <span className="flex items-center gap-1.5"><ShoppingCart className="h-3.5 w-3.5" /> Bookings</span>
          </TabsTrigger>
          {smsItems ? (
            <TabsTrigger value="bank-sms">
              <span className="flex items-center gap-1.5"><MessageSquare className="h-3.5 w-3.5" /> Bank SMS</span>
            </TabsTrigger>
          ) : null}
        </TabsList>

        <TabsContent value="pipeline">
          <LeadPipelineView
            leads={leads}
            projects={projects}
            units={units}
            assignees={assignees}
            canManage={permissions?.canManage ?? false}
          />
        </TabsContent>
        <TabsContent value="sales">
          <SalesTab
            sales={sales}
            customers={customerOptions}
            projects={projects}
            permissions={permissions}
            onAddCustomer={() => setCustomerCreateOpen(true)}
            autoOpenSaleId={autoOpenSaleId}
            autoOpenNewSale={autoOpenNewSale}
            initialCustomerId={initialCustomerId}
            initialUnitId={initialUnitId}
          />
        </TabsContent>
        <TabsContent value="customers">
          <CustomersTab
            customers={customers}
            sales={sales}
            permissions={permissions}
            onSelectSale={(s) => setGlobalSelectedSale(s)}
          />
        </TabsContent>
        {smsItems ? (
          <TabsContent value="bank-sms">
            <SmsView items={smsItems} canCreate={smsPermissions?.canCreate ?? false} canManage={smsPermissions?.canManage ?? false} />
          </TabsContent>
        ) : null}
      </Tabs>

      {/* Shared sale detail dialog — opened from either Sales or Customers tab */}
      <SaleDetailDialog
        open={globalSelectedSale != null}
        onOpenChange={(o) => !o && setGlobalSelectedSale(null)}
        sale={globalSelectedSale}
        permissions={permissions}
      />

      {/* Inline customer creation — opened from the "Add a customer" button
          on the sales tab when there are no customers yet. No tab switch. */}
      <CustomerFormDialog
        open={customerCreateOpen}
        onOpenChange={setCustomerCreateOpen}
        customer={null}
        onCreated={() => {
          setCustomerCreateOpen(false);
          // Refresh to pick up the new customer in the customers list
          router.refresh();
        }}
      />
    </div>
  );
}

// ───────────────────────────────────────────────────────────
//  Sales tab
// ───────────────────────────────────────────────────────────

/** Column definitions for the Sales DataTable — mirrors the visual
 *  language of the Procurement Orders table (mono numbers, StatusPill,
 *  inline progress bars) so the two hub pages read as one product. */
function buildSaleColumns(today: string | null): Column<AssetSaleRow>[] {
  return [
  {
    key: "saleNumber",
    label: "Sale No.",
    sortable: true,
    render: (s) => (
      <span className="font-mono text-caption font-semibold text-foreground">{s.saleNumber}</span>
    ),
  },
  {
    key: "asset",
    label: "Asset",
    sortable: true,
    sortValue: (s) => s.assetType === "LAND" ? (s.landParcelNumber ?? "") : s.assetType === "PROJECT" ? (s.projectName ?? "") : (s.builtUnitNumber ?? ""),
    render: (s) => (
      <span className="font-medium text-foreground">
        {s.assetType === "LAND"
          ? `Plot ${s.landParcelNumber ?? "—"}`
          : s.assetType === "PROJECT"
            ? `Project ${s.projectName ?? "—"}`
            : `Unit ${s.builtUnitNumber ?? "—"}`}
      </span>
    ),
  },
  {
    key: "customerName",
    label: "Customer",
    sortable: true,
    render: (s) => <span className="text-foreground">{s.customerName}</span>,
  },
  {
    key: "projectName",
    label: "Project",
    sortable: true,
    render: (s) => <span className="text-muted-foreground">{s.projectName}</span>,
  },
  {
    key: "status",
    label: "Status",
    sortable: true,
    render: (s) => <StatusPill status={s.status} />,
  },
  {
    key: "paymentStatus",
    label: "Payment",
    sortable: true,
    render: (s) => {
      // Count overdue installments from the payment schedule
      const overdueCount = today && s.status !== "CANCELLED"
        ? s.paymentSchedule?.items?.filter((item) => isSaleInstallmentOverdue(item, today)).length ?? 0
        : 0;
      return (
        <div className="flex items-center gap-1.5">
          <StatusPill status={s.paymentStatus} />
          {overdueCount > 0 && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-danger/10 px-1.5 py-0.5 text-micro font-medium text-danger" title={`${overdueCount} overdue installment${overdueCount > 1 ? "s" : ""}`}>
              {overdueCount} overdue
            </span>
          )}
        </div>
      );
    },
  },
  {
    key: "dealSource",
    label: "Source",
    sortable: true,
    render: (s) => (
      <span className={`text-caption ${s.dealSource === "BROKER" ? "text-brand" : "text-muted-foreground"}`}>
        {s.dealSource === "BROKER" ? "Broker" : "Self"}
      </span>
    ),
  },
  {
    key: "bbaStatus",
    label: "BBA",
    sortable: true,
    sortValue: (s) => s.bbaNo ?? "",
    render: (s) => {
      if (s.bbaDocumentUrl) {
        return (
          <a href={s.bbaDocumentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-caption text-success hover:underline">
            <FileText className="h-3 w-3" /> Signed
          </a>
        );
      }
      if (s.bbaNo) {
        return <span className="text-caption text-success font-medium">Signed</span>;
      }
      return <span className="text-caption text-warning">Pending</span>;
    },
  },
  {
    key: "salePrice",
    label: "Sale Price",
    align: "right",
    sortable: true,
    render: (s) => <span className="font-semibold text-foreground">{formatCurrency(s.salePrice)}</span>,
  },
  {
    key: "totalPaid",
    label: "Collected",
    align: "right",
    sortable: true,
    render: (s) => {
      const payPct = s.salePrice > 0 ? Math.min(100, (s.totalPaid / s.salePrice) * 100) : 0;
      if (s.status === "CANCELLED") return <span className="text-muted-foreground">—</span>;
      return (
        <div className="flex items-center justify-end gap-2">
          <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
            <div
              className={`h-full ${payPct === 100 ? "bg-success" : payPct > 0 ? "bg-warning" : "bg-muted-foreground/30"}`}
              style={{ width: `${payPct}%` }}
            />
          </div>
          <span className="text-micro tnum text-muted-foreground w-8">{Math.round(payPct)}%</span>
        </div>
      );
    },
  },
  {
    key: "balanceDue",
    label: "Balance",
    align: "right",
    sortable: true,
    render: (s) => {
      if (s.status === "CANCELLED") return <span className="text-muted-foreground">—</span>;
      if (s.balanceDue <= 0) return <span className="text-success font-medium tnum">₹0</span>;
      return <span className="font-medium tnum text-warning">{formatCurrency(s.balanceDue)}</span>;
    },
  },
  {
    key: "profit",
    label: "Profit",
    align: "right",
    sortable: true,
    render: (s) =>
      s.profit === 0 ? (
        <span className="text-muted-foreground">—</span>
      ) : (
        <span className={`font-semibold tnum ${s.profit >= 0 ? "text-success" : "text-danger"}`}>
          {s.profit >= 0 ? "+" : ""}{formatCurrency(s.profit)}
        </span>
      ),
  },
  {
    key: "saleDate",
    label: "Date",
    sortable: true,
    sortValue: (s) => new Date(s.saleDate),
    render: (s) => <span className="text-muted-foreground">{formatDate(s.saleDate)}</span>,
  },
  ];
}

function SalesTab({
  sales,
  customers,
  projects,
  permissions,
  onAddCustomer,
  autoOpenSaleId,
  autoOpenNewSale,
  initialCustomerId,
  initialUnitId,
}: {
  sales: AssetSaleRow[];
  customers: { id: string; name: string }[];
  projects: { id: string; name: string }[];
  permissions?: { canCreateSale?: boolean; canManage?: boolean };
  onAddCustomer?: () => void;
  autoOpenSaleId?: string | null;
  autoOpenNewSale?: boolean;
  initialCustomerId?: string | null;
  initialUnitId?: string | null;
}) {
  const [view, setView] = useState<"board" | "table">("board");
  const [statusFilter, setStatusFilter] = useUrlFilter<string>("st", "");
  const [stageFilter, setStageFilter] = useUrlFilter<string>("sale_stage", "");
  const [payFilter, setPayFilter] = useUrlFilter<string>("pay", "");
  const [bbaFilter, setBbaFilter] = useUrlFilter<string>("bba", "");
  const [dateFrom, setDateFrom] = useUrlFilter<string>("from", "");
  const [dateTo, setDateTo] = useUrlFilter<string>("to", "");
  const [formOpen, setFormOpen] = useState(Boolean(autoOpenNewSale));
  const [selected, setSelected] = useState<AssetSaleRow | null>(null);
  const [confirm, confirmDialog] = useConfirm();
  const [sendingReminders, setSendingReminders] = useState(false);
  const reminderInFlight = useRef(false);
  const now = useHydratedDate();
  const today = now ? localDateISO(now) : null;
  const columns = useMemo(() => buildSaleColumns(today), [today]);

  // Auto-open sale detail when navigated with ?sale={id}
  useEffect(() => {
    if (autoOpenSaleId && sales.length > 0) {
      const sale = sales.find((s) => s.id === autoOpenSaleId);
      if (sale) setSelected(sale);
    }
  }, [autoOpenSaleId, sales]);

  const filtered = useMemo(
    () => sales.filter((s) => {
      if (statusFilter && s.status !== statusFilter) return false;
      if (stageFilter && s.saleStage !== stageFilter) return false;
      if (payFilter === "OVERDUE") {
        if (s.status === "CANCELLED" || !s.paymentSchedule?.items?.some((item) => isSaleInstallmentOverdue(item, today))) return false;
      } else if (payFilter === "OUTSTANDING" ? s.paymentStatus === "PAID" : payFilter && s.paymentStatus !== payFilter) {
        return false;
      }
      if (bbaFilter === "signed" && !s.bbaNo && !s.bbaDocumentUrl) return false;
      if (bbaFilter === "pending" && (s.bbaNo || s.bbaDocumentUrl)) return false;
      if (dateFrom && s.saleDate < dateFrom) return false;
      if (dateTo && s.saleDate > dateTo) return false;
      return true;
    }),
    [sales, statusFilter, stageFilter, payFilter, bbaFilter, dateFrom, dateTo, today],
  );

  // ── View toggle — Board vs Table (shared between both branches) ──
  const viewToggle = (
    <div className="flex items-center gap-1 rounded-md border border-border p-0.5">
      <button
        onClick={() => setView("board")}
        className={`flex items-center gap-1 rounded px-2 py-1 text-caption font-medium transition-colors ${view === "board" ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"}`}
      >
        <LayoutGrid className="size-3" /> Board
      </button>
      <button
        onClick={() => setView("table")}
        className={`flex items-center gap-1 rounded px-2 py-1 text-caption font-medium transition-colors ${view === "table" ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"}`}
      >
        <Rows3 className="size-3" /> Table
      </button>
    </div>
  );

  // ── Toolbar controls — same visual language as Procurement's PO table:
  //    inline appearance-none <select> with a floating chevron, and
  //    icon-only export buttons with a hover tooltip. ─────────────────
  const filterSelect = (
    value: string,
    onChange: (v: string) => void,
    width: number,
    options: { value: string; label: string }[],
    ariaLabel?: string,
  ) => (
    <div className="relative shrink-0" style={{ width }}>
      <select
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{ width }}
        className="h-8 shrink-0 appearance-none rounded-md border border-input bg-card pl-2.5 pr-7 text-[13px] text-foreground transition-[border-color,box-shadow] hover:border-border-strong focus-visible:border-brand focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/20"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
    </div>
  );

  async function handleSendReminders() {
    if (reminderInFlight.current) return;
    reminderInFlight.current = true;
    setSendingReminders(true);
    try {
      const previewRes = await fetch("/api/sales/send-reminders");
      const preview = await previewRes.json();
      if (!previewRes.ok) throw new Error(preview.error ?? "Failed to load reminder preview");
      const rent = preview.rentReminders;
      const sale = preview.saleReminders;
      const total = rent.count + sale.count;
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
            {rent.count > 0 && (
              <span className="block">
                • <strong>{rent.count} rent reminder{rent.count === 1 ? "" : "s"}</strong> — {formatCurrency(rent.totalAmount)} overdue
                {rent.sample.length > 0 && ` (${rent.sample.map((s: { tenantName: string }) => s.tenantName).join(", ")}${rent.count > rent.sample.length ? ", …" : ""})`}
              </span>
            )}
            {sale.count > 0 && (
              <span className="block">
                • <strong>{sale.count} instalment reminder{sale.count === 1 ? "" : "s"}</strong> — {formatCurrency(sale.totalAmount)} due
                {sale.sample.length > 0 && ` (${sale.sample.map((s: { customerName: string }) => s.customerName).join(", ")}${sale.count > sale.sample.length ? ", …" : ""})`}
              </span>
            )}
            <span className="block text-muted-foreground">Also checks project milestones for newly-due instalments.</span>
          </span>
        ),
        confirmLabel: `Send ${total}`,
      });
      if (!ok) return;

      const res = await fetch("/api/sales/send-reminders", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to send reminders");
      toast.success("Payment reminders sent", {
        description: `${data.saleReminders?.sent ?? 0} sale reminders · ${data.rentReminders?.sent ?? 0} rent reminders`,
      });
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to send reminders");
    } finally {
      reminderInFlight.current = false;
      setSendingReminders(false);
    }
  }

  const trailingButtons = (
    <>
      {view === "table" && permissions?.canManage && (
        <Button variant="outline" size="sm" onClick={handleSendReminders} disabled={sendingReminders}>
          <Bell data-icon="inline-start" />
          {sendingReminders ? "Preparing..." : "Send reminders"}
        </Button>
      )}
      <div className="group relative">
        <button
          onClick={() => downloadCSV(`sales-${localDateISO()}.csv`, filtered as unknown as Record<string, unknown>[], [
            { key: "saleNumber", label: "Sale No." },
            { key: "assetType", label: "Asset Type" },
            { key: "landParcelNumber", label: "Land Parcel" },
            { key: "builtUnitNumber", label: "Built Unit" },
            { key: "customerName", label: "Customer" },
            { key: "projectName", label: "Project" },
            { key: "salePrice", label: "Sale Price", format: (v) => formatCurrency(Number(v)) },
            { key: "totalPaid", label: "Collected", format: (v) => formatCurrency(Number(v)) },
            { key: "status", label: "Status" },
            { key: "paymentStatus", label: "Payment" },
            { key: "saleDate", label: "Date", format: (v) => v ? formatDate(String(v)) : "" },
          ])}
          disabled={filtered.length === 0}
          aria-label="Export CSV"
          className="inline-flex h-7 items-center justify-center rounded-md border border-input bg-card px-2 text-caption font-medium text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          <Download className="size-3.5" />
        </button>
        <span className="pointer-events-none absolute top-full left-1/2 mt-1 -translate-x-1/2 whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-[11px] text-background opacity-0 transition-opacity group-hover:opacity-100 z-50">
          Export CSV
        </span>
      </div>
      <div className="group relative">
        <button
          onClick={() => downloadExcel("sales-revenue")}
          disabled={filtered.length === 0}
          aria-label="Export Excel"
          className="inline-flex h-7 items-center justify-center rounded-md border border-input bg-card px-2 text-caption font-medium text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          <FileSpreadsheet className="size-3.5" />
        </button>
        <span className="pointer-events-none absolute top-full left-1/2 mt-1 -translate-x-1/2 whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-[11px] text-background opacity-0 transition-opacity group-hover:opacity-100 z-50">
          Export Excel
        </span>
      </div>
    </>
  );

  return (
    <div className="space-y-4">
      {sales.length === 0 ? (
        <EmptyState
          icon={<ShoppingCart className="h-5 w-5" />}
          title="No sales yet"
          description={
            customers.length === 0
              ? "Create a customer first, then record your first sale."
              : "Record your first asset sale (land or built unit)."
          }
          action={
            customers.length > 0 && (permissions?.canCreateSale ?? false) ? (
              <Button onClick={() => setFormOpen(true)} size="sm"><Plus className="h-4 w-4" /> New Sale</Button>
            ) : customers.length === 0 ? (
              <Button onClick={() => onAddCustomer?.()} size="sm"><Users className="h-4 w-4" /> Add a customer</Button>
            ) : undefined
          }
        />
      ) : view === "board" ? (
        /* ── BBA Pipeline Board (kanban) ───────────────────────────
           The 4QT-style pipeline: Booked → BBA Signed → Payments →
           Registry → Completed. Each card shows the unit, customer,
           paid %, next due installment, and BBA/registry badges. */
        <>
          <div className="flex items-center justify-between gap-2">
            {viewToggle}
            <div className="flex items-center gap-1.5">
              {trailingButtons}
              {customers.length > 0 && (permissions?.canCreateSale ?? false) && (
                <Button onClick={() => setFormOpen(true)} size="sm"><Plus className="h-4 w-4" /> New Sale</Button>
              )}
            </div>
          </div>
          <BbaPipelineBoard
            sales={filtered}
            projects={projects}
            onSelectSale={(s) => setSelected(s)}
            onSendReminders={permissions?.canManage ? handleSendReminders : undefined}
            remindersBusy={sendingReminders}
          />
        </>
      ) : (
        /* ── Data Table view (enterprise-grade) ────────────────────
           Dense, sortable columns — the same shape as the Procurement
           Orders table so Sales stops feeling like a different app. */
        <>
        <div className="flex items-center justify-between gap-2">
          {viewToggle}
        </div>
        <div className="rounded-lg border border-border overflow-hidden">
          <DataTable
            data={filtered}
            onRowClick={(s) => setSelected(s)}
            initialSort={{ key: "saleDate", direction: "desc" }}
            columns={columns}
            searchable
            searchPlaceholder="Search by sale no, customer, project…"
            showTotals
            sumColumns={["salePrice", "totalPaid", "balanceDue", "profit"]}
            totalFormat={(_key, sum) => formatCurrency(sum)}
            hideable
            pageSize={50}
            storageKey="sales"
            onAddRow={(permissions?.canCreateSale ?? false) && customers.length > 0 ? () => setFormOpen(true) : undefined}
            addRowLabel="New Sale"
            toolbarLeading={
              <div className="flex w-fit shrink-0 items-center gap-2">
                {filterSelect(statusFilter, setStatusFilter, 120, [
                  { value: "", label: "All statuses" },
                  { value: "ACTIVE", label: "Active" },
                  { value: "CANCELLED", label: "Cancelled" },
                ], "Filter by sale status")}
                {filterSelect(stageFilter, setStageFilter, 150, [
                  { value: "", label: "All stages" },
                  { value: "PENDING", label: "Pending" },
                  { value: "DEPOSIT_RECEIVED", label: "Deposit Received" },
                  { value: "COMPLETED", label: "Completed" },
                  { value: "CANCELLED", label: "Cancelled" },
                ], "Filter by sale stage")}
                {filterSelect(payFilter, setPayFilter, 130, [
                  { value: "", label: "All payments" },
                  { value: "OUTSTANDING", label: "Outstanding" },
                  { value: "OVERDUE", label: "Overdue" },
                  { value: "PENDING", label: "Pending" },
                  { value: "PARTIAL", label: "Partial" },
                  { value: "PAID", label: "Paid" },
                ], "Filter by payment status")}
                {filterSelect(bbaFilter, setBbaFilter, 120, [
                  { value: "", label: "All BBA" },
                  { value: "signed", label: "BBA Signed" },
                  { value: "pending", label: "BBA Pending" },
                ], "Filter by BBA status")}
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="h-8 shrink-0 rounded-md border border-input bg-card px-2.5 text-[13px] text-foreground transition-[border-color,box-shadow] hover:border-border-strong focus-visible:border-brand focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/20"
                  aria-label="Filter sales from date"
                />
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="h-8 shrink-0 rounded-md border border-input bg-card px-2.5 text-[13px] text-foreground transition-[border-color,box-shadow] hover:border-border-strong focus-visible:border-brand focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/20"
                  aria-label="Filter sales to date"
                />
              </div>
            }
            toolbarTrailing={trailingButtons}
          />
        </div>
        </>
      )}

      {customers.length === 0 && (
        <p className="rounded-md border border-dashed p-3 text-body text-muted-foreground">
          You need at least one customer to create a sale. Add one in the Customers tab.
        </p>
      )}

      <SellAssetDialog open={formOpen} onOpenChange={setFormOpen} customers={customers} initialCustomerId={initialCustomerId} initialUnitId={initialUnitId} />
      <SaleDetailDialog open={selected != null} onOpenChange={(o) => !o && setSelected(null)} sale={selected} permissions={permissions} />
      {confirmDialog}
    </div>
  );
}

// ───────────────────────────────────────────────────────────
//  Customers tab — delegates to the shared CustomersView
// ───────────────────────────────────────────────────────────

function CustomersTab({
  customers,
  sales,
  permissions,
  onSelectSale,
}: {
  customers: CustomerRow[];
  sales: AssetSaleRow[];
  permissions?: { canCreateSale?: boolean; canManage?: boolean };
  onSelectSale?: (sale: AssetSaleRow) => void;
}) {
  const canManage = permissions?.canManage ?? false;
  return (
    <CustomersView
      customers={customers}
      sales={sales}
      permissions={{ canCreate: canManage, canEdit: canManage, canDelete: canManage }}
      onSelectSale={onSelectSale}
    />
  );
}
