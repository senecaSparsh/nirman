import { notFound } from "next/navigation";
import { connection } from "next/server";
import { prisma } from "@nirman/db";
import type { AreaUnit, BuiltUnitStatus, BuiltUnitType, LandParcelStatus } from "@nirman/db";
import { bocwCessStatus, projectEscrowLedgerBalance, projectPnl } from "@nirman/services";
import { getCompany, toNum, getUserPermissions } from "@/lib/server";
import { loadSiteProgress } from "@/lib/site-pour-server";
import { PERM } from "@/lib/roles";
import { NoAccess } from "@/components/no-access";
import { ProjectHub, type ProjectHubData } from "@/components/projects/project-hub";
import type { PhaseRow } from "@/components/projects/phases-section";
import type {
  PurchaseOrderRow, TransferRow, BuiltUnitRow, LandParcelRow,
  StockMovementRow, ProjectCostRow, MaterialIssueListRow,
} from "@/lib/types";

const MOVEMENT_LABELS: Record<string, string> = {
  PURCHASE_RECEIPT: "Receipt",
  TRANSFER_IN: "Transfer In",
  TRANSFER_OUT: "Transfer Out",
  ISSUE_TO_PROJECT: "Issue",
  RETURN: "Return",
  ADJUSTMENT_IN: "Adjustment +",
  ADJUSTMENT_OUT: "Adjustment −",
  SUPPLIER_RETURN: "Supplier Return",
  SALE: "Sale",
  OPENING_BALANCE: "Opening Stock",
};
export async function ProjectDetailContent({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await params;
  const __effPerms = await getUserPermissions();
  if (!__effPerms.includes(PERM.PROJECTS_VIEW)) {
    return <NoAccess what="this project" permission={PERM.PROJECTS_VIEW} />;
  }
  const company = await getCompany();

  // Fetch the project with all relations
  const project = await prisma.project.findFirst({
    where: { id, companyId: company.id, deletedAt: null },
    include: {
      phases: { orderBy: { sortOrder: "asc" } },
      stockLocations: { where: { deletedAt: null }, orderBy: { name: "asc" } },
    },
  });
  if (!project) notFound();

  // Gather all project-scoped data in parallel
  const locationIds = project.stockLocations.map((l) => l.id);

  const [
    purchaseOrders, transfers, builtUnits, landParcels,
    stockMovements, projectCosts, materialIssues, equipmentAssignments, pnlResult, openRequisitionCount,
    boqItems, wbsNodes, workOrders, mbEntries, dprs,
  ] = await Promise.all([
    // POs for this project (PROJECT scope) or all company POs
    prisma.purchaseOrder.findMany({
      where: {
        companyId: company.id,
        OR: [{ projectId: id }, { procurementScope: "COMPANY" }],
      },
      orderBy: { createdAt: "desc" },
      take: 20,
      include: {
        supplier: { select: { name: true } },
        destinationLocation: { select: { id: true, name: true, type: true } },
        lines: { select: { qtyOrdered: true, qtyReceived: true, unitCost: true, gstRate: true } },
      },
    }),

    // Transfers involving this project's locations
    prisma.stockTransfer.findMany({
      where: {
        OR: [
          { fromLocationId: { in: locationIds } },
          { toLocationId: { in: locationIds } },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 20,
      include: {
        fromLocation: { select: { id: true, name: true, type: true, company: { select: { name: true } } } },
        toLocation: { select: { id: true, name: true, type: true, company: { select: { name: true } } } },
        lines: { select: { materialId: true, qty: true, material: { select: { name: true } } } },
        dispatchedBy: { select: { id: true, name: true } },
        receivedBy: { select: { id: true, name: true } },
      },
    }),

    // Built units for this project (with active sale info)
    prisma.builtUnit.findMany({
      take: 500,
      where: { projectId: id, deletedAt: null },
      orderBy: { unitNumber: "asc" },
      include: {
        phase: { select: { name: true } },
        assetSales: {
          where: { status: "ACTIVE" },
          select: {
            id: true, saleNumber: true, salePrice: true, profit: true,
            saleDate: true, paymentStatus: true,
            customer: { select: { name: true } },
          },
          take: 1,
        },
      },
    }),

    // Land parcels for this project (with child count)
    prisma.landParcel.findMany({
      take: 500,
      where: { projectId: id, deletedAt: null },
      orderBy: { number: "asc" },
      include: {
        parentParcel: { select: { number: true } },
        _count: { select: { children: true } },
      },
    }),

    // Stock movements at this project's locations
    locationIds.length > 0
      ? prisma.stockMovement.findMany({
          where: {
            OR: [
              { fromLocationId: { in: locationIds } },
              { toLocationId: { in: locationIds } },
            ],
          },
          orderBy: { timestamp: "desc" },
          take: 30,
          include: {
            material: { select: { name: true, unit: true } },
            fromLocation: { select: { name: true } },
            toLocation: { select: { name: true } },
          },
        })
      : Promise.resolve([]),

    // Project costs
    prisma.projectCost.findMany({
      take: 500,
      where: { projectId: id },
      orderBy: { date: "desc" },
      include: {
        project: { select: { name: true } },
        subcontractor: { select: { name: true } },
      },
    }),

    // Material issues to this project
    prisma.materialIssue.findMany({
      where: { projectId: id },
      orderBy: { issueDate: "desc" },
      take: 20,
      include: {
        fromLocation: { select: { name: true } },
        lines: { select: { qty: true, unitCost: true } },
        builtUnit: { select: { unitNumber: true } },
        subcontractor: { select: { name: true } },
        phase: { select: { name: true } },
      },
    }),

    // Equipment assigned to this project
    prisma.equipmentAssignment.findMany({
      take: 500,
      where: { projectId: id, status: "ACTIVE" },
      include: {
        equipment: { select: { id: true, assetTag: true, name: true, category: true, status: true, currentValue: true } },
      },
    }),

    // P&L
    projectPnl(id),

    // Open requisitions for this project
    prisma.materialRequisition.count({
      where: { projectId: id, status: { in: ["DRAFT", "SUBMITTED", "APPROVED"] } },
    }),

    // BOQ items for this project (LINE_ITEM type only — sections have no qty/rate)
    prisma.boqItem.findMany({
      where: { projectId: id, type: "LINE_ITEM" },
      orderBy: { sortOrder: "asc" },
      take: 50,
    }),

    // WBS nodes for this project
    prisma.wbsNode.findMany({
      where: { projectId: id },
      orderBy: { sortOrder: "asc" },
      take: 50,
      include: { parent: { select: { name: true } } },
    }),

    // Work orders for this project
    prisma.subcontractorWorkOrder.findMany({
      where: { projectId: id },
      orderBy: { createdAt: "desc" },
      take: 20,
      include: {
        subcontractor: { select: { name: true } },
        raBills: { select: { id: true } },
      },
    }),

    // Measurement book entries for this project
    prisma.measurementBookEntry.findMany({
      where: { projectId: id },
      orderBy: { measureDate: "desc" },
      take: 20,
      include: { boqItem: { select: { unit: true } } },
    }),

    // DPRs for this project
    prisma.dailyProgressReport.findMany({
      where: { projectId: id },
      orderBy: { date: "desc" },
      take: 20,
      include: {
        submittedBy: { select: { name: true } },
        _count: { select: { laborLines: true } },
      },
    }),
  ]);

  // Fetch active sales for this project's land parcels + built units (for sale info columns)
  const parcelIds = landParcels.map((p) => p.id);
  const [landSales, legalDocs] = await Promise.all([
    parcelIds.length > 0
      ? prisma.assetSale.findMany({
          take: 200,
          where: { landParcelId: { in: parcelIds }, assetType: "LAND", status: "ACTIVE" },
          select: {
            id: true, saleNumber: true, salePrice: true, profit: true, saleDate: true,
            landParcelId: true, paymentStatus: true,
            customer: { select: { name: true } },
          },
        })
      : Promise.resolve([]),
    // Legal documents for this project
    prisma.legalDocument.findMany({
      take: 500,
      where: { projectId: id, companyId: company.id, deletedAt: null },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
    }),
  ]);
  const saleByParcel = new Map(
    landSales.map((s) => [s.landParcelId!, {
      salePrice: toNum(s.salePrice),
      saleProfit: toNum(s.profit),
      saleNumber: s.saleNumber,
      saleDate: s.saleDate.toISOString(),
      customerName: s.customer.name,
    }]),
  );

  // RERA escrow position — 70% of cleared customer collections must be held
  // in the project's designated account (Section 4(2)(l)(D)). Cleared means
  // the same rule as sumClearedAssetSalePayments: non-void, non-pending,
  // non-bounced instruments.
  const escrowAgg = await prisma.assetSalePayment.aggregate({
    _sum: { amount: true },
    where: {
      assetSale: { projectId: id, companyId: company.id },
      status: { not: "VOID" },
      OR: [{ chequeStatus: null }, { chequeStatus: { notIn: ["PENDING", "BOUNCED"] } }],
    },
  });
  const escrowCollected = toNum(escrowAgg._sum?.amount);

  // Ledgered escrow balance — the actual 1060 account position for this
  // project's sale receipts. Computed collections tell you what SHOULD be
  // escrowed; the ledger tells you what IS. Drift between them means money
  // moved through the operating account.
  const escrowLedgerBalance = (await projectEscrowLedgerBalance(prisma, company.id, id)).toNumber();
  const [escrowWithdrawals, escrowWithdrawnAgg] = await Promise.all([
    prisma.escrowWithdrawal.findMany({
      where: { projectId: id },
      orderBy: { withdrawalNo: "desc" },
      take: 20,
    }),
    prisma.escrowWithdrawal.aggregate({
      where: { projectId: id, companyId: company.id, status: "POSTED" },
      _sum: { amount: true },
    }),
  ]);
  const escrowWithdrawnTotal = toNum(escrowWithdrawnAgg._sum.amount);

  // BOCW cess (D27) — assessed due vs payments for this project's
  // welfare-board liability. bocwCessStatus returns Decimal positions;
  // nulls mean "not computable yet" (no rate, or cost not computed).
  const cessStatus = await bocwCessStatus(company.id, id);
  const cessPayments = await prisma.bocwCessPayment.findMany({
    where: { projectId: id },
    orderBy: { paymentDate: "desc" },
    take: 20,
  });

  // Map POs to rows
  const poRows: PurchaseOrderRow[] = purchaseOrders.map((po) => {
    const totalOrdered = po.lines.reduce((s, l) => s + toNum(l.qtyOrdered), 0);
    const totalReceived = po.lines.reduce((s, l) => s + toNum(l.qtyReceived), 0);
    const subtotal = po.lines.reduce((s, l) => s + toNum(l.qtyOrdered) * toNum(l.unitCost), 0);
    const gstTotal = po.lines.reduce((s, l) => s + toNum(l.qtyOrdered) * toNum(l.unitCost) * toNum(l.gstRate) / 100, 0);
    return {
      id: po.id,
      poNumber: po.poNumber,
      supplierId: po.supplierId,
      supplierName: po.supplier.name,
      procurementScope: po.procurementScope as "COMPANY" | "PROJECT",
      projectId: po.projectId,
      projectName: null,
      destinationLocationId: po.destinationLocationId,
      destinationLocationName: po.destinationLocation?.name ?? "",
      destinationLocationType: po.destinationLocation?.type ?? "COMPANY_WAREHOUSE",
      status: po.status as PurchaseOrderRow["status"],
      orderDate: po.orderDate?.toISOString() ?? po.createdAt.toISOString(),
      expectedDate: po.expectedDate?.toISOString() ?? null,
      subtotal,
      gstTotal,
      total: subtotal + gstTotal,
      notes: po.notes,
      totalOrdered,
      totalReceived,
      receivedPct: totalOrdered > 0 ? Math.round((totalReceived / totalOrdered) * 100) : 0,
      createdAt: po.createdAt.toISOString(),
      createdById: po.createdById,
    };
  });

  // Map transfers to rows — include the linked gate pass so the detail panel
  // can surface "awaiting gate-pass approval" instead of dead Dispatch buttons.
  const projTransferGps = transfers.length
    ? await prisma.gatePass.findMany({
        where: { refType: "StockTransfer", refId: { in: transfers.map((t) => t.id) } },
        select: { refId: true, id: true, gatePassNumber: true, status: true },
        orderBy: { createdAt: "desc" },
      })
    : [];
  const gpByTransfer = new Map(projTransferGps.map((g) => [g.refId, g]));
  const transferRows: TransferRow[] = transfers.map((t) => ({
    id: t.id,
    transferNumber: t.transferNumber ?? null,
    fromLocationId: t.fromLocation.id,
    fromLocationName: t.fromLocation.name,
    fromLocationType: t.fromLocation.type,
    fromCompanyName: t.fromLocation.company?.name ?? null,
    toLocationId: t.toLocation.id,
    toLocationName: t.toLocation.name,
    toLocationType: t.toLocation.type,
    toCompanyName: t.toLocation.company?.name ?? null,
    status: t.status as TransferRow["status"],
    transferDate: t.transferDate.toISOString(),
    notes: t.notes,
    createdAt: t.createdAt.toISOString(),
    lineCount: t.lines.length,
    totalQty: t.lines.reduce((s, l) => s + toNum(l.qty), 0),
    materials: t.lines.map((l) => l.material.name),
    isInterCompany: t.isInterCompany,
    transferPriceTotal: t.transferPriceTotal ? toNum(t.transferPriceTotal) : null,
    vehicleNumber: t.vehicleNumber,
    vehicleType: t.vehicleType,
    driverName: t.driverName,
    driverPhone: t.driverPhone,
    transporterName: t.transporterName,
    challanNumber: t.challanNumber,
    deliveryMode: t.deliveryMode,
    packageCount: t.packageCount,
    dispatchedAt: t.dispatchedAt ? t.dispatchedAt.toISOString() : null,
    dispatchedByName: t.dispatchedBy?.name ?? null,
    receivedAt: t.receivedAt ? t.receivedAt.toISOString() : null,
    receivedByName: t.receivedBy?.name ?? null,
    gatePass: gpByTransfer.get(t.id) ?? null,
  }));

  // Map built units (with sale info from the active sale relation)
  const unitRows: BuiltUnitRow[] = builtUnits.map((u) => {
    const sale = u.assetSales[0];
    return {
      id: u.id,
      projectId: u.projectId,
      projectName: project.name,
      phaseId: u.phaseId,
      phaseName: u.phase?.name ?? null,
      unitType: u.unitType as BuiltUnitType,
      unitNumber: u.unitNumber,
      floor: u.floor,
      wing: u.wing,
      area: toNum(u.area),
      areaUnit: u.areaUnit as AreaUnit,
      // RERA fields
      carpetArea: u.carpetArea ? toNum(u.carpetArea) : null,
      superBuiltUpArea: u.superBuiltUpArea ? toNum(u.superBuiltUpArea) : null,
      balconyArea: u.balconyArea ? toNum(u.balconyArea) : null,
      clearHeight: u.clearHeight ? toNum(u.clearHeight) : null,
      hasLoadingDock: u.hasLoadingDock,
      status: u.status as BuiltUnitStatus,
      originType: u.originType as "CREATED" | "PURCHASED",
      acquisitionCost: toNum(u.acquisitionCost),
      purchaseDate: u.purchaseDate ? u.purchaseDate.toISOString() : null,
      landParcelId: u.landParcelId,
      productionCost: toNum(u.productionCost),
      askingPrice: u.askingPrice ? toNum(u.askingPrice) : null,
      currentValuation: toNum(u.currentValuation),
      nrvWriteDown: toNum(u.nrvWriteDown),
      saleId: u.saleId,
      salePrice: sale ? toNum(sale.salePrice) : null,
      saleProfit: sale ? toNum(sale.profit) : null,
      saleNumber: sale?.saleNumber ?? null,
      saleDate: sale ? sale.saleDate.toISOString() : null,
      customerName: sale?.customer.name ?? null,
    };
  });

  // Map land parcels (with sale info + child count)
  const parcelRows: LandParcelRow[] = landParcels.map((p) => {
    const sale = saleByParcel.get(p.id);
    return {
      id: p.id,
      landPurchaseId: p.landPurchaseId,
      parentParcelId: p.parentParcelId,
      parentParcelNumber: p.parentParcel?.number ?? null,
      number: p.number,
      area: toNum(p.area),
      areaUnit: p.areaUnit as AreaUnit,
      status: p.status as LandParcelStatus,
      acquisitionCost: toNum(p.acquisitionCost),
      askingPrice: p.askingPrice ? toNum(p.askingPrice) : null,
      currentValuation: toNum(p.currentValuation),
      isInfrastructure: p.isInfrastructure,
      marketValue: p.marketValue ? toNum(p.marketValue) : null,
      weightFactor: p.weightFactor ? toNum(p.weightFactor) : null,
      projectId: p.projectId,
      projectName: project.name,
      geometry: p.geometry,
      childCount: p._count.children,
      salePrice: sale?.salePrice ?? null,
      saleProfit: sale?.saleProfit ?? null,
      saleNumber: sale?.saleNumber ?? null,
      saleDate: sale?.saleDate ?? null,
      customerName: sale?.customerName ?? null,
    };
  });

  // Map stock movements
  const movementRows: StockMovementRow[] = stockMovements.map((m) => ({
    id: m.id,
    materialId: m.materialId,
    materialCode: "",
    materialName: m.material.name,
    unit: m.material.unit,
    movementType: m.movementType,
    movementLabel: MOVEMENT_LABELS[m.movementType] ?? m.movementType,
    fromLocationId: m.fromLocationId,
    fromLocationName: m.fromLocation?.name ?? null,
    toLocationId: m.toLocationId,
    toLocationName: m.toLocation?.name ?? null,
    qty: toNum(m.qty),
    unitCost: toNum(m.unitCost),
    balanceAfter: toNum(m.balanceAfter),
    balanceValueAfter: toNum(m.balanceValueAfter),
    reason: m.reason,
    refType: m.refType,
    refId: m.refId,
    userName: null,
    timestamp: m.timestamp.toISOString(),
    latitude: m.latitude,
    longitude: m.longitude,
  }));

  // Map project costs
  const costRows: ProjectCostRow[] = projectCosts.map((c) => ({
    id: c.id,
    projectId: c.projectId,
    projectName: project.name,
    costType: c.costType as ProjectCostRow["costType"],
    amount: toNum(c.amount),
    date: c.date.toISOString(),
    vendor: c.vendor,
    subcontractorId: c.subcontractorId,
    subcontractorName: c.subcontractor?.name ?? null,
    notes: c.notes,
    receiptUrl: c.receiptUrl,
  }));

  // Map material issues
  const issueRows: MaterialIssueListRow[] = materialIssues.map((i) => ({
    id: i.id,
    issueNumber: i.issueNumber ?? "",
    projectId: i.projectId,
    projectName: project.name,
    departmentId: i.departmentId,
    departmentName: null,
    departmentCode: null,
    fromLocationId: i.fromLocationId,
    fromLocationName: i.fromLocation?.name ?? "—",
    issueDate: i.issueDate.toISOString(),
    status: i.status,
    notes: i.notes,
    receiverName: i.receiverName,
    receiverMobile: i.receiverMobile,
    totalCost: i.lines.reduce((s, l) => s + toNum(l.qty) * toNum(l.unitCost), 0),
    roundOff: toNum(i.roundOff),
    totalAmount: toNum(i.totalAmount),
    lineCount: i.lines.length,
    builtUnitId: i.builtUnitId,
    builtUnitName: i.builtUnit?.unitNumber ?? null,
    subcontractorId: i.subcontractorId,
    subcontractorName: i.subcontractor?.name ?? null,
    phaseId: i.phaseId,
    phaseName: i.phase?.name ?? null,
    sourceDprId: i.sourceDprId,
    vehicleNumber: i.vehicleNumber,
    vehicleType: i.vehicleType,
    driverName: i.driverName,
    driverPhone: i.driverPhone,
  }));

  // Map equipment
  const equipmentRows = equipmentAssignments.map((a) => ({
    id: a.equipment.id,
    assetTag: a.equipment.assetTag,
    name: a.equipment.name,
    category: a.equipment.category,
    status: a.equipment.status,
    currentValue: toNum(a.equipment.currentValue),
    assignedAt: a.assignedAt.toISOString(),
  }));

  // Phases
  const phases: PhaseRow[] = project.phases.map((ph) => ({
    id: ph.id,
    name: ph.name,
    status: ph.status,
    startDate: ph.startDate?.toISOString() ?? null,
    endDate: ph.endDate?.toISOString() ?? null,
    budget: ph.budget ? toNum(ph.budget) : null,
    sortOrder: ph.sortOrder,
  }));

  // BOQ items
  const boqItemRows = boqItems.map((b) => ({
    id: b.id,
    description: b.description,
    unit: b.unit ?? "",
    qty: b.estimatedQty ? toNum(b.estimatedQty) : 0,
    rate: b.rate ? toNum(b.rate) : 0,
    amount: b.estimatedAmount ? toNum(b.estimatedAmount) : 0,
    category: null as string | null,
  }));

  // WBS nodes
  const wbsNodeRows = wbsNodes.map((n) => ({
    id: n.id,
    name: n.name,
    status: n.type, // WBS uses type, not status
    startDate: n.plannedStart?.toISOString() ?? null,
    endDate: n.plannedEnd?.toISOString() ?? null,
    progressPct: n.progressPct ? toNum(n.progressPct) : 0,
    parentNodeName: n.parent?.name ?? null,
  }));

  // Work orders
  const workOrderRows = workOrders.map((w) => ({
    id: w.id,
    woNumber: w.workOrderNumber,
    subcontractorName: w.subcontractor?.name ?? "—",
    status: w.status,
    totalValue: toNum(w.totalWorkDone),
    raBillCount: w.raBills?.length ?? 0,
    startDate: w.startDate?.toISOString() ?? null,
  }));

  // MB entries
  const mbEntryRows = mbEntries.map((m) => ({
    id: m.id,
    mbNumber: m.mbNumber,
    description: m.description,
    qty: toNum(m.measuredQty),
    unit: m.boqItem?.unit ?? "",
    status: m.status,
    date: m.measureDate.toISOString(),
  }));

  // DPRs
  const dprRows = dprs.map((d) => ({
    id: d.id,
    reportDate: d.date.toISOString(),
    workType: d.workType,
    approvalStatus: d.approvalStatus,
    labourCount: d._count.laborLines,
    notes: d.workSummary,
    submittedByName: d.submittedBy?.name ?? null,
  }));

  // Variance data
  const materialIssuesTotal = issueRows.reduce((s, i) => s + toNum(i.totalCost), 0);
  const labourCostTotal = costRows.filter((c) => c.costType === "LABOUR").reduce((s, c) => s + toNum(c.amount), 0);
  const otherCostsTotal = costRows.filter((c) => c.costType !== "LABOUR").reduce((s, c) => s + toNum(c.amount), 0);
  const workOrderTotal = workOrderRows.reduce((s, w) => s + toNum(w.totalValue), 0);
  const landCostTotal = parcelRows.reduce((s, p) => s + toNum(p.acquisitionCost), 0);
  const actualTotal = toNum(pnlResult.total);
  const budgetTotal = project.totalBudget ? toNum(project.totalBudget) : 0;

  // Stats
  const availableUnits = unitRows.filter((u) => u.status === "AVAILABLE" && u.saleId == null).length;
  const soldUnits = unitRows.filter((u) => u.saleId != null).length;
  const openPOCount = poRows.filter((p) => ["DRAFT", "APPROVED", "ORDERED", "PARTIAL"].includes(p.status)).length;

  // Site-progress card — same loader the live poll uses, over the full
  // project record (the lists above are truncated for display).
  const siteProgress = await loadSiteProgress(id);

  const hubData: ProjectHubData = {
    project: {
      id: project.id,
      name: project.name,
      type: project.type,
      status: project.status,
      address: project.address,
      description: project.description,
      startDate: project.startDate?.toISOString() ?? null,
      endDate: project.endDate?.toISOString() ?? null,
      totalBudget: project.totalBudget ? toNum(project.totalBudget) : null,
      totalProjectCost: project.totalProjectCost ? toNum(project.totalProjectCost) : null,
      costPerSqft: project.costPerSqft ? toNum(project.costPerSqft) : null,
      totalSellableArea: project.totalSellableArea ? toNum(project.totalSellableArea) : null,
      reraNumber: project.reraNumber,
      reraRegistrationDate: project.reraRegistrationDate?.toISOString() ?? null,
      reraValidityDate: project.reraValidityDate?.toISOString() ?? null,
      reraWebsiteUrl: project.reraWebsiteUrl,
      escrowBankName: project.escrowBankName,
      escrowAccountNo: project.escrowAccountNo,
      escrowCollected,
      escrowRequired: escrowCollected * 0.7,
      escrowLedgerBalance: project.escrowAccountNo ? escrowLedgerBalance : undefined,
      escrowWithdrawnTotal,
      escrowWithdrawals: escrowWithdrawals.map((w) => ({
        id: w.id, withdrawalNo: w.withdrawalNo, amount: toNum(w.amount), purpose: w.purpose,
        engineerName: w.engineerName, architectName: w.architectName, caName: w.caName,
        certificateUrl: __effPerms.includes(PERM.FINANCE_MANAGE) ? w.certificateUrl : null,
        certifiedCumulativeLimit: w.certifiedCumulativeLimit == null ? null : toNum(w.certifiedCumulativeLimit),
        status: w.status, createdAt: w.createdAt.toISOString(),
      })),
      // Withdrawal eligibility — RERA releases the escrow against engineer+
      // architect+CA certified construction cost. pnl.total is the project's
      // ledgered spend (materials + labour + contractors): the honest proxy.
      escrowSpent: toNum(pnlResult.total),
      bocwCessRate: cessStatus.rate == null ? null : cessStatus.rate.toNumber(),
      bocwCessRegNo: project.bocwCessRegNo,
      bocwAssessedDue: cessStatus.assessedDue == null ? null : cessStatus.assessedDue.toNumber(),
      bocwPaid: cessStatus.paid.toNumber(),
      bocwOutstanding: cessStatus.outstanding == null ? null : cessStatus.outstanding.toNumber(),
      bocwPayments: cessPayments.map((p) => ({
        id: p.id, amount: toNum(p.amount), paymentDate: p.paymentDate.toISOString(),
        challanNo: p.challanNo, notes: p.notes, status: p.status,
      })),
      lciThreshold: project.lciThreshold ? toNum(project.lciThreshold) : null,
      isPossessed: project.isPossessed,
      possessionDate: project.possessionDate?.toISOString() ?? null,
      possessionNotes: project.possessionNotes,
    },
    stats: {
      builtUnitCount: unitRows.length,
      availableUnits,
      soldUnits,
      landParcelCount: parcelRows.length,
      stockLocationCount: project.stockLocations.length,
      materialIssueCount: issueRows.length,
      openPOCount,
      openRequisitionCount,
      equipmentCount: equipmentRows.length,
    },
    pnl: {
      totalCost: toNum(pnlResult.total),
      revenue: toNum(pnlResult.revenue),
      profit: toNum(pnlResult.profit),
      margin: toNum(pnlResult.margin),
    },
    purchaseOrders: poRows,
    transfers: transferRows,
    builtUnits: unitRows,
    landParcels: parcelRows,
    stockMovements: movementRows,
    projectCosts: costRows,
    materialIssues: issueRows,
    phases,
    stockLocations: project.stockLocations.map((l) => ({
      id: l.id,
      name: l.name,
      type: l.type,
      address: l.address,
    })),
    equipment: equipmentRows,
    boqItems: boqItemRows,
    wbsNodes: wbsNodeRows,
    workOrders: workOrderRows,
    sitePour: siteProgress,
    mbEntries: mbEntryRows,
    dprs: dprRows,
    variance: {
      budgetTotal,
      actualTotal,
      variancePct: budgetTotal > 0 ? ((actualTotal - budgetTotal) / budgetTotal) * 100 : 0,
      materialIssuesTotal,
      labourCostTotal,
      workOrderTotal,
      otherCostsTotal,
      landCostTotal,
    },
    legalDocs: legalDocs.map((d) => ({
      id: d.id,
      landPurchaseId: d.landPurchaseId,
      projectId: d.projectId,
      type: d.type,
      title: d.title,
      authority: d.authority,
      status: d.status,
      appliesTo: d.appliesTo,
      docNumber: d.docNumber,
      sortOrder: d.sortOrder,
      prerequisiteType: d.prerequisiteType,
      obtained: d.obtained,
      applicationDate: d.applicationDate?.toISOString() ?? null,
      issueDate: d.issueDate?.toISOString() ?? null,
      validFrom: d.validFrom?.toISOString() ?? null,
      validTill: d.validTill?.toISOString() ?? null,
      amount: d.amount ? toNum(d.amount) : null,
      expectedRegistryDate: d.expectedRegistryDate?.toISOString() ?? null,
      documentUrl: d.documentUrl,
      documentName: d.documentName,
      notes: d.notes,
      createdAt: d.createdAt.toISOString(),
    })),
    canManageLegal: __effPerms.includes(PERM.LEGAL_MANAGE),
    canManageFinance: __effPerms.includes(PERM.FINANCE_MANAGE),
    canManage: __effPerms.includes(PERM.PROJECTS_MANAGE),
    canReallocate: __effPerms.includes(PERM.PROJECTS_MANAGE) || __effPerms.includes(PERM.FINANCE_MANAGE),
    quickActionPerms: {
      canCreatePO: __effPerms.includes(PERM.PROCUREMENT_MANAGE),
      canIssueMaterials: __effPerms.includes(PERM.STOCK_ISSUE),
      canManageUnits: __effPerms.includes(PERM.ASSETS_MANAGE),
      canCreateSale: __effPerms.includes(PERM.SALE_CREATE),
      canAddCost: __effPerms.includes(PERM.EXPENSE_CREATE) || __effPerms.includes(PERM.FINANCE_MANAGE),
    },
  };

  const editInitial = {
    name: project.name,
    type: project.type,
    status: project.status,
    address: project.address ?? "",
    state: project.state ?? "",
    startDate: project.startDate?.toISOString().slice(0, 10) ?? "",
    endDate: project.endDate?.toISOString().slice(0, 10) ?? "",
    totalBudget: project.totalBudget ? toNum(project.totalBudget) : undefined,
    description: project.description ?? "",
    reraNumber: project.reraNumber ?? "",
    reraRegistrationDate: project.reraRegistrationDate?.toISOString().slice(0, 10) ?? "",
    reraValidityDate: project.reraValidityDate?.toISOString().slice(0, 10) ?? "",
    reraWebsiteUrl: project.reraWebsiteUrl ?? "",
    escrowBankName: project.escrowBankName ?? "",
    escrowAccountNo: project.escrowAccountNo ?? "",
    bocwCessRate: project.bocwCessRate ? toNum(project.bocwCessRate) : null,
    bocwCessRegNo: project.bocwCessRegNo ?? "",
    lciThreshold: project.lciThreshold ? toNum(project.lciThreshold) : undefined,
  };

  return <ProjectHub data={hubData} editInitial={editInitial} />;
}
