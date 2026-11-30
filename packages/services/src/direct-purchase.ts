import { prisma } from "@nirman/db";
import Decimal from "decimal.js";
import { recordMovement, withStockTransaction, refreshMaterialCurrentCost } from "./stock-ledger";
import { logAction } from "./audit";
import { postDirectPurchase, reverseJournalEntry } from "./gl-posting";
import { ServiceError } from "./errors";
import { withSerializableTransaction } from "./transaction";
import { nextSequenceNumber, companyScopedPrefix } from "./sequence";

/**
 * Direct Purchase Service — simplified purchase log for local/ad-hoc buys
 * that don't warrant a formal Purchase Order.
 *
 * Matches the client's paper "Purchase Register" (P-XXXXX): supplier name,
 * bill date, bill amount, optional line items. If lines specify materials +
 * qty + rate, stock is received into the location (with MAC update).
 *
 * This is NOT a replacement for the PO + GoodsReceipt flow — it's the
 * express lane for small/local purchases where raising a formal PO would
 * be more overhead than the purchase itself.
 */

/**
 * Compute a direct purchase line's financial values.
 * Pure function — no DB access.
 *
 *   lineSubtotal = qty × unitCost
 *   gstAmount    = lineSubtotal × gstRate / 100
 *   lineTotal    = lineSubtotal + gstAmount
 */
export function computeDirectPurchaseLine(
  qty: Decimal,
  unitCost: Decimal,
  gstRate: Decimal,
): {
  lineSubtotal: Decimal;
  gstAmount: Decimal;
  lineTotal: Decimal;
} {
  const lineSubtotal = qty.times(unitCost).toDecimalPlaces(2);
  const gstAmount = lineSubtotal.times(gstRate).div(100).toDecimalPlaces(2);
  const lineTotal = lineSubtotal.plus(gstAmount).toDecimalPlaces(2);
  return { lineSubtotal, gstAmount, lineTotal };
}

/**
 * Compute direct purchase header totals from line results.
 * Pure function — no DB access.
 *
 *   billAmount = subtotal + gstTotal + roundOff
 */
export function computeDirectPurchaseTotals(
  lines: { lineSubtotal: Decimal; gstAmount: Decimal }[],
  roundOff: Decimal,
): {
  subtotal: Decimal;
  gstTotal: Decimal;
  billAmount: Decimal;
} {
  let subtotal = new Decimal(0);
  let gstTotal = new Decimal(0);
  for (const l of lines) {
    subtotal = subtotal.plus(l.lineSubtotal);
    gstTotal = gstTotal.plus(l.gstAmount);
  }
  const billAmount = subtotal.plus(gstTotal).plus(roundOff);
  return { subtotal, gstTotal, billAmount };
}

/** Generate a unique bill number: P-NNNNNN (sequential, zero-padded).
 *  Uses the atomic NumberSequence upsert — the previous max+1 read was
 *  race-prone: two concurrent purchases could compute the same number and
 *  one would fail with P2002. Gaps are possible (a rolled-back create burns
 *  its number) but uniqueness is always preserved. */
async function generateBillNumber(companyId: string): Promise<string> {
  const prefix = await companyScopedPrefix(prisma, companyId, "P-");
  return nextSequenceNumber(prisma, prefix, 6);
}

interface CreateDirectPurchaseInput {
  supplierId?: string;
  supplierName: string;
  companyId: string;
  locationId: string;
  billDate?: Date;
  notes?: string;
  createdById?: string;
  // Optional link to the requisition that triggered this direct purchase.
  // Preserves the indent → purchase audit trail even when bypassing the PO flow.
  requisitionId?: string;
  // Vehicle — how the goods were brought from the local market
  vehicleNumber?: string;
  vehicleType?: string;
  vehiclePhotoUrl?: string;
  driverName?: string;
  driverPhone?: string;
  /** Supplier-side e-way bill on the inbound delivery. */
  ewayBillNo?: string;
  /** Paise-level rounding adjustment on the supplier bill (e.g. ±0.37). */
  roundOff?: Decimal | number | string;
  lines?: {
    materialId: string;
    qty: Decimal | number | string;
    unitCost: Decimal | number | string;
    gstRate?: Decimal | number | string;
    // ── Lot tracking (optional, per line) ──
    lotNumber?: string;           // explicit lot to receive into (auto-generated if omitted)
    batchCode?: string;           // batch code from the supplier bill
    expiryDate?: Date;            // expiry date from the supplier bill
    manufacturingDate?: Date;     // manufacturing date from the supplier bill
  }[];
}

export async function createDirectPurchase(input: CreateDirectPurchaseInput) {
  // Validate company
  const company = await prisma.company.findFirst({ where: { id: input.companyId, deletedAt: null } });
  if (!company) throw new ServiceError("Company not found", 404);

  // A supplier bill can't be future-dated — the paper slip exists today or
  // earlier (1-day slack for timezone edge cases on a backdated entry).
  if (input.billDate && input.billDate.getTime() > Date.now() + 86_400_000) {
    throw new ServiceError("Bill date cannot be in the future", 400);
  }

  // Validate location
  const location = await prisma.stockLocation.findFirst({
    where: { id: input.locationId, deletedAt: null, companyId: input.companyId },
  });
  if (!location) throw new ServiceError("Receive location not found or doesn't belong to this company", 404);

  // Validate supplier if provided — must belong to this company
  if (input.supplierId) {
    const supplier = await prisma.supplier.findFirst({ where: { id: input.supplierId, companyId: input.companyId, deletedAt: null } });
    if (!supplier) throw new ServiceError("Supplier not found in this company", 404);
  }

  // Validate requisition if provided — a foreign requisition must not link
  // into this purchase (indents anchor via project or department).
  if (input.requisitionId) {
    const req = await prisma.materialRequisition.findFirst({
      where: {
        id: input.requisitionId,
        OR: [
          { project: { companyId: input.companyId } },
          { department: { companyId: input.companyId } },
        ],
      },
      select: { id: true },
    });
    if (!req) throw new ServiceError("Requisition not found in this company", 404);
  }

  // Validate lines
  if (input.lines && input.lines.length > 0) {
    const materialIds = input.lines.map((l) => l.materialId);
    const materials = await prisma.material.findMany({
      where: { id: { in: materialIds }, companyId: input.companyId, deletedAt: null },
    });
    if (materials.length !== materialIds.length) {
      throw new ServiceError("One or more materials not found or deleted", 404);
    }
    for (const line of input.lines) {
      if (!new Decimal(line.qty).gt(0)) throw new ServiceError("Line qty must be > 0");
      if (!new Decimal(line.unitCost).gte(0)) throw new ServiceError("Line unit cost must be >= 0");
    }
  }

  const billNumber = await generateBillNumber(input.companyId);

  // If there are lines that receive stock, use the stock transaction wrapper
  const hasStockLines = input.lines && input.lines.length > 0;

  if (hasStockLines) {
    return withStockTransaction(async (tx) => {
      // ONE-FULFILMENT INVARIANT: a linked indent is consumed by this purchase —
      // claim it atomically so a PO (or a second bill) can't also fulfil the
      // same demand. Releasing happens in cancelDirectPurchase.
      if (input.requisitionId) {
        const claim = await tx.materialRequisition.updateMany({
          where: { id: input.requisitionId, status: "APPROVED", convertedPoId: null },
          data: { status: "CONVERTED" },
        });
        if (claim.count === 0) {
          throw new ServiceError(
            "This indent is already fulfilled or not approved — refresh to see what covered it.",
            409,
          );
        }
      }
      let subtotal = new Decimal(0);
      let gstTotal = new Decimal(0);
      const lineData: { materialId: string; qty: Decimal; unitCost: Decimal; gstRate: Decimal; lineTotal: Decimal }[] = [];
      const movementIds: string[] = [];

      for (const line of input.lines!) {
        const qty = new Decimal(line.qty);
        const unitCost = new Decimal(line.unitCost);
        const gstRate = line.gstRate ? new Decimal(line.gstRate) : new Decimal(0);
        const lineSubtotal = qty.times(unitCost).toDecimalPlaces(2);
        const gstAmount = lineSubtotal.times(gstRate).div(100).toDecimalPlaces(2);
        const lineTotal = lineSubtotal.plus(gstAmount).toDecimalPlaces(2);

        subtotal = subtotal.plus(lineSubtotal);
        gstTotal = gstTotal.plus(gstAmount);

        // Receive stock: record a PURCHASE_RECEIPT movement (adds qty, updates MAC)
        // Pass companyId explicitly (avoids an extra StockLocation lookup in
        // recordMovement) and forward lot metadata so lot-tracked materials
        // either receive into the specified lot or auto-create one with full
        // batch/expiry/manufacturing/supplier details. Movement ids are
        // collected so they can be linked to the purchase row once it exists —
        // without refId the ledger loses which bill produced each receipt.
        const movement = await recordMovement(tx, {
          materialId: line.materialId,
          movementType: "PURCHASE_RECEIPT",
          toLocationId: input.locationId,
          qty,
          unitCost,
          refType: "DIRECT_PURCHASE",
          userId: input.createdById,
          companyId: input.companyId,
          lotNumber: line.lotNumber,
          lotBatchCode: line.batchCode,
          lotExpiryDate: line.expiryDate,
          lotManufacturingDate: line.manufacturingDate,
          lotSupplierId: input.supplierId,
        });
        movementIds.push(movement.movement.id);
        lineData.push({ materialId: line.materialId, qty, unitCost, gstRate, lineTotal });
      }

      const roundOff = new Decimal(input.roundOff ?? 0).toDecimalPlaces(2); // paise-level adjustment on the actual bill
      const billAmount = subtotal.plus(gstTotal).plus(roundOff);
      const recentDupe = await tx.directPurchase.findFirst({
        where: { companyId: input.companyId, locationId: input.locationId, createdById: input.createdById ?? null, billAmount, cancelledAt: null, createdAt: { gte: new Date(Date.now() - 15_000) } },
        select: { billNumber: true },
      });
      if (recentDupe) throw new ServiceError(`An identical direct purchase (${recentDupe.billNumber}) was recorded moments ago — if this is a separate bill, wait a few seconds and retry.`);

      const purchase = await tx.directPurchase.create({
        data: {
          billNumber,
          supplierId: input.supplierId,
          supplierName: input.supplierName,
          companyId: input.companyId,
          locationId: input.locationId,
          billDate: input.billDate ?? new Date(),
          notes: input.notes,
          createdById: input.createdById,
          requisitionId: input.requisitionId,
          vehicleNumber: input.vehicleNumber,
          vehicleType: input.vehicleType,
          vehiclePhotoUrl: input.vehiclePhotoUrl,
          driverName: input.driverName,
          driverPhone: input.driverPhone,
          ewayBillNo: input.ewayBillNo ?? null,
          subtotal,
          gstTotal,
          roundOff,
          billAmount,
          lines: {
            create: lineData.map((l) => ({
              materialId: l.materialId,
              qty: l.qty,
              unitCost: l.unitCost,
              gstRate: l.gstRate,
              lineTotal: l.lineTotal,
            })),
          },
        },
        include: { lines: true },
      });

      if (movementIds.length > 0) {
        await tx.stockMovement.updateMany({
          where: { id: { in: movementIds } },
          data: { refId: purchase.id },
        });
      }

      // Post to the General Ledger: capitalise inventory + recognise input
      // GST. Credit AP only when a supplier record exists — a supplier-less
      // purchase is a cash spot buy (no payment path exists for it).
      await postDirectPurchase(tx, {
        companyId: input.companyId,
        directPurchaseId: purchase.id,
        supplierId: input.supplierId ?? null,
        postedById: input.createdById,
        roundOff,
        lines: lineData.map((l) => ({ qty: l.qty, unitCost: l.unitCost, gstRate: l.gstRate })),
      });
      // Keep Supplier.balanceOwed in sync with the AP credit — the GRN path
      // does the same (procurement.ts). Without it, a supplier bought from
      // directly shows payable on the books but a zero running balance, and
      // the unlinked overpay guard refuses to pay them at all.
      if (input.supplierId) {
        const supplier = await tx.supplier.findFirst({ where: { id: input.supplierId } });
        if (supplier) {
          await tx.supplier.update({
            where: { id: supplier.id },
            data: { balanceOwed: new Decimal(supplier.balanceOwed).plus(billAmount) },
          });
        }
      }

      // Log the inbound vehicle trip — auto-builds the Vehicle master from usage.
      if (input.vehicleNumber) {
        const { recordVehicleTrip } = await import("./vehicle");
        await recordVehicleTrip({
          companyId: input.companyId,
          vehicleNumber: input.vehicleNumber,
          vehicleType: input.vehicleType ?? "OTHER",
          photoUrl: input.vehiclePhotoUrl,
          driverName: input.driverName,
          driverPhone: input.driverPhone,
          movementType: "DIRECT_PURCHASE",
          refType: "DirectPurchase",
          refId: purchase.id,
          toLocationId: input.locationId,
          tx,
        });
      }

      if (input.createdById) {
        await logAction(tx, {
          userId: input.createdById,
          action: "DIRECT_PURCHASE_CREATE",
          entityType: "DirectPurchase",
          entityId: purchase.id,
          after: { billNumber, supplierName: input.supplierName, billAmount },
        });
      }

      return { purchase, billNumber, billAmount };
    });
  }

  // No stock lines — just a log entry (e.g. a service purchase with no material)
  const billAmount = new Decimal(0);
  const purchase = await withSerializableTransaction(async (tx) => {
    if (input.requisitionId) {
      const claim = await tx.materialRequisition.updateMany({
        where: { id: input.requisitionId, status: "APPROVED", convertedPoId: null },
        data: { status: "CONVERTED" },
      });
      if (claim.count === 0) {
        throw new ServiceError(
          "This indent is already fulfilled or not approved — refresh to see what covered it.",
          409,
        );
      }
    }
    const dp = await tx.directPurchase.create({
      data: {
        billNumber,
        supplierId: input.supplierId,
        supplierName: input.supplierName,
        companyId: input.companyId,
        locationId: input.locationId,
        billDate: input.billDate ?? new Date(),
        notes: input.notes,
        createdById: input.createdById,
        requisitionId: input.requisitionId,
        vehicleNumber: input.vehicleNumber,
        vehicleType: input.vehicleType,
        vehiclePhotoUrl: input.vehiclePhotoUrl,
        driverName: input.driverName,
        driverPhone: input.driverPhone,
        ewayBillNo: input.ewayBillNo ?? null,
        subtotal: new Decimal(0),
        gstTotal: new Decimal(0),
        roundOff: new Decimal(0),
        billAmount,
      },
      include: { lines: true },
    });

    if (input.createdById) {
      await logAction(tx, {
        userId: input.createdById,
        action: "DIRECT_PURCHASE_CREATE",
        entityType: "DirectPurchase",
        entityId: dp.id,
        after: { billNumber, supplierName: input.supplierName, billAmount },
      });
    }
    return dp;
  });

  return { purchase, billNumber, billAmount };
}

export async function listDirectPurchases(opts: {
  companyId: string;
  from?: Date;
  to?: Date;
  supplierId?: string;
}) {
  const where: {
    companyId: string;
    billDate?: { gte?: Date; lte?: Date };
    supplierId?: string;
  } = { companyId: opts.companyId };
  if (opts.from || opts.to) {
    where.billDate = {};
    if (opts.from) where.billDate.gte = opts.from;
    if (opts.to) {
      const end = new Date(opts.to);
      end.setHours(23, 59, 59, 999);
      where.billDate.lte = end;
    }
  }
  if (opts.supplierId) where.supplierId = opts.supplierId;

  return prisma.directPurchase.findMany({
    where,
    include: {
      supplier: { select: { id: true, name: true, phone: true } },
      location: { select: { id: true, name: true } },
      lines: {
        include: {
          material: { select: { id: true, code: true, name: true, unit: true } },
        },
      },
    },
    orderBy: { billDate: "desc" },
  });
}

/** Cancel a direct purchase — reverse stock (if lines existed) and GL entries. */
export async function cancelDirectPurchase(id: string, userId?: string) {
  return withStockTransaction(async (tx) => {
    const dp = await tx.directPurchase.findFirst({
      where: { id },
      include: { lines: true },
    });
    if (!dp) throw new ServiceError("Direct purchase not found", 404);
    if (dp.status === "CANCELLED") throw new ServiceError("Direct purchase is already cancelled");

    // Reverse stock: remove the received materials (ADJUSTMENT_OUT at original cost)
    for (const line of dp.lines) {
      await recordMovement(tx, {
        materialId: line.materialId,
        movementType: "ADJUSTMENT_OUT",
        fromLocationId: dp.locationId,
        qty: line.qty,
        unitCost: line.unitCost,
        reason: `Reversal of direct purchase ${dp.billNumber}`,
        refType: "DIRECT_PURCHASE",
        refId: dp.id,
        userId,
        companyId: dp.companyId,
      });
    }

    // Refresh MAC for affected materials
    const affectedMaterials = dp.lines.map((l) => l.materialId);
    if (affectedMaterials.length > 0) {
      await refreshMaterialCurrentCost(tx, affectedMaterials);
    }

    // Reverse GL entries
    const journalEntries = await tx.journalEntry.findMany({
      where: { sourceId: dp.id, sourceType: "DIRECT_PURCHASE" },
    });
    for (const je of journalEntries) {
      await reverseJournalEntry(tx, je.id, { postedById: userId, memo: `Reversal of ${je.memo}` });
    }
    // Mirror the balanceOwed increment from createDirectPurchase — the AP
    // reversal undoes the payable, so the supplier's running balance must
    // give the billed amount back too.
    if (dp.supplierId) {
      const supplier = await tx.supplier.findFirst({ where: { id: dp.supplierId } });
      if (supplier) {
        await tx.supplier.update({
          where: { id: supplier.id },
          data: { balanceOwed: new Decimal(supplier.balanceOwed).minus(dp.billAmount) },
        });
      }
    }

    const updated = await tx.directPurchase.update({
      where: { id: dp.id },
      data: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        cancelledById: userId ?? null,
      },
    });

    // Release the indent this bill claimed — only if no other fulfilment
    // claimed it since (convertedPoId stays null on the direct-purchase
    // path, so a PO-converted indent is untouched).
    if (dp.requisitionId) {
      await tx.materialRequisition.updateMany({
        where: { id: dp.requisitionId, status: "CONVERTED", convertedPoId: null },
        data: { status: "APPROVED" },
      });
    }

    if (userId) {
      await logAction(tx, {
        userId,
        companyId: dp.companyId,
        action: "DIRECT_PURCHASE_CANCEL",
        entityType: "DirectPurchase",
        entityId: dp.id,
        before: { status: "COMPLETED" },
        after: { status: "CANCELLED" },
      });
    }

    return updated;
  });
}
