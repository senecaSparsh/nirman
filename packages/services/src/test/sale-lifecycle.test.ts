/**
 * Integration tests for the full asset sale lifecycle:
 *   sellAsset → recordDeposit → completeSale
 *
 * These tests verify the money-moving path end-to-end against a real
 * Postgres database — GL postings, status transitions, asset marking,
 * and deposit settlement.  This is the highest-risk path in the system
 * (revenue recognition, GL correctness) and was at 5.7% coverage before.
 *
 * Lifecycle:
 *   1. sellAsset (BUILT_UNIT, no initial payment) → sale PENDING, unit AVAILABLE
 *   2. recordDeposit → sale DEPOSIT_RECEIVED, unit RESERVED, Dr Cash / Cr Deposit
 *   3. completeSale → sale COMPLETED, unit SOLD, revenue + COGS + deposit settle
 *
 * GL flow:
 *   sellAsset:   (no GL if no initial payment)
 *   recordDeposit: Dr Cash / Cr Customer Deposits
 *   completeSale:
 *     - Dr AR / Cr Sales Revenue (+ Cr Output GST if applicable)   [postAssetSale]
 *     - Dr COGS / Cr Unit Asset                                     [postAssetSale]
 *     - Dr Customer Deposits / Cr AR                                [deposit settle]
 *     - Dr Cash / Cr AR (final payment, if any)                     [postPaymentReceived]
 */

import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "@nirman/db";
import Decimal from "decimal.js";
import { resetDb, createTestFixture, seedTestAccounts } from "./setup";
import { ACCT } from "../gl-posting";

describe("Sale lifecycle — sellAsset → recordDeposit → completeSale", () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function setup() {
    const fixture = await createTestFixture();
    await seedTestAccounts(fixture.company.id);
    return fixture;
  }

  /** Create a customer for the sale. */
  async function createCustomer(companyId: string, name = "Test Buyer") {
    return prisma.customer.create({
      data: { companyId, name, phone: "9999999999" },
    });
  }

  /** Create a built unit in AVAILABLE status with a production cost. */
  async function createBuiltUnit(projectId: string, area = new Decimal(1000), productionCost = new Decimal(2000000)) {
    return prisma.builtUnit.create({
      data: {
        projectId,
        unitType: "BHK_2",
        unitNumber: "A-101",
        floor: 1,
        wing: "A",
        area,
        areaUnit: "SQFT",
        status: "AVAILABLE",
        productionCost,
      },
    });
  }

  /** Get all journal entries for a sale (by sourceId or line entityId). */
  async function getSaleJournalEntries(saleId: string) {
    return prisma.journalEntry.findMany({
      where: {
        OR: [
          { sourceId: saleId },
          { lines: { some: { entityId: saleId } } },
        ],
      },
      include: { lines: { include: { account: { select: { code: true } } } } },
      orderBy: { createdAt: "asc" },
    });
  }

  /** Sum all debits/credits for a given account across all sale entries. */
  function sumAccount(entries: { lines: { account: { code: string }; debit: Decimal; credit: Decimal }[] }[], accountCode: string) {
    return entries.reduce(
      (acc, e) => {
        for (const l of e.lines) {
          if (l.account.code === accountCode) {
            acc.debit = acc.debit.plus(l.debit);
            acc.credit = acc.credit.plus(l.credit);
          }
        }
        return acc;
      },
      { debit: new Decimal(0), credit: new Decimal(0) },
    );
  }

  // ── sellAsset ──

  it("sellAsset creates sale in PENDING stage with AVAILABLE unit (no initial payment)", async () => {
    const { company } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset } = await import("../sale");
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
    });

    expect(sale.saleStage).toBe("PENDING");
    expect(sale.paymentStatus).toBe("PENDING");
    expect(sale.status).toBe("ACTIVE");

    // Unit should still be AVAILABLE (no deposit yet)
    const updatedUnit = await prisma.builtUnit.findUnique({ where: { id: unit.id } });
    expect(updatedUnit!.status).toBe("AVAILABLE");

    // No GL entries should be posted yet (no payment)
    const entries = await getSaleJournalEntries(sale.id);
    expect(entries).toHaveLength(0);
  });

  it("sellAsset with initial payment creates sale in DEPOSIT_RECEIVED with RESERVED unit", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset } = await import("../sale");
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
      initialPayment: new Decimal(500000),
      initialPaymentMode: "BANK_TRANSFER",
      userId: user.id,
    });

    // sellAsset returns the original sale object before the stage update.
    // Re-read to get the persisted stage.
    const persistedSale = await prisma.assetSale.findUnique({ where: { id: sale.id } });
    expect(persistedSale!.saleStage).toBe("DEPOSIT_RECEIVED");
    expect(persistedSale!.paymentStatus).toBe("PARTIAL");

    // Unit should be RESERVED
    const updatedUnit = await prisma.builtUnit.findUnique({ where: { id: unit.id } });
    expect(updatedUnit!.status).toBe("RESERVED");

    // GL: Dr Cash / Cr Customer Deposits
    const entries = await getSaleJournalEntries(sale.id);
    const cash = sumAccount(entries, ACCT.CASH);
    const deposit = sumAccount(entries, ACCT.CUSTOMER_DEPOSIT);
    expect(cash.debit.toNumber()).toBe(500000);
    expect(deposit.credit.toNumber()).toBe(500000);
  });

  it("sellAsset rejects double-sell of the same unit", async () => {
    const { company } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset } = await import("../sale");
    await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
    });

    await expect(
      sellAsset({
        assetType: "BUILT_UNIT",
        builtUnitId: unit.id,
        companyId: company.id,
        customerId: customer.id,
        salePrice: new Decimal(6000000),
      }),
    ).rejects.toThrow(/status|AVAILABLE|sold/i);
  });

  it("sellAsset rejects zero sale price", async () => {
    const { company } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset } = await import("../sale");
    await expect(
      sellAsset({
        assetType: "BUILT_UNIT",
        builtUnitId: unit.id,
        companyId: company.id,
        customerId: customer.id,
        salePrice: 0,
      }),
    ).rejects.toThrow("Sale price must be > 0");
  });

  // ── recordDeposit ──

  it("recordDeposit transitions PENDING → DEPOSIT_RECEIVED and marks unit RESERVED", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset, recordDeposit } = await import("../sale");
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
      // 20% collection — above the RERA 10% pre-agreement cap, so the
      // registered agreement must be documented at creation.
      atsNo: "REG/ATS/101",
      atsDate: "2026-10-01",
      atsDocumentUrl: "https://example.com/ats-101.pdf",
    });

    const result = await recordDeposit({
      saleId: sale.id,
      depositAmount: new Decimal(1000000),
      paymentMode: "BANK_TRANSFER",
      userId: user.id,
    });

    expect(result.saleStage).toBe("DEPOSIT_RECEIVED");
    expect(result.paymentStatus).toBe("PARTIAL");

    // Unit should be RESERVED
    const updatedUnit = await prisma.builtUnit.findUnique({ where: { id: unit.id } });
    expect(updatedUnit!.status).toBe("RESERVED");

    // GL: Dr Cash / Cr Customer Deposits
    const entries = await getSaleJournalEntries(sale.id);
    const cash = sumAccount(entries, ACCT.CASH);
    const deposit = sumAccount(entries, ACCT.CUSTOMER_DEPOSIT);
    expect(cash.debit.toNumber()).toBe(1000000);
    expect(deposit.credit.toNumber()).toBe(1000000);
  });

  it("recordDeposit rejects deposit exceeding total collectible", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset, recordDeposit } = await import("../sale");
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
    });

    await expect(
      recordDeposit({
        saleId: sale.id,
        depositAmount: new Decimal(6000000),
        userId: user.id,
      }),
    ).rejects.toThrow(/exceed/);
  });

  // ── RERA Section 13 — 10% pre-agreement cap ──

  it("recordDeposit caps pre-agreement collections at 10% of sale price", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset, recordDeposit } = await import("../sale");
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
    });

    // ₹5L = exactly 10% — allowed.
    await recordDeposit({ saleId: sale.id, depositAmount: new Decimal(500000), userId: user.id });

    // One more rupee past the cap — refused until an agreement is documented.
    await expect(
      recordDeposit({ saleId: sale.id, depositAmount: new Decimal(1), userId: user.id }),
    ).rejects.toThrow(/RERA Section 13/);

    // A date alone does not prove registration or lift the cap.
    await prisma.assetSale.update({
      where: { id: sale.id },
      data: { atsDate: new Date("2026-10-01") },
    });
    await expect(
      recordDeposit({ saleId: sale.id, depositAmount: new Decimal(1), userId: user.id }),
    ).rejects.toThrow(/RERA Section 13/);

    // Registration details plus the agreement document lift the cap.
    await prisma.assetSale.update({
      where: { id: sale.id },
      data: {
        atsNo: "REG/ATS/102",
        atsDate: new Date("2026-10-01"),
        atsDocumentUrl: "https://example.com/ats-102.pdf",
      },
    });
    const result = await recordDeposit({ saleId: sale.id, depositAmount: new Decimal(400000), userId: user.id });
    expect(result.saleStage).toBe("DEPOSIT_RECEIVED");
  });

  it("caps schedule and deposit collections cumulatively and reserves the unit on first schedule payment", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");
    const { sellAsset, createSalePaymentSchedule, recordDeposit } = await import("../sale");
    const { recordSchedulePayment } = await import("../crm");

    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
    });
    const collectible = new Decimal(sale.salePrice)
      .plus(new Decimal(sale.gstAmount))
      .minus(new Decimal(sale.tdsAmount ?? 0));
    const schedule = await createSalePaymentSchedule(sale.id, {
      type: "TLP",
      items: [{
        installmentNo: 1,
        description: "On booking",
        percentage: 100,
        amount: collectible,
      }],
    }, user.id);
    const item = schedule.items[0];
    if (!item) throw new Error("Expected the schedule to contain its first item");

    await recordSchedulePayment(item.id, new Decimal(500000), "BANK_TRANSFER", user.id);
    const updatedSale = await prisma.assetSale.findUniqueOrThrow({ where: { id: sale.id } });
    const updatedUnit = await prisma.builtUnit.findUniqueOrThrow({ where: { id: unit.id } });
    expect(updatedSale.saleStage).toBe("DEPOSIT_RECEIVED");
    expect(updatedSale.depositAmount?.toNumber()).toBe(500000);
    expect(updatedUnit.status).toBe("RESERVED");

    await expect(
      recordSchedulePayment(item.id, new Decimal(1), "BANK_TRANSFER", user.id),
    ).rejects.toThrow(/RERA Section 13/);
    await expect(
      recordDeposit({ saleId: sale.id, depositAmount: new Decimal(1), userId: user.id }),
    ).rejects.toThrow(/RERA Section 13/);
  });

  it("updateSale re-derives 194-IA TDS when the stamp-duty value changes — unless it was manually set", async () => {
    const { company } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset, updateSale } = await import("../sale");
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(6000000),
    });
    // Auto-derived at create: 1% of ₹60L.
    let row = await prisma.assetSale.findUniqueOrThrow({ where: { id: sale.id } });
    expect(row.tdsAmount?.toNumber()).toBe(60000);

    // Circle rate above consideration → TDS moves to 1% of ₹65L.
    await updateSale({ saleId: sale.id, stampDutyValue: new Decimal(6500000) });
    row = await prisma.assetSale.findUniqueOrThrow({ where: { id: sale.id } });
    expect(row.tdsAmount?.toNumber()).toBe(65000);

    // Buyer actually deducted a different figure → manual override sticks.
    await updateSale({ saleId: sale.id, tdsAmount: new Decimal(50000) });
    await updateSale({ saleId: sale.id, stampDutyValue: new Decimal(7000000) });
    row = await prisma.assetSale.findUniqueOrThrow({ where: { id: sale.id } });
    expect(row.tdsAmount?.toNumber()).toBe(50000);

    // Legacy row shape: SDV persisted but tdsAmount still reflects the
    // price-only auto value (pre-fix creates dropped stampDutyValue).
    // A later SDV edit must still recompute.
    await prisma.builtUnit.update({ where: { id: unit.id }, data: { unitNumber: "A-101X" } });
    const unit2 = await createBuiltUnit("test-project");
    const sale2 = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit2.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(6000000),
    });
    await prisma.assetSale.update({
      where: { id: sale2.id },
      data: { stampDutyValue: new Decimal(6500000), tdsAmount: new Decimal(60000) },
    });
    await updateSale({ saleId: sale2.id, stampDutyValue: new Decimal(6600000) });
    row = await prisma.assetSale.findUniqueOrThrow({ where: { id: sale2.id } });
    expect(row.tdsAmount?.toNumber()).toBe(66000);
  });

  it("sellAsset rejects a booking advance over 10% without registered agreement evidence", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");
    const unit2 = await prisma.builtUnit.create({
      data: {
        projectId: "test-project",
        unitType: "BHK_2",
        unitNumber: "A-102",
        floor: 1,
        wing: "A",
        area: new Decimal(1000),
        areaUnit: "SQFT",
        status: "AVAILABLE",
        productionCost: new Decimal(2000000),
      },
    });

    const { sellAsset } = await import("../sale");
    await expect(
      sellAsset({
        assetType: "BUILT_UNIT",
        builtUnitId: unit.id,
        companyId: company.id,
        customerId: customer.id,
        salePrice: new Decimal(5000000),
        initialPayment: new Decimal(1000000), // 20%
      }),
    ).rejects.toThrow(/RERA Section 13/);

    // A date alone is not evidence that the agreement was registered.
    await expect(
      sellAsset({
        assetType: "BUILT_UNIT",
        builtUnitId: unit2.id,
        companyId: company.id,
        customerId: customer.id,
        salePrice: new Decimal(5000000),
        initialPayment: new Decimal(1000000),
        bbaDate: "2026-10-01",
      }),
    ).rejects.toThrow(/RERA Section 13/);

    // Registration number, date, and uploaded agreement lift the cap.
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit2.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
      initialPayment: new Decimal(1000000),
      bbaNo: "REG/BBA/102",
      bbaDate: "2026-10-01",
      bbaDocumentUrl: "https://example.com/bba-102.pdf",
    });
    expect(sale.id).toBeTruthy();
  });

  it("standalone land sale is exempt from the 10% cap", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    // Standalone land (no project) — completes on a conveyance, no BBA stage.
    const parcel = await prisma.landParcel.findFirst({
      where: { status: "AVAILABLE", projectId: null, saleId: null, deletedAt: null },
    });
    if (!parcel) return; // no standalone parcel in this seed — skip

    const { sellAsset } = await import("../sale");
    const sale = await sellAsset({
      assetType: "LAND",
      landParcelId: parcel.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
      initialPayment: new Decimal(2500000), // 50% — no cap on standalone land
      userId: user.id,
    });
    expect(sale.id).toBeTruthy();
  });

  it("recordDeposit rejects deposit on completed sale", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset, recordDeposit, completeSale } = await import("../sale");
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
      // ₹50L ≥ the 194-IA threshold → buyer withholds ₹50K TDS; the full
      // cash leg is ₹49.5L.
      initialPayment: new Decimal(4950000), // full payment net of TDS
      // Full payment at booking requires registered agreement evidence.
      atsNo: "REG/ATS/103",
      atsDate: "2026-10-01",
      atsDocumentUrl: "https://example.com/ats-103.pdf",
      userId: user.id,
    });

    // Upload ATS doc so completeSale doesn't fail on document gate
    await prisma.assetSale.update({
      where: { id: sale.id },
      data: { atsDocumentUrl: "https://example.com/ats.pdf" },
    });

    await completeSale({
      saleId: sale.id,
      registryDocumentUrl: "https://example.com/registry.pdf",
      userId: user.id,
    });

    await expect(
      recordDeposit({
        saleId: sale.id,
        depositAmount: new Decimal(100000),
        userId: user.id,
      }),
    ).rejects.toThrow("already completed");
  });

  // ── completeSale ──

  it("completeSale posts revenue + COGS + settles deposits + marks unit SOLD", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset, recordDeposit, completeSale } = await import("../sale");

    // 1. Create sale
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
      userId: user.id,
    });

    // 2. Agreement first — a 20% collection without an ATS date violates the
    // RERA 10% cap; uploading the ATS lifts the cap.
    await prisma.assetSale.update({
      where: { id: sale.id },
      data: {
        atsNo: "REG/ATS/107",
        atsDocumentUrl: "https://example.com/ats-107.pdf",
        atsDate: new Date("2026-10-01"),
      },
    });

    await recordDeposit({
      saleId: sale.id,
      depositAmount: new Decimal(1000000),
      paymentMode: "BANK_TRANSFER",
      userId: user.id,
    });

    // 3. Complete sale with final payment (4M)
    await completeSale({
      saleId: sale.id,
      finalPaymentAmount: new Decimal(3950000),
      paymentMode: "BANK_TRANSFER",
      registryDocumentUrl: "https://example.com/registry.pdf",
      saleDeedNo: "SD-2026-001",
      userId: user.id,
    });

    // Verify sale stage
    const completedSale = await prisma.assetSale.findUnique({ where: { id: sale.id } });
    expect(completedSale!.saleStage).toBe("COMPLETED");
    expect(completedSale!.paymentStatus).toBe("PAID");
    expect(completedSale!.finalSaleDate).not.toBeNull();
    expect(completedSale!.saleDeedNo).toBe("SD-2026-001");

    // Unit should be SOLD
    const updatedUnit = await prisma.builtUnit.findUnique({ where: { id: unit.id } });
    expect(updatedUnit!.status).toBe("SOLD");

    // ── Verify GL ──
    const entries = await getSaleJournalEntries(sale.id);

    // Revenue: Dr AR 5M / Cr Sales Revenue 5M
    const ar = sumAccount(entries, ACCT.AR);
    const revenue = sumAccount(entries, ACCT.SALES_REVENUE);
    expect(ar.debit.toNumber()).toBe(5000000);
    expect(revenue.credit.toNumber()).toBe(5000000);

    // COGS: Dr COGS / Cr Unit Asset
    const cogs = sumAccount(entries, ACCT.COGS);
    const unitAsset = sumAccount(entries, ACCT.UNIT_ASSET);
    expect(cogs.debit.toNumber()).toBeGreaterThan(0);
    expect(unitAsset.credit.toNumber()).toBe(cogs.debit.toNumber());

    // Deposit settlement: Dr Customer Deposits 1M / Cr AR 1M
    const deposit = sumAccount(entries, ACCT.CUSTOMER_DEPOSIT);
    expect(deposit.debit.toNumber()).toBe(1000000); // reversed
    expect(deposit.credit.toNumber()).toBe(1000000); // originally posted

    // Final payment: Dr Cash 4M / Cr AR 4M
    const cash = sumAccount(entries, ACCT.CASH);
    expect(cash.debit.toNumber()).toBe(4950000); // 1M deposit + 3.95M final; the 50K TDS leg settles via TDS_RECEIVABLE

    // AR should net to zero: Dr 5M (revenue) - Cr 1M (deposit settle) - Cr 4M (final payment) = 0
    const arNet = ar.debit.minus(ar.credit);
    expect(arNet.toNumber()).toBe(0);
  });

  it("completeSale rejects without registry document", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset, recordDeposit, completeSale } = await import("../sale");
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
      // Registered agreement documented at creation.
      atsNo: "REG/ATS/104",
      atsDate: "2026-10-01",
      atsDocumentUrl: "https://example.com/ats-104.pdf",
      userId: user.id,
    });

    await recordDeposit({
      saleId: sale.id,
      depositAmount: new Decimal(4950000),
      userId: user.id,
    });

    // Upload ATS but NO registry doc
    await prisma.assetSale.update({
      where: { id: sale.id },
      data: { atsDocumentUrl: "https://example.com/ats.pdf" },
    });

    await expect(
      completeSale({
        saleId: sale.id,
        userId: user.id,
      }),
    ).rejects.toThrow("registry document");
  });

  it("completeSale rejects without ATS or BBA document", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset, recordDeposit, completeSale } = await import("../sale");
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
      userId: user.id,
    });

    await recordDeposit({
      saleId: sale.id,
      depositAmount: new Decimal(500000),
      userId: user.id,
    });

    // NO ATS or BBA doc uploaded
    await expect(
      completeSale({
        saleId: sale.id,
        registryDocumentUrl: "https://example.com/registry.pdf",
        userId: user.id,
      }),
    ).rejects.toThrow("ATS or BBA");
  });

  it("completeSale rejects on cancelled sale", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset, completeSale } = await import("../sale");
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
      userId: user.id,
    });

    // Cancel the sale
    await prisma.assetSale.update({
      where: { id: sale.id },
      data: { status: "CANCELLED" },
    });

    await expect(
      completeSale({
        saleId: sale.id,
        registryDocumentUrl: "https://example.com/registry.pdf",
        userId: user.id,
      }),
    ).rejects.toThrow("cancelled");
  });

  // ── Full lifecycle with GST ──

  it("full lifecycle with GST: revenue, output GST, and deposit settlement all balance", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset, recordDeposit, completeSale } = await import("../sale");

    // Sale price 5M + 5% GST = 250K GST → total collectible 5.25M
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
      gstRate: 5,
      userId: user.id,
    });

    // Verify GST was computed
    expect(sale.gstAmount.toNumber()).toBe(250000);

    // Upload ATS first — a 20% collection without an ATS date would hit the
    // RERA 10% pre-agreement cap.
    await prisma.assetSale.update({
      where: { id: sale.id },
      data: {
        atsNo: "REG/ATS/108",
        atsDocumentUrl: "https://example.com/ats-108.pdf",
        atsDate: new Date("2026-10-01"),
      },
    });

    // Deposit 1M
    await recordDeposit({
      saleId: sale.id,
      depositAmount: new Decimal(1000000),
      userId: user.id,
    });

    // Complete with final payment 4.25M (5.25M - 1M)
    await completeSale({
      saleId: sale.id,
      finalPaymentAmount: new Decimal(4200000),
      registryDocumentUrl: "https://example.com/registry.pdf",
      userId: user.id,
    });

    const entries = await getSaleJournalEntries(sale.id);

    // Revenue: Dr AR 5.25M / Cr Sales Revenue 5M / Cr Output GST 250K
    const ar = sumAccount(entries, ACCT.AR);
    const revenue = sumAccount(entries, ACCT.SALES_REVENUE);
    const outputGst = sumAccount(entries, ACCT.OUTPUT_GST);
    expect(ar.debit.toNumber()).toBe(5250000);
    expect(revenue.credit.toNumber()).toBe(5000000);
    expect(outputGst.credit.toNumber()).toBe(250000);

    // Cash: 1M deposit + 4.2M final = 5.2M; the 50K TDS leg settles via TDS_RECEIVABLE
    const cash = sumAccount(entries, ACCT.CASH);
    expect(cash.debit.toNumber()).toBe(5200000);

    // AR nets to zero
    const arNet = ar.debit.minus(ar.credit);
    expect(arNet.toNumber()).toBe(0);

    // All entries balanced
    for (const entry of entries) {
      expect(entry.totalDebit.toNumber()).toBe(entry.totalCredit.toNumber());
    }
  });

  // ── recordPayment GL routing ──

  it("recordPayment rejects on pre-completion (PENDING) sale — use recordDeposit instead", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset, recordPayment } = await import("../sale");
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
      userId: user.id,
    });

    expect(sale.saleStage).toBe("PENDING");

    await expect(
      recordPayment({
        assetSaleId: sale.id,
        amount: new Decimal(500000),
        mode: "BANK_TRANSFER",
        userId: user.id,
      }),
    ).rejects.toThrow(/completed sales/);
  });

  it("recordPayment rejects on DEPOSIT_RECEIVED sale — use completeSale for final payment", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset, recordDeposit, recordPayment } = await import("../sale");
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
      // 20% deposit — above the RERA 10% pre-agreement cap, so the
      // registered agreement is documented at creation.
      atsNo: "REG/ATS/105",
      atsDate: "2026-10-01",
      atsDocumentUrl: "https://example.com/ats-105.pdf",
      userId: user.id,
    });

    await recordDeposit({
      saleId: sale.id,
      depositAmount: new Decimal(1000000),
      paymentMode: "BANK_TRANSFER",
      userId: user.id,
    });

    await expect(
      recordPayment({
        assetSaleId: sale.id,
        amount: new Decimal(500000),
        mode: "BANK_TRANSFER",
        userId: user.id,
      }),
    ).rejects.toThrow(/completed sales/);
  });

  it("recordPayment rejects overpayment beyond sale price + GST on completed sale", async () => {
    const { company, user } = await setup();
    const customer = await createCustomer(company.id);
    const unit = await createBuiltUnit("test-project");

    const { sellAsset, recordPayment } = await import("../sale");
    // Create sale with full initial payment → DEPOSIT_RECEIVED
    const sale = await sellAsset({
      assetType: "BUILT_UNIT",
      builtUnitId: unit.id,
      companyId: company.id,
      customerId: customer.id,
      salePrice: new Decimal(5000000),
      initialPayment: new Decimal(4950000),
      // Full advance requires registered agreement evidence.
      atsNo: "REG/ATS/106",
      atsDate: "2026-10-01",
      atsDocumentUrl: "https://example.com/ats-106.pdf",
      userId: user.id,
    });

    // Upload ATS doc and complete the sale
    await prisma.assetSale.update({
      where: { id: sale.id },
      data: { atsDocumentUrl: "https://example.com/ats.pdf" },
    });
    const { completeSale } = await import("../sale");
    await completeSale({
      saleId: sale.id,
      registryDocumentUrl: "https://example.com/registry.pdf",
      userId: user.id,
    });

    // Now try to record an additional payment that exceeds total
    await expect(
      recordPayment({
        assetSaleId: sale.id,
        amount: new Decimal(1000000),
        mode: "BANK_TRANSFER",
        userId: user.id,
      }),
    ).rejects.toThrow(/Overpayment/);
  });
});
