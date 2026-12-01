import { MobileSkeletonList } from "@/components/mobile/mobile-skeleton";
import { prisma } from "@nirman/db";

import { getCompanyGroupIds,
  toNum,
  getCurrentUser,
  getCurrentUserMembership, scopeWhere, projectScopeFilter } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { summarizeLines } from "@/lib/line-summary";
import { canAutoApprove } from "@nirman/services";
import type { MobileColumnSpec } from "@/components/mobile/v2/export-share-bar";
import { MobileHubPage } from "@/components/mobile/v2/hub-page";
import { type DirectPurchaseListItem } from "./MobileProcurementList";
import { MobileProcurementHubTabs } from "./MobileProcurementHubTabs";

export default function MobileProcurementPage() {
  return (
    <MobileHubPage skeleton={<MobileSkeletonList rows={8} />} perm={PERM.PROCUREMENT_VIEW} what="procurement" permission="procurement.view" scopeAware>
      {async ({ company, actingRole, perms }) => {
        const groupCompanyIds = await getCompanyGroupIds(company);
        const canCreate = perms.includes(PERM.PROCUREMENT_MANAGE);
        // Indent creation is field-facing too (site engineers raise indents) —
        // REQUISITION_CREATE is granted to all roles that hold PROCUREMENT_MANAGE.
        const canCreateIndent = perms.includes(PERM.REQUISITION_CREATE);
        const canApprove = perms.includes(PERM.PO_APPROVE);
        const canApproveRequisition = perms.includes(PERM.REQUISITION_APPROVE);
        const canCreateQuotation = perms.includes(PERM.QUOTATION_MANAGE);
        const [membership, currentUser] = await Promise.all([getCurrentUserMembership(), getCurrentUser()]);
        const currentUserId = currentUser?.id ?? null;

        // ── Fetch data for all hub tabs + form dropdown data in parallel ──
        const BATCH_SIZE = 60;
        const [pos, directPurchases, reqs, quotationRequests, quotationProjects, quotationMaterials, formSuppliers, _formProjects, _formMaterials, formLocations, formCategories, formPurchaseOrders] = await Promise.all([
          // ── POs tab ──
          prisma.purchaseOrder.findMany({
            where: { ...await scopeWhere("PurchaseOrder"), companyId: { in: groupCompanyIds } },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: BATCH_SIZE + 1,
            include: {
              supplier: { select: { name: true } },
              lines: { select: { qtyOrdered: true, qtyReceived: true, material: { select: { name: true, unit: true } } } }}}),
          prisma.directPurchase.findMany({
            where: { companyId: company.id },
            orderBy: { billDate: "desc" },
            take: 60,
            include: {
              supplier: { select: { name: true } },
              location: { select: { name: true } },
              lines: { select: { qty: true } }}}),
          // ── Indents tab ──
          prisma.materialRequisition.findMany({
            where: { ...await scopeWhere("MaterialRequisition"),...await scopeWhere("MaterialRequisition"),  project: { companyId: company.id } },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: BATCH_SIZE + 1,
            include: {
              project: { select: { name: true } },
              lines: { select: { qtyRequested: true, material: { select: { name: true, unit: true } } } },
              vendorQuotes: { select: { id: true } },
              requestedBy: { select: { id: true, name: true } }}}),
          // ── Quotations tab ──
          prisma.quotationRequest.findMany({
            where: { ...await scopeWhere("QuotationRequest"), companyId: { in: groupCompanyIds } },
            orderBy: { createdAt: "desc" },
            take: 80,
            include: {
              project: { select: { id: true, name: true } },
              submittedBy: { select: { id: true, name: true } },
              lines: { select: { id: true, qtyRequired: true, materialId: true, material: { select: { name: true, unit: true } } } },
              quotes: {
                where: { status: { not: "REJECTED" } },
                select: {
                  id: true,
                  landedTotal: true,
                  status: true,
                  supplierId: true,
                  isCheapest: true}},
              convertedPo: { select: { id: true, poNumber: true, status: true } }}}),
          prisma.project.findMany({
            where: { ...await scopeWhere("Project"), companyId: company.id, deletedAt: null, ...await projectScopeFilter() },
            select: { id: true, name: true },
            orderBy: { name: "asc" }}),
          prisma.material.findMany({
            where: { deletedAt: null, companyId: company.id },
            select: {
              id: true,
              name: true,
              code: true,
              unit: true,
              hsnCode: true,
              gstRate: true},
            orderBy: { name: "asc" }}),
          // ── Form dropdown data ──
          prisma.supplier.findMany({
            where: { companyId: company.id, deletedAt: null },
            select: { id: true, name: true, phone: true },
            orderBy: { name: "asc" }}),
          // projects already fetched above as quotationProjects — reuse
          Promise.resolve(null),
          // materials already fetched above as quotationMaterials — reuse
          Promise.resolve(null),
          prisma.stockLocation.findMany({
            where: { ...await scopeWhere("StockLocation"), companyId: company.id, deletedAt: null },
            select: { id: true, name: true, type: true, projectId: true },
            orderBy: { name: "asc" }}),
          prisma.materialCategory.findMany({
            where: { deletedAt: null, companyId: company.id },
            select: { id: true, name: true, unit: true, hsnCode: true, gstRate: true },
            orderBy: { name: "asc" }}).then((rows) => rows.map((c) => ({ ...c, gstRate: c.gstRate ? c.gstRate.toNumber() : null }))),
          prisma.purchaseOrder.findMany({
            where: { ...await scopeWhere("PurchaseOrder"), status: { in: ["APPROVED", "ORDERED", "RECEIVED"] }, companyId: company.id },
            select: { id: true, poNumber: true, supplierId: true },
            orderBy: { createdAt: "desc" },
            take: 100}),
        ]);

        // ── Fetch supplier returns (separate query, not in Promise.all because
        //    it's simpler to keep it readable) ──
        const returns = await prisma.supplierReturn.findMany({
          where: { companyId: company.id },
          orderBy: { createdAt: "desc" },
          take: 80,
          include: {
            supplier: { select: { name: true } },
            lines: { select: { qty: true, unitCost: true } }}});

        // ── Goods-receipts archive — the cross-PO receiving history. Desktop
        //    has /goods-receipts as a standalone surface; on mobile it lives
        //    here as a hub tab so a storekeeper can find a challan without
        //    remembering which PO it came against. ──
        const goodsReceipts = await prisma.goodsReceipt.findMany({
          where: { purchaseOrder: { companyId: { in: groupCompanyIds } } },
          orderBy: { receiptDate: "desc" },
          take: 100,
          include: {
            purchaseOrder: { select: { id: true, poNumber: true, supplier: { select: { name: true } } } },
            location: { select: { name: true } },
            receivedBy: { select: { name: true } },
            lines: { select: { id: true } }}});

        // ── POs serialization ──
        const poHasMore = pos.length > BATCH_SIZE;
        const poBatch = poHasMore ? pos.slice(0, BATCH_SIZE) : pos;
        const poDraftCount = poBatch.filter((p) => p.status === "DRAFT").length;
        const poLastItem = poBatch[poBatch.length - 1];
        const poNextCursor = poHasMore && poLastItem
          ? `${poLastItem.createdAt.toISOString()}|${poLastItem.id}`
          : null;

        const poItems = poBatch.map((p) => {
          const qtyOrdered = p.lines.reduce((s, l) => s + toNum(l.qtyOrdered), 0);
          const qtyReceived = p.lines.reduce(
            (s, l) => s + (l.qtyReceived ? toNum(l.qtyReceived) : 0),
            0,
          );
          const isOverdue =
            (p.status === "ORDERED" || p.status === "PARTIAL") &&
            p.expectedDate != null &&
            new Date(p.expectedDate) < new Date();
          return {
            id: p.id,
            poNumber: p.poNumber,
            status: p.status,
            supplierName: p.supplier.name,
            expectedDate: p.expectedDate?.toISOString() ?? null,
            createdAt: p.createdAt.toISOString(),
            total: toNum(p.total),
            qtyOrdered,
            qtyReceived,
            isOverdue,
            createdById: p.createdById,
            itemSummary: summarizeLines(p.lines.map((l) => ({ name: l.material.name, qty: toNum(l.qtyOrdered), unit: l.material.unit })))};
        });

        const directPurchaseItems: DirectPurchaseListItem[] = directPurchases.map((d) => ({
          id: d.id,
          billNumber: d.billNumber,
          supplierName: d.supplier?.name ?? d.supplierName,
          locationName: d.location.name,
          billDate: d.billDate.toISOString(),
          billAmount: toNum(d.billAmount),
          status: d.status,
          lineCount: d.lines.length}));

        const poExportColumns: MobileColumnSpec[] = [
          { key: "poNumber", label: "PO Number" },
          { key: "supplierName", label: "Supplier" },
          { key: "status", label: "Status" },
          { key: "total", label: "Amount", format: "currency" },
          { key: "createdAt", label: "Created Date", format: "date" },
        ];

        // ── Indents serialization ──
        const reqHasMore = reqs.length > BATCH_SIZE;
        const reqBatch = reqHasMore ? reqs.slice(0, BATCH_SIZE) : reqs;
        // Only indents the viewer can approve — approve-perm + not their
        // own request (matches the approve gating on the detail rows).
        const selfApprove = canAutoApprove(actingRole);
        const reqSubmittedCount = reqBatch.filter(
          (r) => r.status === "SUBMITTED" && canApproveRequisition && (r.requestedBy?.id !== currentUser?.id || selfApprove),
        ).length;
        const reqLastItem = reqBatch[reqBatch.length - 1];
        const reqNextCursor = reqHasMore && reqLastItem
          ? `${reqLastItem.createdAt.toISOString()}|${reqLastItem.id}`
          : null;

        const indentItems = reqBatch.map((r) => ({
          id: r.id,
          reqNumber: r.reqNumber,
          status: r.status,
          projectName: r.project?.name ?? null,
          createdAt: r.createdAt.toISOString(),
          neededByDate: r.neededByDate?.toISOString() ?? null,
          lineCount: r.lines.length,
          itemSummary: summarizeLines(r.lines.map((l) => ({ name: l.material.name, qty: toNum(l.qtyRequested), unit: l.material.unit }))),
          quoteCount: r.vendorQuotes.length,
          minQuotesRequired: r.minQuotesRequired,
          quotesWaived: r.quotesWaived,
          convertedToPo: !!r.convertedPoId,
          rejectReason: r.rejectReason ?? null,
          requestedByName: r.requestedBy?.name ?? null,
          requestedById: r.requestedById ?? null}));

        const indentExportColumns: MobileColumnSpec[] = [
          { key: "reqNumber", label: "Indent #" },
          { key: "projectName", label: "Project" },
          { key: "status", label: "Status" },
          { key: "lineCount", label: "Total Items" },
          { key: "createdAt", label: "Created Date", format: "date" },
          { key: "neededByDate", label: "Needed By", format: "date" },
          { key: "requestedByName", label: "Requested By" },
        ];

        // ── Quotations serialization ──
        let pendingIds = new Set<string>();
        if (membership) {
          const directReports = await prisma.userCompany.findMany({
            where: { reportsToUserCompanyId: membership.id, user: { isHidden: { not: true } } },
            select: { id: true }});
          const reportIds = new Set(directReports.map((r) => r.id));
          pendingIds = new Set(
            quotationRequests
              .filter((r) => reportIds.has(r.submittedByUserCompanyId))
              .map((r) => r.id),
          );
        }

        const quotationItems = quotationRequests.map((r) => {
          const quotes = r.quotes;
          const cheapest = quotes.find((q) => q.isCheapest);
          return {
            id: r.id,
            requestNumber: r.requestNumber,
            title: r.title,
            status: r.status,
            projectName: r.project?.name ?? null,
            projectId: r.project?.id ?? null,
            submittedByName: r.submittedBy?.name ?? "—",
            createdAt: r.createdAt.toISOString(),
            lineCount: r.lines.length,
            itemSummary: summarizeLines(r.lines.map((l) => ({ name: l.material.name, qty: toNum(l.qtyRequired), unit: l.material.unit }))),
            quoteCount: quotes.length,
            minQuotesRequired: r.minQuotesRequired,
            quotesMet: toNum(quotes.length) >= toNum(r.minQuotesRequired),
            selectedQuoteId: r.selectedQuoteId ?? null,
            cheapestLandedTotal: cheapest ? toNum(cheapest.landedTotal) : null,
            isPendingMyApproval: pendingIds.has(r.id),
            convertedPo: r.convertedPo
              ? {
                  id: r.convertedPo.id,
                  poNumber: r.convertedPo.poNumber,
                  status: r.convertedPo.status}
              : null};
        });

        const quotationCatalog = {
          projects: quotationProjects.map((p) => ({ id: p.id, name: p.name })),
          materials: quotationMaterials.map((m) => ({
            id: m.id,
            name: m.name,
            code: m.code,
            unit: m.unit,
            hsnCode: m.hsnCode,
            gstRate: m.gstRate.toNumber()}))};

        const quotationExportColumns: MobileColumnSpec[] = [
          { key: "requestNumber", label: "Request #" },
          { key: "title", label: "Title" },
          { key: "projectName", label: "Project" },
          { key: "status", label: "Status" },
          { key: "quoteCount", label: "Quotes" },
          { key: "cheapestLandedTotal", label: "Cheapest Total", format: "currency" },
          { key: "createdAt", label: "Created", format: "date" },
        ];

        // ── Returns serialization ──
        const returnDraft = returns.filter((r) => r.status === "DRAFT");
        const returnSubmitted = returns.filter((r) => r.status === "SUBMITTED");
        const returnTotalValue = returns
          .filter((r) => r.status !== "CANCELLED")
          .reduce((s, r) => s + r.lines.reduce((ls, l) => ls + toNum(l.qty) * toNum(l.unitCost), 0), 0);

        const returnItems = returns.map((r) => ({
          id: r.id,
          returnNumber: r.returnNumber,
          status: r.status,
          returnDate: r.returnDate.toISOString(),
          creditNoteNo: r.creditNoteNo,
          supplierName: r.supplier.name,
          totalValue: r.lines.reduce((s, l) => s + toNum(l.qty) * toNum(l.unitCost), 0)}));

        const receiptItems = goodsReceipts.map((g) => ({
          id: g.id,
          purchaseOrderId: g.purchaseOrder.id,
          poNumber: g.purchaseOrder.poNumber,
          supplierName: g.purchaseOrder.supplier.name,
          locationName: g.location.name,
          receiptDate: g.receiptDate.toISOString(),
          inspectionStatus: g.inspectionStatus,
          challanNumber: g.challanNumber,
          lineCount: g.lines.length,
          receivedByName: g.receivedBy?.name ?? null}));

        const returnExportColumns: MobileColumnSpec[] = [
          { key: "returnNumber", label: "Return #" },
          { key: "supplierName", label: "Supplier" },
          { key: "returnDate", label: "Return Date", format: "date" },
          { key: "status", label: "Status" },
          { key: "totalValue", label: "Total Amount", format: "currency" },
        ];

        // ── Form data serialization (for FAB popup forms) ──
        const indentFormData = {
          projects: quotationProjects.map((p) => ({ id: p.id, name: p.name })),
          materials: quotationMaterials.map((m) => ({ id: m.id, name: m.name, code: m.code, unit: m.unit })),
          suppliers: formSuppliers.map((s) => ({ id: s.id, name: s.name }))};

        const poFormData = {
          suppliers: formSuppliers.map((s) => ({ id: s.id, name: s.name, phone: s.phone })),
          projects: quotationProjects.map((p) => ({ id: p.id, name: p.name })),
          materials: quotationMaterials.map((m) => ({
            id: m.id,
            name: m.name,
            code: m.code,
            unit: m.unit,
            gstRate: m.gstRate.toNumber(),
            barcode: null})),
          locations: formLocations.map((l) => ({ id: l.id, name: l.name, type: l.type, projectId: l.projectId })),
          categories: formCategories.map((c) => ({ id: c.id, name: c.name, unit: c.unit }))};

        const returnFormData = {
          suppliers: formSuppliers.map((s) => ({ id: s.id, name: s.name })),
          locations: formLocations.map((l) => ({ id: l.id, name: l.name, type: l.type })),
          materials: quotationMaterials.map((m) => ({ id: m.id, name: m.name, code: m.code, unit: m.unit })),
          purchaseOrders: formPurchaseOrders.map((p) => ({ id: p.id, poNumber: p.poNumber, supplierId: p.supplierId })),
          categories: formCategories.map((c) => ({ id: c.id, name: c.name, unit: c.unit }))};

        return (
          <MobileProcurementHubTabs
            indentItems={indentItems}
            indentCanCreate={canCreateIndent}
            indentCanApprove={canApproveRequisition}
            indentCanSelfApprove={canAutoApprove(actingRole)}
            indentCurrentUserId={currentUserId}
            indentSubmittedCount={reqSubmittedCount}
            indentLoadMoreUrl="/api/mobile/list/requisitions"
            indentNextCursor={reqNextCursor}
            indentExportColumns={indentExportColumns}
            indentFormData={indentFormData}
            quotationItems={quotationItems}
            quotationCanCreate={canCreateQuotation}
            quotationCatalog={quotationCatalog}
            quotationExportColumns={quotationExportColumns}
            poItems={poItems}
            poCanCreate={canCreate}
            poCanApprove={canApprove}
            poCanSelfApprove={canAutoApprove(actingRole)}
            poCurrentUserId={currentUserId}
            poDraftCount={poDraftCount}
            poLoadMoreUrl="/api/mobile/list/procurement"
            poNextCursor={poNextCursor}
            poExportColumns={poExportColumns}
            poDirectPurchases={directPurchaseItems}
            poDirectPurchaseExportRows={directPurchaseItems as unknown as Record<string, unknown>[]}
            poFormData={poFormData}
            returnItems={returnItems}
            receiptItems={receiptItems}
            returnCanCreate={canCreate}
            returnTotalValue={returnTotalValue}
            returnPendingCount={returnDraft.length + returnSubmitted.length}
            returnExportColumns={returnExportColumns}
            returnFormData={returnFormData}
          />
        );
      }}
    </MobileHubPage>
  );
}
