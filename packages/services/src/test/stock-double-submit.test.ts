import { describe, it, expect, beforeEach, beforeAll } from "vitest";
import { prisma } from "@nirman/db";
import Decimal from "decimal.js";
import { resetDb, createTestFixture, seedTestAccounts } from "./setup";
import { issueMaterialsToProject } from "../issue";
import { createDirectPurchase } from "../direct-purchase";

describe("stock double-submit guard", () => {
  let fx: Awaited<ReturnType<typeof createTestFixture>>;

  beforeAll(async () => {
    const db = await prisma.$queryRaw<{ current_database: string }[]>`SELECT current_database()`;
    expect(db[0]?.current_database).toBe("nirman_inventory_test");
  });

  beforeEach(async () => {
    await resetDb();
    fx = await createTestFixture();
    await seedTestAccounts(fx.company.id);
  });

  async function seedMaterial(qty = 100) {
    const cat = await prisma.materialCategory.create({
      data: { companyId: fx.company.id, name: "Dup Cat", unit: "NOS" },
    });
    const material = await prisma.material.create({
      data: { companyId: fx.company.id, code: "DUP-1", name: "Dup Mat", categoryId: cat.id, unit: "NOS", currentCost: new Decimal(10) },
    });
    await prisma.stockLocationItem.create({
      data: { locationId: fx.stockLocation.id, materialId: material.id, qty: new Decimal(qty), movingAvgCost: new Decimal(10) },
    });
    return material;
  }

  const issue = (materialId: string, qty: number) =>
    issueMaterialsToProject({
      projectId: fx.project.id,
      fromLocationId: fx.stockLocation.id,
      companyId: fx.company.id,
      issuedById: fx.user.id,
      lines: [{ materialId, qty }],
    });

  it("refuses an identical issue from the same store by the same person within 15 seconds", async () => {
    const material = await seedMaterial();
    await issue(material.id, 5);
    await expect(issue(material.id, 5)).rejects.toThrow(/recorded moments ago/i);
    expect(await prisma.materialIssue.count({ where: { projectId: fx.project.id } })).toBe(1);
  });

  it("allows a different issue inside the window", async () => {
    const material = await seedMaterial();
    await issue(material.id, 5);
    await expect(issue(material.id, 7)).resolves.toBeDefined();
    expect(await prisma.materialIssue.count({ where: { projectId: fx.project.id } })).toBe(2);
  });

  it("refuses an identical direct purchase inside the window", async () => {
    const material = await seedMaterial();
    const base = {
      supplierName: "Local Shop",
      companyId: fx.company.id,
      locationId: fx.stockLocation.id,
      createdById: fx.user.id,
      lines: [{ materialId: material.id, qty: 10, unitCost: 100, gstRate: 18 }],
    };
    await createDirectPurchase(base);
    await expect(createDirectPurchase(base)).rejects.toThrow(/recorded moments ago/i);
    expect(await prisma.directPurchase.count({ where: { companyId: fx.company.id } })).toBe(1);
  });
});
