import { prisma, type Prisma } from "@nirman/db";
import { withSerializableTransaction } from "./transaction";
import Decimal from "decimal.js";
import { recordMovement, withStockTransaction, refreshMaterialCurrentCost } from "./stock-ledger";
import { reallocateProjectCosts } from "./valuation";
import { logAction } from "./audit";
import { postMaterialIssue, postMaterialIssueToDepartment, reverseJournalEntry } from "./gl-posting";
import { autoSyncEntryToTally } from "./auto-sync";
import { ServiceError } from "./errors";
import { assertGatePassApproved, autoCreateGatePassFromRef } from "./gate-pass";
import { emitNotificationEvent, NotificationEventType } from "./notification-event-bus";
import { nextSequenceNumber, companyScopedPrefix } from "./sequence";

/**
 * Generate the next SA-YYMMDD-NNNN slip number for a material issue.
 * Called inside a transaction so the count is consistent.
 */
async function generateIssueNumber(tx: Prisma.TransactionClient, companyId: string): Promise<string> {
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const prefix = await companyScopedPrefix(tx, companyId, `SA-${ymd}-`);
  return nextSequenceNumber(tx, prefix, 4);
}

/**
 * Issue Service — issue materials from a stock location to a project.
 *
 * This is the "consumption" step: materials leave stock and their cost (at MAC)
 * accumulates into the project's material cost. Triggers cost-per-sqft reallocation.
 *
 * The fromLocation can be any location (company warehouse or a project site) —
 * it doesn't have to belong to the same project being issued to.
 */

interface IssueMaterialsInput {
  projectId: string;
  fromLocationId: string;
  // Caller's company — the target project must belong to it. Without this a
  // caller could issue stock "to" another company's project, writing a
  // MaterialIssue + stock movement inside that tenant.
  companyId: string;
  issuedById?: string;
  notes?: string;
  receiverName?: string;
  receiverMobile?: string;
  // Vehicle — how the goods were transported from store to site
  vehicleNumber?: string;
  vehicleType?: string;
  vehiclePhotoUrl?: string;
  driverName?: string;
  driverPhone?: string;
  /** Supplier-side e-way bill for a dispatch over ₹50K. */
  ewayBillNo?: string;
  roundOff?: Decimal | number | string;
  builtUnitId?: string;
  // Link to the approved requisition that authorized this issue.
  // Optional for emergency/ad-hoc issues, but recommended per owner flow.
  requisitionId?: string;
  lines: {
    materialId: string;
    qty: Decimal | number | string;
    lotNumber?: string | null;
  }[];
}

/**
 * Consume requisition allocation for an issue — the approval ceiling.
 *
 * A requisition approved for 50 units authorizes at most 50 units to leave
 * the store: each linked issue increments `qtyIssued` per line (aggregating
 * duplicate materials), and any line without a matching requisition line —
 * or exceeding the remaining authorization — refuses. Consumption happens
 * inside the issue's serializable transaction, so two issues racing the same
 * requisition can't both pass; `cancelMaterialIssue` releases the allocation.
 */
async function consumeRequisitionAllocation(
  tx: Prisma.TransactionClient,
  requisitionId: string,
  lines: { materialId: string; qty: Decimal | number | string }[],
) {
  const wanted = new Map<string, Decimal>();
  for (const l of lines) {
    wanted.set(l.materialId, (wanted.get(l.materialId) ?? new Decimal(0)).plus(l.qty));
  }
  const reqLines = await tx.materialRequisitionLine.findMany({
    where: { requisitionId, materialId: { in: [...wanted.keys()] } },
  });
  for (const [materialId, qty] of wanted) {
    const rl = reqLines.filter((r) => r.materialId === materialId);
    if (rl.length === 0) {
      throw new ServiceError("This material is not on the linked requisition — issue not authorized", 400);
    }
    const requested = rl.reduce((s, r) => s.plus(r.qtyRequested), new Decimal(0));
    const issued = rl.reduce((s, r) => s.plus(r.qtyIssued), new Decimal(0));
    const remaining = requested.minus(issued);
    if (qty.gt(remaining)) {
      throw new ServiceError(
        `Issue exceeds the requisition's authorization: requested ${qty}, ${remaining} remaining of ${requested} approved`,
        400,
      );
    }
    // Distribute the consumption across the requisition's lines for this
    // material (oldest first) so per-line qtyIssued stays ≤ qtyRequested.
    let left = qty;
    for (const r of rl) {
      if (left.lte(0)) break;
      const take = Decimal.min(left, new Decimal(r.qtyRequested).minus(r.qtyIssued));
      if (take.lte(0)) continue;
      await tx.materialRequisitionLine.update({
        where: { id: r.id },
        data: { qtyIssued: new Decimal(r.qtyIssued).plus(take).toString() },
      });
      left = left.minus(take);
    }
  }
}

async function assertNoRecentDuplicateIssue(
  tx: Prisma.TransactionClient,
  where: Prisma.MaterialIssueWhereInput,
) {
  const dupe = await tx.materialIssue.findFirst({
    where: { ...where, cancelledAt: null, issueDate: { gte: new Date(Date.now() - 15_000) } },
    select: { issueNumber: true },
  });
  if (dupe) {
    throw new ServiceError(`An identical issue (${dupe.issueNumber ?? "just recorded"}) was recorded moments ago — if this is a genuinely separate issue, wait a few seconds and retry.`);
  }
}

export async function issueMaterialsToProject(input: IssueMaterialsInput) {
  let projectCompanyId = "";
  let projectName = "";
  const result = await withStockTransaction(async (tx) => {
    // Validate project
    const project = await tx.project.findFirst({
      where: { id: input.projectId, companyId: input.companyId, deletedAt: null },
    });
    if (!project) throw new Error("Project not found or deleted");
    projectCompanyId = project.companyId ?? "";
    projectName = project.name ?? "";
    if (project.status === "ON_HOLD") {
      throw new Error("Cannot issue materials to an ON_HOLD project");
    }

    // Validate location — must belong to this company (a foreign tenant's
    // location id reads as "not found", never leaks or drains their stock)
    const location = await tx.stockLocation.findFirst({
      where: { id: input.fromLocationId, companyId: input.companyId, deletedAt: null },
    });
    if (!location) throw new Error("Source location not found or deleted");

    // Validate builtUnitId belongs to the project (if specified)
    if (input.builtUnitId) {
      const unit = await tx.builtUnit.findFirst({
        where: { id: input.builtUnitId, projectId: input.projectId },
      });
      if (!unit) throw new Error("Built unit not found or does not belong to this project");
      // A SOLD unit's cost basis is frozen at sale and it never rejoins the
      // allocatable pool — direct material cost issued to it posts WIP that
      // can never capitalize onto any asset. Refuse; PLANNED is fine (cost
      // waits in WIP until the unit becomes sellable).
      if (unit.status === "SOLD") {
        throw new Error("Cannot issue materials to a SOLD unit — its cost basis is frozen at sale");
      }
    }

    // Validate lines
    if (input.lines.length === 0) throw new Error("Issue must have at least one line");
    const materialIds = input.lines.map((l) => l.materialId);
    const materials = await tx.material.findMany({
      where: { id: { in: materialIds }, companyId: project.companyId, deletedAt: null },
    });
    if (materials.length !== materialIds.length) {
      throw new Error("One or more materials not found or deleted");
    }
    for (const line of input.lines) {
      if (!new Decimal(line.qty).gt(0)) throw new Error("Issue qty must be > 0");
    }

    // Process each line: record movement + capture cost. Movement ids are
    // collected so they can be linked to the issue row once it exists —
    // without refId the ledger loses which issue produced each movement.
    const lineResults: { materialId: string; qty: Decimal; unitCost: Decimal; lineCost: Decimal }[] = [];
    const movementIds: string[] = [];
    let totalCost = new Decimal(0);

    for (const line of input.lines) {
      const result = await recordMovement(tx, {
        materialId: line.materialId,
        movementType: "ISSUE_TO_PROJECT",
        fromLocationId: input.fromLocationId,
        qty: new Decimal(line.qty),
        refType: "MATERIAL_ISSUE",
        userId: input.issuedById,
        lotNumber: line.lotNumber ?? undefined,
        companyId: project.companyId,
      });
      movementIds.push(result.movement.id);

      const lineCost = new Decimal(line.qty).times(result.newMAC);
      totalCost = totalCost.plus(lineCost);
      lineResults.push({
        materialId: line.materialId,
        qty: new Decimal(line.qty),
        unitCost: result.newMAC,
        lineCost,
      });
    }

    // Validate requisition if provided — must be APPROVED
    if (input.requisitionId) {
      const req = await tx.materialRequisition.findUnique({
        where: { id: input.requisitionId },
        select: { id: true, status: true, projectId: true, departmentId: true, project: { select: { companyId: true } } },
      });
      if (!req) throw new Error("Requisition not found");
      if (req.status !== "APPROVED") {
        throw new Error(`Cannot issue against a requisition with status ${req.status} — requisition must be APPROVED first`);
      }
      // The requisition must be FOR this project in this company — otherwise
      // an issue can be linked to another project's (or another tenant's)
      // approval, falsifying the authorization trail.
      if (req.projectId !== input.projectId || req.project?.companyId !== project.companyId) {
        throw new Error("Requisition does not belong to this project");
      }
      // Consume the authorization — qty caps at what the requisition approved.
      await consumeRequisitionAllocation(tx, req.id, input.lines);
    }

    await assertNoRecentDuplicateIssue(tx, { projectId: input.projectId, fromLocationId: input.fromLocationId, issuedById: input.issuedById ?? null, totalCost });

    // Create MaterialIssue + lines (audit record)
    const roundOff = input.roundOff ? new Decimal(input.roundOff) : new Decimal(0);
    const materialIssue = await tx.materialIssue.create({
      data: {
        issueNumber: await generateIssueNumber(tx, project.companyId),
        projectId: input.projectId,
        fromLocationId: input.fromLocationId,
        issuedById: input.issuedById,
        notes: input.notes,
        totalCost,
        roundOff,
        totalAmount: totalCost.plus(roundOff),
        builtUnitId: input.builtUnitId ?? null,
        requisitionId: input.requisitionId ?? null,
        receiverName: input.receiverName,
        receiverMobile: input.receiverMobile,
        vehicleNumber: input.vehicleNumber,
        vehicleType: input.vehicleType,
        vehiclePhotoUrl: input.vehiclePhotoUrl,
        driverName: input.driverName,
        driverPhone: input.driverPhone,
        ewayBillNo: input.ewayBillNo ?? null,
        lines: {
          create: lineResults.map((l, i) => ({
            materialId: l.materialId,
            qty: l.qty,
            unitCost: l.unitCost,
            lotNumber: input.lines[i]?.lotNumber ?? null,
          })),
        },
      },
      include: { lines: true },
    });

    if (movementIds.length > 0) {
      await tx.stockMovement.updateMany({
        where: { id: { in: movementIds } },
        data: { refId: materialIssue.id },
      });
    }

    // Trigger cost reallocation (materials consumed → project cost changes → costPerSqft changes)
    await reallocateProjectCosts(tx, input.projectId);

    // Post to the General Ledger: move cost from inventory into WIP for the project.
    await postMaterialIssue(tx, {
      companyId: project.companyId,
      materialIssueId: materialIssue.id,
      projectId: input.projectId,
      postedById: input.issuedById,
      totalCost,
    });

    if (input.issuedById) {
      await logAction(tx, {
        userId: input.issuedById,
        companyId: project.companyId,
        action: "MATERIAL_ISSUE_CREATE",
        entityType: "MaterialIssue",
        entityId: materialIssue.id,
        after: { projectId: input.projectId, totalCost },
      });
    }

    return { materialIssue, totalCost };
  });

  // Auto-sync to Tally (best-effort, outside the transaction)
  void (async () => {
    try {
      const je = await prisma.journalEntry.findFirst({
        where: { sourceId: result.materialIssue.id, sourceType: "MATERIAL_ISSUE" },
        select: { id: true, companyId: true },
      });
      if (je) await autoSyncEntryToTally(je.companyId, je.id);
    } catch { /* best-effort */ }
  })();

  // Stock went out — inventory holders should see the issue number + project.
  // The gate-pass flow pings approvers separately; this covers the direct path.
  void emitNotificationEvent({
    eventType: NotificationEventType.STOCK_ISSUE_CREATED,
    companyId: projectCompanyId,
    excludeIds: [input.issuedById],
    entityType: "MaterialIssue",
    entityId: result.materialIssue.id,
    variables: {
      issueNumber: result.materialIssue.issueNumber ?? "",
      projectName,
    },
    timestamp: new Date(),
  });

  // BOQ over-issue ping — fires only when THIS issue pushes cumulative
  // issues past the material's BOQ estimate (just-crossed, not repeated
  // noise). Soft warn; legitimate over-issues via change orders still pass.
  void (async () => {
    try {
      for (const line of input.lines) {
        const boq = await prisma.boqItem.aggregate({
          _sum: { estimatedQty: true },
          where: { projectId: input.projectId, materialId: line.materialId, type: "LINE_ITEM" },
        });
        const boqQty = new Decimal(boq._sum.estimatedQty ?? 0);
        if (boqQty.lte(0)) continue;
        const issued = await prisma.materialIssueLine.aggregate({
          _sum: { qty: true },
          where: {
            materialId: line.materialId,
            materialIssue: { projectId: input.projectId, status: { not: "CANCELLED" } },
          },
        });
        const issuedQty = new Decimal(issued._sum.qty ?? 0);
        if (issuedQty.gt(boqQty) && issuedQty.minus(line.qty).lte(boqQty)) {
          const material = await prisma.material.findUnique({
            where: { id: line.materialId },
            select: { name: true, unit: true },
          });
          await emitNotificationEvent({
            eventType: NotificationEventType.MATERIAL_OVER_ISSUE,
            companyId: projectCompanyId,
            excludeIds: [],
            entityType: "MaterialIssue",
            entityId: result.materialIssue.id,
            variables: {
              materialName: material?.name ?? "Material",
              projectName,
              issuedQty: `${issuedQty.toFixed(0)} ${material?.unit ?? ""}`,
              boqQty: `${boqQty.toFixed(0)} ${material?.unit ?? ""}`,
            },
            timestamp: new Date(),
          });
        }
      }
    } catch { /* best-effort — flagging never blocks an issue */ }
  })();

  return result;
}

/**
 * Create a material issue REQUEST (PENDING state) with an auto-created gate pass.
 * No stock movements are executed. The issue is executed later by
 * `executeMaterialIssue()` after the gate pass is approved.
 *
 * This is the gate-pass-gated flow: items cannot leave until approved.
 */
export async function createMaterialIssueRequest(input: IssueMaterialsInput) {
  // Validate project
  const project = await prisma.project.findFirst({
    where: { id: input.projectId, companyId: input.companyId, deletedAt: null },
  });
  if (!project) throw new ServiceError("Project not found or deleted", 404);
  if (project.status === "ON_HOLD") {
    throw new ServiceError("Cannot issue materials to an ON_HOLD project");
  }

  // Validate location — same company seal as the direct-issue path
  const location = await prisma.stockLocation.findFirst({
    where: { id: input.fromLocationId, companyId: input.companyId, deletedAt: null },
  });
  if (!location) throw new ServiceError("Source location not found or deleted", 404);

  // Validate lines
  if (input.lines.length === 0) throw new ServiceError("Issue must have at least one line");
  const materialIds = input.lines.map((l) => l.materialId);
  const materials = await prisma.material.findMany({
    where: { id: { in: materialIds }, companyId: project.companyId, deletedAt: null },
  });
  if (materials.length !== materialIds.length) {
    throw new ServiceError("One or more materials not found or deleted", 404);
  }
  for (const line of input.lines) {
    if (!new Decimal(line.qty).gt(0)) throw new ServiceError("Issue qty must be > 0");
  }

  // Early availability check — the authoritative stock check still runs at
  // execution (gate-pass approval), but failing here prevents absurd PENDING
  // requests (e.g. 9999 bags against 120 on hand) from reaching the gate.
  // Aggregate duplicate lines per material so combined qty is checked.
  const requested = new Map<string, Decimal>();
  for (const line of input.lines) {
    requested.set(line.materialId, (requested.get(line.materialId) ?? new Decimal(0)).plus(line.qty));
  }
  const stockRows = await prisma.stockLocationItem.findMany({
    where: { locationId: input.fromLocationId, materialId: { in: [...requested.keys()] } },
    select: { materialId: true, qty: true },
  });
  const onHand = new Map(stockRows.map((s) => [s.materialId, new Decimal(s.qty)]));
  const materialName = new Map(materials.map((m) => [m.id, m.name]));
  for (const [materialId, qty] of requested) {
    const available = onHand.get(materialId) ?? new Decimal(0);
    if (available.lt(qty)) {
      throw new ServiceError(
        `Insufficient stock: ${materialName.get(materialId) ?? materialId} — requested ${qty}, only ${available} available at ${location.name}`,
      );
    }
  }

  return withSerializableTransaction(async (tx) => {
    // Requisition link — same APPROVED + ownership rule as the direct-issue
    // path, and the allocation is consumed at request time so the ceiling
    // holds even before the gate pass executes it. Cancelling the request
    // releases the allocation.
    if (input.requisitionId) {
      const req = await tx.materialRequisition.findUnique({
        where: { id: input.requisitionId },
        select: { id: true, status: true, projectId: true, project: { select: { companyId: true } } },
      });
      if (!req) throw new ServiceError("Requisition not found", 404);
      if (req.status !== "APPROVED") {
        throw new ServiceError(`Cannot issue against a requisition with status ${req.status} — requisition must be APPROVED first`, 400);
      }
      if (req.projectId !== input.projectId || req.project?.companyId !== project.companyId) {
        throw new ServiceError("Requisition does not belong to this project", 400);
      }
      await consumeRequisitionAllocation(tx, req.id, input.lines);
    }

    // Create MaterialIssue in PENDING state (no stock movements yet)
    const materialIssue = await tx.materialIssue.create({
      data: {
        issueNumber: await generateIssueNumber(tx, project.companyId),
        projectId: input.projectId,
        fromLocationId: input.fromLocationId,
        issuedById: input.issuedById,
        notes: input.notes,
        status: "PENDING",
        builtUnitId: input.builtUnitId ?? null,
        requisitionId: input.requisitionId ?? null,
        receiverName: input.receiverName,
        receiverMobile: input.receiverMobile,
        vehicleNumber: input.vehicleNumber,
        vehicleType: input.vehicleType,
        vehiclePhotoUrl: input.vehiclePhotoUrl,
        driverName: input.driverName,
        driverPhone: input.driverPhone,
        ewayBillNo: input.ewayBillNo ?? null,
        lines: {
          create: input.lines.map((l) => ({
            materialId: l.materialId,
            qty: new Decimal(l.qty),
            unitCost: new Decimal(0), // will be set at execution time (MAC)
            lotNumber: l.lotNumber ?? null,
          })),
        },
      },
      include: { lines: true },
    });

    // Auto-create gate pass (PENDING) linked to this issue
    await autoCreateGatePassFromRef(tx, {
      companyId: project.companyId,
      locationId: input.fromLocationId,
      projectId: input.projectId,
      category: "MATERIAL_ISSUE",
      refType: "MaterialIssue",
      refId: materialIssue.id,
      lines: input.lines.map((l) => ({ materialId: l.materialId, qty: l.qty })),
      vehicleNumber: input.vehicleNumber,
      vehicleType: input.vehicleType,
      driverName: input.driverName,
      driverPhone: input.driverPhone,
      destination: project.name,
      createdById: input.issuedById,
    });

    if (input.issuedById) {
      await logAction(tx, {
        userId: input.issuedById,
        companyId: project.companyId,
        action: "MATERIAL_ISSUE_CREATE",
        entityType: "MaterialIssue",
        entityId: materialIssue.id,
        after: { projectId: input.projectId, status: "PENDING" },
      });
    }

    return { materialIssue, totalCost: new Decimal(0) };
  });
}

/**
 * Execute a PENDING material issue — runs stock movements and completes the issue.
 * Requires an approved gate pass. Called after the gate pass is approved.
 */
export async function executeMaterialIssue(issueId: string, userId?: string) {
  // Gate Pass check — items cannot leave the gate until the gate pass is approved
  await assertGatePassApproved("MaterialIssue", issueId);

  return withStockTransaction(async (tx) => {
    const issue = await tx.materialIssue.findUnique({
      where: { id: issueId },
      include: { lines: true, project: true },
    });
    if (!issue) throw new ServiceError("Material issue not found", 404);
    if (issue.status !== "PENDING") {
      throw new ServiceError(`Cannot execute issue in status ${issue.status}`);
    }
    if (!issue.project) throw new ServiceError("Issue is not linked to a project");

    // Process each line: record movement + capture cost
    const lineResults: { materialId: string; qty: Decimal; unitCost: Decimal; lineCost: Decimal }[] = [];
    let totalCost = new Decimal(0);

    for (const line of issue.lines) {
      const result = await recordMovement(tx, {
        materialId: line.materialId,
        movementType: "ISSUE_TO_PROJECT",
        fromLocationId: issue.fromLocationId,
        qty: new Decimal(line.qty),
        refType: "MATERIAL_ISSUE",
        refId: issueId,
        userId: userId ?? issue.issuedById ?? undefined,
        companyId: issue.project.companyId,
        lotNumber: line.lotNumber ?? undefined,
      });

      const lineCost = new Decimal(line.qty).times(result.newMAC);
      totalCost = totalCost.plus(lineCost);
      lineResults.push({
        materialId: line.materialId,
        qty: new Decimal(line.qty),
        unitCost: result.newMAC,
        lineCost,
      });
    }

    // Update the issue with costs and set status to COMPLETED
    const updated = await tx.materialIssue.update({
      where: { id: issueId },
      data: {
        status: "COMPLETED",
        totalCost,
        totalAmount: totalCost.plus(issue.roundOff ?? 0),
        lines: {
          update: lineResults.map((l, i) => ({
            where: { id: issue.lines[i]!.id },
            data: { unitCost: l.unitCost },
          })),
        },
      },
    });

    // Trigger cost reallocation
    await reallocateProjectCosts(tx, issue.projectId!);

    // Post to the General Ledger
    await postMaterialIssue(tx, {
      companyId: issue.project.companyId,
      materialIssueId: issueId,
      projectId: issue.projectId!,
      postedById: userId ?? issue.issuedById ?? undefined,
      totalCost,
    });

    if (userId ?? issue.issuedById) {
      await logAction(tx, {
        userId: userId ?? issue.issuedById!,
        companyId: issue.project.companyId,
        action: "MATERIAL_ISSUE_EXECUTE",
        entityType: "MaterialIssue",
        entityId: issueId,
        before: { status: "PENDING" },
        after: { status: "COMPLETED", totalCost },
      });
    }

    return { materialIssue: updated, totalCost };
  });
}

//  operational consumption path. Mirrors issueMaterialsToProject

interface IssueToDepartmentInput {
  departmentId: string;
  fromLocationId: string;
  // Caller's company — the target department must belong to it (same
  // cross-tenant seal as the project path).
  companyId: string;
  issuedById?: string;
  notes?: string;
  receiverName?: string;
  receiverMobile?: string;
  vehicleNumber?: string;
  vehicleType?: string;
  vehiclePhotoUrl?: string;
  driverName?: string;
  driverPhone?: string;
  /** Supplier-side e-way bill for a dispatch over ₹50K. */
  ewayBillNo?: string;
  requisitionId?: string;
  lines: {
    materialId: string;
    qty: Decimal | number | string;
    lotNumber?: string | null;
  }[];
}

export async function issueMaterialsToDepartment(input: IssueToDepartmentInput) {
  let departmentCompanyId = "";
  let departmentName = "";
  const result = await withStockTransaction(async (tx) => {
    // Validate department
    const department = await tx.department.findFirst({
      where: { id: input.departmentId, companyId: input.companyId, deletedAt: null },
    });
    if (!department) throw new Error("Department not found or deleted");
    departmentCompanyId = department.companyId ?? "";
    departmentName = department.name ?? "";
    if (!department.active) throw new Error("Cannot issue materials to an inactive department");

    // Validate location — same company seal as the project path
    const location = await tx.stockLocation.findFirst({
      where: { id: input.fromLocationId, companyId: input.companyId, deletedAt: null },
    });
    if (!location) throw new Error("Source location not found or deleted");

    // Validate lines
    if (input.lines.length === 0) throw new Error("Issue must have at least one line");
    const materialIds = input.lines.map((l) => l.materialId);
    const materials = await tx.material.findMany({
      where: { id: { in: materialIds }, companyId: department.companyId, deletedAt: null },
    });
    if (materials.length !== materialIds.length) {
      throw new Error("One or more materials not found or deleted");
    }
    for (const line of input.lines) {
      if (!new Decimal(line.qty).gt(0)) throw new Error("Issue qty must be > 0");
    }

    // Process each line: record movement + capture cost. Movement ids are
    // collected so they can be linked to the issue row once it exists —
    // without refId the ledger loses which issue produced each movement.
    const lineResults: { materialId: string; qty: Decimal; unitCost: Decimal; lineCost: Decimal }[] = [];
    const movementIds: string[] = [];
    let totalCost = new Decimal(0);

    for (const line of input.lines) {
      const result = await recordMovement(tx, {
        materialId: line.materialId,
        movementType: "ISSUE_TO_DEPARTMENT",
        fromLocationId: input.fromLocationId,
        qty: new Decimal(line.qty),
        refType: "MATERIAL_ISSUE",
        userId: input.issuedById,
        lotNumber: line.lotNumber ?? undefined,
        companyId: department.companyId,
      });
      movementIds.push(result.movement.id);

      const lineCost = new Decimal(line.qty).times(result.newMAC);
      totalCost = totalCost.plus(lineCost);
      lineResults.push({
        materialId: line.materialId,
        qty: new Decimal(line.qty),
        unitCost: result.newMAC,
        lineCost,
      });
    }

    // Validate requisition if provided — must be APPROVED
    if (input.requisitionId) {
      const req = await tx.materialRequisition.findUnique({
        where: { id: input.requisitionId },
        select: { id: true, status: true, departmentId: true, department: { select: { companyId: true } } },
      });
      if (!req) throw new Error("Requisition not found");
      if (req.status !== "APPROVED") {
        throw new Error(`Cannot issue against a requisition with status ${req.status} — requisition must be APPROVED first`);
      }
      // Same ownership rule as the project path — the req must target THIS
      // department in THIS company.
      if (req.departmentId !== input.departmentId || req.department?.companyId !== department.companyId) {
        throw new Error("Requisition does not belong to this department");
      }
      await consumeRequisitionAllocation(tx, req.id, input.lines);
    }

    await assertNoRecentDuplicateIssue(tx, { departmentId: input.departmentId, fromLocationId: input.fromLocationId, issuedById: input.issuedById ?? null, totalCost });

    // Create MaterialIssue + lines (audit record) — department target
    const materialIssue = await tx.materialIssue.create({
      data: {
        issueNumber: await generateIssueNumber(tx, department.companyId),
        departmentId: input.departmentId,
        fromLocationId: input.fromLocationId,
        issuedById: input.issuedById,
        notes: input.notes,
        totalCost,
        totalAmount: totalCost,
        requisitionId: input.requisitionId ?? null,
        receiverName: input.receiverName,
        receiverMobile: input.receiverMobile,
        vehicleNumber: input.vehicleNumber,
        vehicleType: input.vehicleType,
        vehiclePhotoUrl: input.vehiclePhotoUrl,
        driverName: input.driverName,
        driverPhone: input.driverPhone,
        ewayBillNo: input.ewayBillNo ?? null,
        lines: {
          create: lineResults.map((l, i) => ({
            materialId: l.materialId,
            qty: l.qty,
            unitCost: l.unitCost,
            lotNumber: input.lines[i]?.lotNumber ?? null,
          })),
        },
      },
      include: { lines: true },
    });

    if (movementIds.length > 0) {
      await tx.stockMovement.updateMany({
        where: { id: { in: movementIds } },
        data: { refId: materialIssue.id },
      });
    }

    // Post to the General Ledger: expense the consumption (no WIP for departments).
    await postMaterialIssueToDepartment(tx, {
      companyId: department.companyId,
      materialIssueId: materialIssue.id,
      departmentId: input.departmentId,
      postedById: input.issuedById,
      totalCost,
    });

    if (input.issuedById) {
      await logAction(tx, {
        userId: input.issuedById,
        companyId: department.companyId,
        action: "MATERIAL_ISSUE_DEPARTMENT_CREATE",
        entityType: "MaterialIssue",
        entityId: materialIssue.id,
        after: { departmentId: input.departmentId, totalCost },
      });
    }

    return { materialIssue, totalCost };
  });

  // Auto-sync to Tally (best-effort, outside the transaction)
  void (async () => {
    try {
      const je = await prisma.journalEntry.findFirst({
        where: { sourceId: result.materialIssue.id, sourceType: "MATERIAL_ISSUE" },
        select: { id: true, companyId: true },
      });
      if (je) await autoSyncEntryToTally(je.companyId, je.id);
    } catch { /* best-effort */ }
  })();

  void emitNotificationEvent({
    eventType: NotificationEventType.STOCK_ISSUE_CREATED,
    companyId: departmentCompanyId,
    excludeIds: [input.issuedById],
    entityType: "MaterialIssue",
    entityId: result.materialIssue.id,
    variables: {
      issueNumber: result.materialIssue.issueNumber ?? "",
      projectName: departmentName,
    },
    timestamp: new Date(),
  });

  return result;
}

/** Cancel a material issue — reverse stock, GL, and project cost allocation. */
export async function cancelMaterialIssue(id: string, userId?: string, reason?: string) {
  return withStockTransaction(async (tx) => {
    const issue = await tx.materialIssue.findFirst({
      where: { id },
      include: { lines: true, project: { select: { companyId: true } }, department: { select: { companyId: true } } },
    });
    if (!issue) throw new ServiceError("Material issue not found", 404);
    if (issue.status === "CANCELLED") throw new ServiceError("Issue is already cancelled");

    // A COMPLETED-issue cancel restores stock + unwinds GL — an audit reason
    // is mandatory (same contract as transfer reversal). A PENDING issue never
    // moved stock, so its cancel stays frictionless.
    const trimmedReason = reason?.trim();
    if (issue.status === "COMPLETED" && !trimmedReason) {
      throw new ServiceError("A reason is required to cancel a completed material issue", 400);
    }

    const companyId = issue.project?.companyId ?? issue.department?.companyId;
    if (!companyId) throw new ServiceError("Cannot determine company for this issue");

    // Gate-pass reality guard — cancellation rewrites stock + GL as if the
    // goods never left, so it is only truthful while nothing has physically
    // moved. An EXITED pass means the material is gone from the gate: a cancel
    // would mint phantom inventory (the books-health tie-out exists precisely
    // to catch the aftermath). An APPROVED pass may be mid-exit in the guard's
    // hands — cancel the pass first, then the issue.
    const blockingPasses = await tx.gatePass.findMany({
      where: { refType: "MaterialIssue", refId: issue.id, status: { in: ["APPROVED", "EXITED"] } },
      select: { id: true, status: true, gatePassNumber: true },
    });
    const exitedPass = blockingPasses.find((p) => p.status === "EXITED");
    if (exitedPass) {
      throw new ServiceError(
        `Cannot cancel: gate pass ${exitedPass.gatePassNumber} has already physically left the gate. The material must come back through an inward receipt before this issue can be reversed.`,
        409,
      );
    }
    if (blockingPasses.length > 0) {
      throw new ServiceError(
        `Cannot cancel: gate pass ${blockingPasses[0]!.gatePassNumber} is approved and may be mid-exit. Cancel the gate pass first, then cancel this issue.`,
        409,
      );
    }

    // Stock + GL reversal only apply to a COMPLETED issue — a PENDING one
    // never drew stock (execution happens at gate-pass approval), so an
    // unconditional ADJUSTMENT_IN would mint phantom inventory.
    if (issue.status === "COMPLETED") {
      // Reverse stock: put materials back (ADJUSTMENT_IN at original unit cost)
      for (const line of issue.lines) {
        await recordMovement(tx, {
          materialId: line.materialId,
          movementType: "ADJUSTMENT_IN",
          toLocationId: issue.fromLocationId,
          qty: line.qty,
          unitCost: line.unitCost, // restore at original MAC
          reason: `Reversal of material issue ${issue.issueNumber ?? id.slice(-6)}${trimmedReason ? ` — ${trimmedReason}` : ""}`,
          refType: "MATERIAL_ISSUE",
          refId: issue.id,
          userId,
          companyId,
        });
      }

      // Refresh MAC for restored materials
      const restoredMaterials = issue.lines.map((l) => l.materialId);
      if (restoredMaterials.length > 0) {
        await refreshMaterialCurrentCost(tx, restoredMaterials);
      }

      // Reverse GL entries
      const journalEntries = await tx.journalEntry.findMany({
        where: { sourceId: issue.id, sourceType: "MATERIAL_ISSUE" },
      });
      for (const je of journalEntries) {
        await reverseJournalEntry(tx, je.id, { postedById: userId, memo: `Reversal of ${je.memo}` });
      }
    }

    // Release requisition allocation the cancelled issue was holding —
    // without this, a cancelled issue permanently eats the approval ceiling.
    if (issue.requisitionId) {
      const wanted = new Map<string, Decimal>();
      for (const l of issue.lines) {
        wanted.set(l.materialId, (wanted.get(l.materialId) ?? new Decimal(0)).plus(l.qty));
      }
      const reqLines = await tx.materialRequisitionLine.findMany({
        where: { requisitionId: issue.requisitionId, materialId: { in: [...wanted.keys()] }, qtyIssued: { gt: 0 } },
        orderBy: { id: "asc" },
      });
      for (const [materialId, qty] of wanted) {
        // Give back newest-consumed first (mirror of consume order).
        const rl = reqLines.filter((r) => r.materialId === materialId).reverse();
        let left = qty;
        for (const r of rl) {
          if (left.lte(0)) break;
          const give = Decimal.min(left, new Decimal(r.qtyIssued));
          await tx.materialRequisitionLine.update({
            where: { id: r.id },
            data: { qtyIssued: new Decimal(r.qtyIssued).minus(give).toString() },
          });
          left = left.minus(give);
        }
      }
    }

    // Cancel any still-pending linked gate pass — a cancelled issue must not
    // leave a PENDING pass in the guard queue (same cascade as supplier returns).
    await tx.gatePass.updateMany({
      where: { refType: "MaterialIssue", refId: issue.id, status: { in: ["PENDING", "DRAFT"] } },
      data: { status: "CANCELLED" },
    });

    // Mark as cancelled
    const updated = await tx.materialIssue.update({
      where: { id: issue.id },
      data: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        cancelledById: userId ?? null,
      },
    });

    // Re-run project cost reallocation (materials returned → project cost
    // decreases) — only needed when the issue had actually executed.
    if (issue.projectId && issue.status === "COMPLETED") {
      await reallocateProjectCosts(tx, issue.projectId);
    }

    if (userId) {
      await logAction(tx, {
        userId,
        companyId,
        action: "MATERIAL_ISSUE_CANCEL",
        entityType: "MaterialIssue",
        entityId: issue.id,
        before: { status: "COMPLETED" },
        after: { status: "CANCELLED", ...(trimmedReason ? { reason: trimmedReason } : {}) },
      });
    }

    return updated;
  });
}

// ── Amount in words (Indian numbering system) ─────────────────────────
// Used by print pages to show "Rupees One Lakh Twenty Three Thousand Four
// Hundred Fifty Only" below the numeric amount.

const ONES = [
  "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
  "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
  "Seventeen", "Eighteen", "Nineteen",
];

const TENS = [
  "", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy",
  "Eighty", "Ninety",
];

function twoDigits(n: number): string {
  if (n < 20) return ONES[n] ?? "";
  return (TENS[Math.floor(n / 10)] ?? "") + (n % 10 ? " " + (ONES[n % 10] ?? "") : "");
}

function threeDigits(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  let s = "";
  if (h) s += ONES[h] + " Hundred";
  if (r) s += (h ? " " : "") + twoDigits(r);
  return s;
}

export function amountInWords(amount: number | string): string {
  const num = typeof amount === "string" ? parseFloat(amount) : amount;
  if (isNaN(num) || num === 0) return "Zero";

  const isNegative = num < 0;
  let n = Math.abs(Math.floor(num));
  const paise = Math.round((Math.abs(num) - n) * 100);

  let words = "";

  // Crores (10^7)
  if (n >= 10000000) {
    words += threeDigits(Math.floor(n / 10000000)) + " Crore ";
    n %= 10000000;
  }
  // Lakhs (10^5)
  if (n >= 100000) {
    words += threeDigits(Math.floor(n / 100000)) + " Lakh ";
    n %= 100000;
  }
  // Thousands (10^3)
  if (n >= 1000) {
    words += threeDigits(Math.floor(n / 1000)) + " Thousand ";
    n %= 1000;
  }
  // Hundreds + tens + ones
  if (n > 0) {
    words += threeDigits(n);
  }

  words = words.trim();

  if (paise > 0) {
    words += " and " + twoDigits(paise) + " Paise";
  }

  return (isNegative ? "Minus " : "") + "Rupees " + words + " Only";
}
