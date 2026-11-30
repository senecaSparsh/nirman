import { prisma, Prisma } from "@nirman/db";
import Decimal from "decimal.js";
import { logAction } from "./audit";

/**
 * Valuation Service — derives all financial reporting from the ledgers.
 *
 * Three core computations:
 * 1. Material inventory value (Σ qty × MAC per StockLocationItem, excluding deleted)
 * 2. Unsold asset value (Σ available/hold land parcels + built units × currentValuation)
 * 3. Project P&L + cost-per-sqft allocation to built units
 *
 * All functions are read-only (no mutations) except `reallocateProjectCosts`,
 * which writes the cached allocation back to Project + BuiltUnit rows.
 */

/**
 * Compute the cost-per-sqft and per-unit production cost allocation.
 * Pure function — no DB access.
 *
 *   poolToAllocate = projectMaterials + labour + land − costRecovery
 *   safePool       = max(poolToAllocate, 0)   (scrap can't make pool negative)
 *   costPerSqft    = safePool / totalArea      (0 if no area)
 *   unitCost       = costPerSqft × unitArea + directCost
 *   totalCost      = projectMaterials + directMaterialsTotal + labour + land − costRecovery
 *
 * Note: `directMaterialsTotal` is the sum of ALL direct-to-unit material costs
 * (including SOLD/PLANNED units), while `units[].directCost` is only for the
 * allocatable units (CREATED + AVAILABLE/HOLD/UNDER_CONSTRUCTION/RESERVED).
 */
export function computeCostAllocation(input: {
  projectMaterials: Decimal;
  directMaterialsTotal: Decimal;
  labour: Decimal;
  land: Decimal;
  costRecovery: Decimal;
  totalArea: Decimal;
  units: { id: string; area: Decimal; directCost: Decimal }[];
}): {
  totalCost: Decimal;
  costPerSqft: Decimal;
  unitCosts: { id: string; productionCost: Decimal }[];
} {
  const poolToAllocate = input.projectMaterials
    .plus(input.labour)
    .plus(input.land)
    .minus(input.costRecovery);
  const safePool = poolToAllocate.lt(0) ? new Decimal(0) : poolToAllocate;
  const costPerSqft = input.totalArea.gt(0) ? safePool.div(input.totalArea) : new Decimal(0);
  const unitCosts = input.units.map((u) => ({
    id: u.id,
    productionCost: costPerSqft.times(u.area).plus(u.directCost),
  }));
  // totalCost includes ALL direct-to-unit materials (not just allocatable units)
  const totalCost = input.projectMaterials
    .plus(input.directMaterialsTotal)
    .plus(input.labour)
    .plus(input.land)
    .minus(input.costRecovery);
  return { totalCost, costPerSqft, unitCosts };
}

/**
 * Total value of all material stock across all locations (excluding soft-deleted).
 * Value = Σ StockLocationItem.qty × StockLocationItem.movingAvgCost
 */
export async function materialInventoryValue(companyId: string): Promise<Decimal> {
  // DB-side SUM(qty × movingAvgCost) — avoids hydrating every StockLocationItem
  // row (material × location grows with catalogue size) just to sum them.
  const [row] = await prisma.$queryRaw<{ total: number }[]>(Prisma.sql`
    SELECT COALESCE(SUM(sli.qty * sli."movingAvgCost"), 0)::float8 AS total
    FROM "StockLocationItem" sli
    JOIN "StockLocation" l ON l.id = sli."locationId"
    JOIN "Material" m ON m.id = sli."materialId"
    WHERE l."companyId" = ${companyId}
      AND l."deletedAt" IS NULL
      AND m."deletedAt" IS NULL
  `);
  return new Decimal(row?.total ?? 0);
}

/**
 * Material inventory value grouped by location.
 */
export async function materialInventoryValueByLocation(companyId?: string) {
  const items = await prisma.stockLocationItem.findMany({
    where: {
      location: {
        deletedAt: null,
        ...(companyId ? { companyId } : {}),
      },
      material: { deletedAt: null },
    },
    include: {
      location: { select: { id: true, name: true, type: true } },
      material: { select: { id: true, code: true, name: true, unit: true } },
    },
  });

  return items.map((item) => ({
    locationId: item.location.id,
    locationName: item.location.name,
    locationType: item.location.type,
    materialId: item.material.id,
    materialCode: item.material.code,
    materialName: item.material.name,
    unit: item.material.unit,
    qty: new Decimal(item.qty),
    mac: new Decimal(item.movingAvgCost),
    value: new Decimal(item.qty).times(new Decimal(item.movingAvgCost)),
  }));
}

/**
 * Total value of unsold assets (land parcels + built units that are AVAILABLE or HOLD).
 */
export async function unsoldAssetValue(companyId: string): Promise<{
  land: Decimal;
  builtUnits: Decimal;
  total: Decimal;
}> {
  const [parcels, units] = await Promise.all([
    prisma.landParcel.findMany({
      where: {
        deletedAt: null,
        status: { in: ["AVAILABLE", "HOLD"] },
        landPurchase: { companyId },
      },
      select: { currentValuation: true },
    }),
    prisma.builtUnit.findMany({
      where: {
        deletedAt: null,
        status: { in: ["AVAILABLE", "HOLD"] },
        project: { companyId },
      },
      select: { currentValuation: true },
    }),
  ]);

  const land = parcels.reduce(
    (sum, p) => sum.plus(new Decimal(p.currentValuation)),
    new Decimal(0),
  );
  const builtUnits = units.reduce(
    (sum, u) => sum.plus(new Decimal(u.currentValuation)),
    new Decimal(0),
  );

  return { land, builtUnits, total: land.plus(builtUnits) };
}

/**
 * Computes the total cost of a project from all cost sources:
 * - Material issues (Σ MaterialIssueLine.qty × unitCost)
 * - Project costs (labour, overhead, equipment, contractor, permits)
 * - Allocated land cost (land purchases linked to this project)
 */
export async function projectTotalCost(projectId: string): Promise<{
  materials: Decimal;
  labour: Decimal;
  land: Decimal;
  costRecovery: Decimal;
  total: Decimal;
}> {
  // DB-side aggregation — a single round trip returning 4 column sums instead
  // of hydrating every issue/cost/land/scrap line to reduce in JS (a mature
  // project has thousands of lines). Σ(qty × unitCost) can't be expressed in
  // a Prisma aggregate, so raw SQL it is (same pattern as stock-movement-summary).
  const [row] = await prisma.$queryRaw<{
    materials: number; labour: number; land: number; costRecovery: number;
  }[]>(Prisma.sql`
    SELECT
      COALESCE((SELECT SUM(mil.qty * mil."unitCost")
        FROM "MaterialIssueLine" mil
        JOIN "MaterialIssue" mi ON mi.id = mil."materialIssueId"
        WHERE mi."projectId" = ${projectId}), 0)::float8 AS materials,
      COALESCE((SELECT SUM(amount) FROM "ProjectCost"
        WHERE "projectId" = ${projectId}), 0)::float8 AS labour,
      COALESCE((SELECT SUM(p."acquisitionCost") FROM "LandParcel" p
        JOIN "LandPurchase" lp ON lp.id = p."landPurchaseId"
        WHERE p."projectId" = ${projectId}
          AND p.status NOT IN ('PARTITIONED', 'SOLD')
          AND lp."deletedAt" IS NULL AND lp."purchaseStage" <> 'CANCELLED'), 0)::float8 AS land,
      COALESCE((SELECT SUM(sgl.qty * sgl."unitCost")
        FROM "ScrapGenerationLine" sgl
        JOIN "ScrapGeneration" sg ON sg.id = sgl."scrapGenerationId"
        WHERE sg."projectId" = ${projectId}), 0)::float8 AS "costRecovery"
  `);

  // Scrap generation value linked to this project — the scrap value was
  // already recovered from WIP at generation time (Dr Inventory / Cr WIP via
  // postScrapGeneration). This reduces the project's total construction cost
  // in the GL. The costing layer must match the GL, so we subtract the scrap
  // generation value here too.
  //
  // NOTE: Previously this subtracted scrap SALE revenue (MaterialSale.scrapSubtotal),
  // but that double-counted with the WIP credit at generation. The scrap sale
  // revenue is now recognized separately in the GL via COST_RECOVERY (4100) at
  // sale time, and does NOT reduce the project cost in the costing layer.
  const materials = new Decimal(row?.materials ?? 0);
  const labour = new Decimal(row?.labour ?? 0);
  const land = new Decimal(row?.land ?? 0);
  const costRecovery = new Decimal(row?.costRecovery ?? 0);
  const grossCost = materials.plus(labour).plus(land);
  const netCost = grossCost.minus(costRecovery);

  return { materials, labour, land, costRecovery, total: netCost };
}

/**
 * Computes project revenue from all asset sales linked to the project.
 */
export async function projectRevenue(projectId: string): Promise<Decimal> {
  const [row] = await prisma.$queryRaw<{ revenue: number }[]>(Prisma.sql`
    SELECT COALESCE(SUM("salePrice"), 0)::float8 AS revenue
    FROM "AssetSale" WHERE "projectId" = ${projectId}
  `);
  return new Decimal(row?.revenue ?? 0);
}

/**
 * Full project P&L: cost breakdown, revenue, profit, margin.
 */
export async function projectPnl(projectId: string) {
  const cost = await projectTotalCost(projectId);
  const revenue = await projectRevenue(projectId);
  const profit = revenue.minus(cost.total);
  const margin = revenue.gt(0) ? profit.div(revenue).times(100) : new Decimal(0);

  return { ...cost, revenue, profit, margin };
}

/**
 * Batched projectPnl — computes the same {materials, labour, land,
 * costRecovery, total, revenue, profit, margin} for MANY projects in 5
 * DB-side GROUP BY queries instead of 5 queries per project. The dashboard
 * renders P&L for up to 10 projects — the per-project version fanned out to
 * ~50 queries hydrating every line; this returns ~10 aggregated rows total.
 */
export async function projectPnlBatch(projectIds: string[]) {
  const out = new Map<string, {
    materials: Decimal; labour: Decimal; land: Decimal; costRecovery: Decimal;
    total: Decimal; revenue: Decimal; profit: Decimal; margin: Decimal;
  }>();
  if (projectIds.length === 0) return out;

  const ids = Prisma.join(projectIds);
  const [materials, labour, land, costRecovery, revenue] = await Promise.all([
    prisma.$queryRaw<{ projectId: string; total: number }[]>(Prisma.sql`
      SELECT mi."projectId" AS "projectId",
             COALESCE(SUM(mil.qty * mil."unitCost"), 0)::float8 AS total
      FROM "MaterialIssueLine" mil
      JOIN "MaterialIssue" mi ON mi.id = mil."materialIssueId"
      WHERE mi."projectId" IN (${ids})
      GROUP BY mi."projectId"
    `),
    prisma.$queryRaw<{ projectId: string; total: number }[]>(Prisma.sql`
      SELECT "projectId", COALESCE(SUM(amount), 0)::float8 AS total
      FROM "ProjectCost" WHERE "projectId" IN (${ids})
      GROUP BY "projectId"
    `),
    prisma.$queryRaw<{ projectId: string; total: number }[]>(Prisma.sql`
      SELECT p."projectId", COALESCE(SUM(p."acquisitionCost"), 0)::float8 AS total
      FROM "LandParcel" p
      JOIN "LandPurchase" lp ON lp.id = p."landPurchaseId"
      WHERE p."projectId" IN (${ids})
        AND p.status NOT IN ('PARTITIONED', 'SOLD')
        AND lp."deletedAt" IS NULL AND lp."purchaseStage" <> 'CANCELLED'
      GROUP BY p."projectId"
    `),
    prisma.$queryRaw<{ projectId: string; total: number }[]>(Prisma.sql`
      SELECT sg."projectId" AS "projectId",
             COALESCE(SUM(sgl.qty * sgl."unitCost"), 0)::float8 AS total
      FROM "ScrapGenerationLine" sgl
      JOIN "ScrapGeneration" sg ON sg.id = sgl."scrapGenerationId"
      WHERE sg."projectId" IN (${ids})
      GROUP BY sg."projectId"
    `),
    prisma.$queryRaw<{ projectId: string; total: number }[]>(Prisma.sql`
      SELECT "projectId", COALESCE(SUM("salePrice"), 0)::float8 AS total
      FROM "AssetSale" WHERE "projectId" IN (${ids})
      GROUP BY "projectId"
    `),
  ]);

  const toMap = (rows: { projectId: string; total: number }[]) =>
    new Map(rows.map((r) => [r.projectId, new Decimal(r.total)]));
  const mMap = toMap(materials);
  const lMap = toMap(labour);
  const ldMap = toMap(land);
  const crMap = toMap(costRecovery);
  const rvMap = toMap(revenue);

  for (const id of projectIds) {
    const a = {
      materials: mMap.get(id) ?? new Decimal(0),
      labour: lMap.get(id) ?? new Decimal(0),
      land: ldMap.get(id) ?? new Decimal(0),
      costRecovery: crMap.get(id) ?? new Decimal(0),
      revenue: rvMap.get(id) ?? new Decimal(0),
    };
    const total = a.materials.plus(a.labour).plus(a.land).minus(a.costRecovery);
    const profit = a.revenue.minus(total);
    const margin = a.revenue.gt(0) ? profit.div(a.revenue).times(100) : new Decimal(0);
    out.set(id, { ...a, total, profit, margin });
  }
  return out;
}

/**
 * Cost-per-sqft allocation routine.
 *
 * Bulk materials are issued to the *project*, not to individual units. To estimate
 * each unit's production cost, we allocate total project cost proportionally by area:
 *
 *   costPerSqft = totalProjectCost / totalSellableArea
 *   unit.productionCost = costPerSqft × unit.area
 *
 * This function:
 * 1. Computes total project cost (materials + labour + land)
 * 2. Sums the area of all sellable built units (non-deleted)
 * 3. Calculates costPerSqft
 * 4. Writes the allocation back to each BuiltUnit.productionCost + Project cache fields
 *
 * Should be called after material issues, project costs, or land purchases change.
 */
export async function reallocateProjectCosts(
  tx: Prisma.TransactionClient,
  projectId: string,
  userId?: string,
): Promise<{ costPerSqft: Decimal; totalCost: Decimal; totalArea: Decimal }> {
  // 1a. Material costs issued to the PROJECT (not to a specific unit) — area-allocated.
  // CANCELLED issues are excluded — their stock was restored and their JE
  // reversed at cancel time; counting their lines would keep a dead cost on
  // the project that the GL no longer carries.
  const projectLines = await tx.materialIssueLine.findMany({
    where: { materialIssue: { projectId, builtUnitId: null, status: "COMPLETED" } },
    select: { qty: true, unitCost: true },
  });
  const projectMaterials = projectLines.reduce(
    (sum, l) => sum.plus(new Decimal(l.qty).times(new Decimal(l.unitCost))),
    new Decimal(0),
  );

  // 1b. Material costs issued directly to specific units — NOT area-allocated
  const unitDirectCosts = await tx.materialIssueLine.findMany({
    where: { materialIssue: { projectId, builtUnitId: { not: null }, status: "COMPLETED" } },
    include: { materialIssue: { select: { builtUnitId: true } } },
  });
  const unitDirectCostMap = new Map<string, Decimal>();
  for (const line of unitDirectCosts) {
    const unitId = line.materialIssue.builtUnitId!;
    const cost = new Decimal(line.qty).times(new Decimal(line.unitCost));
    unitDirectCostMap.set(unitId, (unitDirectCostMap.get(unitId) ?? new Decimal(0)).plus(cost));
  }
  const directMaterialsTotal = [...unitDirectCostMap.values()].reduce(
    (sum, c) => sum.plus(c), new Decimal(0),
  );

  const projectCosts = await tx.projectCost.findMany({
    where: { projectId },
    select: { amount: true },
  });
  const labour = projectCosts.reduce(
    (sum, c) => sum.plus(new Decimal(c.amount)),
    new Decimal(0),
  );

  // Parcel-level land cost — parcel.projectId is the authoritative link
  // (a subdivided purchase can feed several projects; each child parcel
  // carries its pro-rata acquisitionCost). PARTITIONED parents are cost
  // containers — their cost lives on the children — and SOLD parcels'
  // cost already left via the sale's COGS.
  const projectParcels = await tx.landParcel.findMany({
    where: {
      projectId,
      status: { notIn: ["PARTITIONED", "SOLD"] },
      landPurchase: { deletedAt: null, purchaseStage: { not: "CANCELLED" } },
    },
    select: { acquisitionCost: true },
  });
  const land = projectParcels.reduce(
    (sum, p) => sum.plus(new Decimal(p.acquisitionCost)),
    new Decimal(0),
  );

  // Scrap generation value linked to this project — the scrap value was
  // already recovered from WIP at generation time (Dr Inventory / Cr WIP via
  // postScrapGeneration). The costing layer must match the GL WIP balance,
  // so we subtract the scrap generation value (NOT scrap sale revenue, which
  // would double-count with the WIP credit at generation).
  // Cancelled generations are excluded — their GL was reversed at cancel
  // time, so counting them would double-deduct recovery the books no longer hold.
  const scrapGenLines = await tx.scrapGenerationLine.findMany({
    where: { scrapGeneration: { projectId, status: "COMPLETED" } },
    select: { qty: true, unitCost: true },
  });
  const costRecovery = scrapGenLines.reduce(
    (sum, l) => sum.plus(new Decimal(l.qty).times(new Decimal(l.unitCost))),
    new Decimal(0),
  );

  // Total cost = project-level materials + direct-to-unit materials + labour + land − scrap generation value
  const totalCost = projectMaterials.plus(directMaterialsTotal).plus(labour).plus(land).minus(costRecovery);

  // 2. Total sellable area — only CREATED units participate in area allocation.
  //    PURCHASED units have their cost basis set at acquisition (acquisitionCost),
  //    and should NOT receive area-allocated construction costs.
  const units = await tx.builtUnit.findMany({
    where: { projectId, deletedAt: null, status: { in: ["AVAILABLE", "HOLD", "UNDER_CONSTRUCTION", "RESERVED"] }, originType: "CREATED" },
    select: { id: true, area: true },
  });
  const totalArea = units.reduce(
    (sum, u) => sum.plus(new Decimal(u.area)),
    new Decimal(0),
  );

  // 3. Cost per sqft — only for the PROJECT-level costs (not direct-to-unit costs)
  //    Direct-to-unit costs are added on top of the area allocation for that specific unit.
  //    Scrap generation value reduces the area-allocated pool (benefits all units proportionally).
  const poolToAllocate = projectMaterials.plus(labour).plus(land).minus(costRecovery);
  // Guard: if scrap recovery exceeds total project cost, the pool goes negative.
  // This would produce negative productionCost on units — clamp to zero.
  const safePool = poolToAllocate.lt(0) ? new Decimal(0) : poolToAllocate;
  if (totalArea.eq(0)) {
    // No sellable units (all PLANNED or SOLD) — costs remain in WIP
    // uncapitalized until units become AVAILABLE/HOLD/UNDER_CONSTRUCTION.
    // This is NOT an error — it's a valid state during early construction.
    // Previously this threw, which broke createBuiltUnits() on projects
    // that had land costs but no sellable units yet.
  }
  const costPerSqft = totalArea.gt(0) ? safePool.div(totalArea) : new Decimal(0);

  // 4. Write allocation back to each unit + project cache
  await Promise.all(
    units.map((unit) => {
      const areaAllocated = costPerSqft.times(new Decimal(unit.area));
      const directCost = unitDirectCostMap.get(unit.id) ?? new Decimal(0);
      const totalUnitCost = areaAllocated.plus(directCost);
      return tx.builtUnit.update({
        where: { id: unit.id },
        data: { productionCost: totalUnitCost },
      });
    }),
  );

  await tx.project.update({
    where: { id: projectId },
    data: {
      costPerSqft,
      totalProjectCost: totalCost,
      totalSellableArea: totalArea,
    },
  });

  // Audit log the reallocation (best-effort — userId may be undefined when
  // called from internal flows like land-cost-component recompute)
  if (userId) {
    await logAction(tx, {
      userId,
      action: "PROJECT_COST_REALLOCATE",
      entityType: "Project",
      entityId: projectId,
      after: {
        costPerSqft: costPerSqft.toString(),
        totalProjectCost: totalCost.toString(),
        totalSellableArea: totalArea.toString(),
      },
    });
  }

  return { costPerSqft, totalCost, totalArea };
}

// ─────────────────────────────────────────────────────────────────────────────
// PORTFOLIO SUMMARY — company-wide aggregation across all projects
// ─────────────────────────────────────────────────────────────────────────────

export interface PortfolioProjectSummary {
  id: string;
  name: string;
  status: string;
  totalBudget: Decimal;
  totalCost: Decimal;
  revenue: Decimal;
  profit: Decimal;
  marginPct: Decimal;
  unitCount: number;
  soldUnits: number;
  availableUnits: number;
}

export interface CompanyPortfolioSummary {
  /** Total value of material inventory across all locations */
  inventoryValue: Decimal;
  /** Total value of unsold land parcels + built units */
  unsoldAssetValue: Decimal;
  /** Total portfolio value = inventory + unsold assets */
  totalPortfolioValue: Decimal;
  /** Total revenue across all projects (from asset sales) */
  totalRevenue: Decimal;
  /** Total cost across all projects */
  totalCost: Decimal;
  /** Total profit = revenue - cost */
  totalProfit: Decimal;
  /** Average margin % across projects with revenue > 0 */
  avgMarginPct: Decimal;
  /** Total units across all projects */
  totalUnits: number;
  /** Units sold */
  soldUnits: number;
  /** Units available (AVAILABLE or HOLD) */
  availableUnits: number;
  /** Active projects (PLANNED or ACTIVE) */
  activeProjectCount: number;
  /** Per-project breakdown (sorted by revenue desc) */
  projects: PortfolioProjectSummary[];
}

/**
 * Company-wide portfolio summary — aggregates revenue, costs, profit,
 * and unit counts across ALL projects for a company.
 *
 * This is the "Cockpit" data: the owner's top-level view. It does NOT
 * load per-project line items — just the rolled-up numbers. Drill-down
 * pages (project health, cash flow, budget variance) load their own data.
 *
 * Uses the cached `totalProjectCost` + `totalBudget` fields on Project
 * for the cost/budget figures (these are kept fresh by
 * `reallocateProjectCosts()`), and computes revenue from AssetSale
 * directly. This avoids calling `projectPnl()` for every project on
 * every page load — the cached fields are the source of truth for the
 * summary, and the detail pages recompute when drilled into.
 */
export async function getCompanyPortfolioSummary(
  companyId: string,
): Promise<CompanyPortfolioSummary> {
  const [inventoryValue, unsoldAssets, projects] = await Promise.all([
    materialInventoryValue(companyId),
    unsoldAssetValue(companyId),
    prisma.project.findMany({
      where: { companyId, deletedAt: null },
      select: {
        id: true,
        name: true,
        status: true,
        totalBudget: true,
        totalProjectCost: true,
        _count: {
          select: {
            builtUnits: true,
            assetSales: { where: { status: { not: "CANCELLED" } } },
          },
        },
        builtUnits: {
          where: { deletedAt: null },
          select: { status: true, saleId: true },
        },
      },
      orderBy: { name: "asc" },
    }),
  ]);

  // Revenue per project — batch query all sales for this company's projects
  const projectIds = projects.map((p) => p.id);
  const sales = projectIds.length > 0
    ? await prisma.assetSale.findMany({
        where: { projectId: { in: projectIds }, status: { not: "CANCELLED" } },
        select: { projectId: true, salePrice: true },
      })
    : [];
  const revenueByProject = new Map<string, Decimal>();
  for (const s of sales) {
    const key = s.projectId ?? "__standalone__";
    const prev = revenueByProject.get(key) ?? new Decimal(0);
    revenueByProject.set(key, prev.plus(new Decimal(s.salePrice)));
  }

  const projectSummaries: PortfolioProjectSummary[] = projects.map((p) => {
    const revenue = revenueByProject.get(p.id) ?? new Decimal(0);
    const cost = new Decimal(p.totalProjectCost ?? 0);
    const profit = revenue.minus(cost);
    // Margin: only meaningful when there's revenue. For projects with no sales
    // yet, show 0% (not -100%) to avoid alarming/meaningless negative margins.
    const marginPct = revenue.gt(0) ? profit.div(revenue).times(100) : new Decimal(0);
    const soldUnits = p.builtUnits.filter((u) => u.status === "SOLD").length;
    // AVAILABLE/HOLD but locked to an in-flight sale (saleId set, deposit not
    // yet taken) is not sellable — exclude it so this matches the sell wizard
    // and every other "available units" surface.
    const availableUnits = p.builtUnits.filter(
      (u) => (u.status === "AVAILABLE" || u.status === "HOLD") && u.saleId == null,
    ).length;
    return {
      id: p.id,
      name: p.name,
      status: p.status,
      totalBudget: new Decimal(p.totalBudget ?? 0),
      totalCost: cost,
      revenue,
      profit,
      marginPct,
      unitCount: p._count.builtUnits,
      soldUnits,
      availableUnits,
    };
  });

  // Sort by revenue descending — highest-revenue projects first
  projectSummaries.sort((a, b) => b.revenue.minus(a.revenue).toNumber());

  const totalRevenue = projectSummaries.reduce(
    (s, p) => s.plus(p.revenue),
    new Decimal(0),
  );
  const totalCost = projectSummaries.reduce(
    (s, p) => s.plus(p.totalCost),
    new Decimal(0),
  );
  const totalProfit = totalRevenue.minus(totalCost);
  // Average margin: only across projects that have revenue > 0
  const projectsWithRevenue = projectSummaries.filter((p) => p.revenue.gt(0));
  const avgMarginPct = projectsWithRevenue.length > 0
    ? projectsWithRevenue.reduce((s, p) => s.plus(p.marginPct), new Decimal(0)).div(projectsWithRevenue.length)
    : new Decimal(0);

  const totalUnits = projectSummaries.reduce((s, p) => s + p.unitCount, 0);
  const soldUnits = projectSummaries.reduce((s, p) => s + p.soldUnits, 0);
  const availableUnits = projectSummaries.reduce((s, p) => s + p.availableUnits, 0);
  const activeProjectCount = projectSummaries.filter(
    (p) => p.status === "PLANNED" || p.status === "ACTIVE",
  ).length;

  const totalPortfolioValue = inventoryValue.plus(unsoldAssets.total);

  return {
    inventoryValue,
    unsoldAssetValue: unsoldAssets.total,
    totalPortfolioValue,
    totalRevenue,
    totalCost,
    totalProfit,
    avgMarginPct,
    totalUnits,
    soldUnits,
    availableUnits,
    activeProjectCount,
    projects: projectSummaries,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// REAL ESTATE INVENTORY — the client's "real estate inventory dashboard"
// Shows: units sold/remaining/new additions per month, construction cost per
// project, land cost, total asset value, and available land parcels (whole).
// Two categories: "Whole" (plots sold as-is) + "Subdivided" (units on plots).
// ─────────────────────────────────────────────────────────────────────────────

export interface RealEstateProjectSummary {
  id: string;
  name: string;
  status: string;
  // Unit counts by status
  totalUnits: number;
  availableUnits: number;
  soldUnits: number;
  underConstructionUnits: number;
  reservedUnits: number;
  rentedUnits: number;
  // Unit counts by origin
  createdUnits: number;
  purchasedUnits: number;
  // Cost breakdown
  landCost: Decimal;
  constructionCost: Decimal; // materials + labour
  totalAssetValue: Decimal; // land + construction
  // Revenue from sold units + land
  revenue: Decimal;
  // Available land parcels (whole plots for sale) in this project
  availableParcels: number;
  parcelArea: Decimal;
}

export interface MonthlyAddition {
  month: string; // YYYY-MM
  created: number;
  purchased: number;
  total: number;
}

export interface RealEstateInventorySummary {
  // Summary counts
  totalUnits: number;
  availableUnits: number;
  soldUnits: number;
  underConstructionUnits: number;
  reservedUnits: number;
  rentedUnits: number;
  createdUnits: number;
  purchasedUnits: number;
  // Whole plots
  totalParcels: number;
  availableParcels: number;
  soldParcels: number;
  partitionedParcels: number;
  // Value
  totalAssetValue: Decimal;
  totalRevenue: Decimal;
  // Per-project breakdown
  projects: RealEstateProjectSummary[];
  // Monthly additions (last 12 months)
  monthlyAdditions: MonthlyAddition[];
}

export async function getRealEstateInventory(
  companyId: string,
): Promise<RealEstateInventorySummary> {
  // Fetch all projects for the company
  const projects = await prisma.project.findMany({
    where: { companyId, deletedAt: null },
    select: {
      id: true,
      name: true,
      status: true,
      totalProjectCost: true,
      totalSellableArea: true,
    },
    orderBy: { name: "asc" },
  });

  const projectIds = projects.map((p) => p.id);

  // Fetch all built units for these projects (non-deleted)
  const units = await prisma.builtUnit.findMany({
    where: { projectId: { in: projectIds }, deletedAt: null },
    select: {
      id: true,
      projectId: true,
      status: true,
      originType: true,
      productionCost: true,
      acquisitionCost: true,
      currentValuation: true,
      createdAt: true,
      purchaseDate: true,
    },
  });

  // Fetch all land parcels for these projects (non-deleted)
  const parcels = await prisma.landParcel.findMany({
    where: { projectId: { in: projectIds }, deletedAt: null },
    select: {
      id: true,
      projectId: true,
      status: true,
      acquisitionCost: true,
      area: true,
      saleId: true,
    },
  });

  // Fetch revenue from asset sales
  const sales = await prisma.assetSale.findMany({
    where: { companyId, status: { not: "CANCELLED" } },
    select: { salePrice: true },
  });
  const totalRevenue = sales.reduce((s, sale) => s.plus(new Decimal(sale.salePrice)), new Decimal(0));

  // ── Aggregate per project ──
  const projectSummaries: RealEstateProjectSummary[] = projects.map((project) => {
    const projectUnits = units.filter((u) => u.projectId === project.id);
    const projectParcels = parcels.filter((p) => p.projectId === project.id);

    // Land cost = Σ parcel acquisitionCost (parcel.projectId is authoritative —
    // subdivided purchases split cost across projects). PARTITIONED containers
    // and SOLD parcels are excluded (same rule as reallocateProjectCosts).
    const landCost = projectParcels
      .filter((p) => p.status !== "PARTITIONED" && p.status !== "SOLD")
      .reduce((s, l) => s.plus(new Decimal(l.acquisitionCost)), new Decimal(0));
    // constructionCost = totalProjectCost - landCost (totalProjectCost includes land + materials + labour)
    const constructionCost = new Decimal(project.totalProjectCost ?? 0).minus(landCost);
    const totalAssetValue = new Decimal(project.totalProjectCost ?? 0);

    const projectRevenue = sales
      .filter(() => true) // already filtered by company; per-project revenue needs sale.projectId
      .reduce((s, sale) => s.plus(new Decimal(sale.salePrice)), new Decimal(0));

    return {
      id: project.id,
      name: project.name,
      status: project.status,
      totalUnits: projectUnits.length,
      availableUnits: projectUnits.filter((u) => u.status === "AVAILABLE").length,
      soldUnits: projectUnits.filter((u) => u.status === "SOLD").length,
      underConstructionUnits: projectUnits.filter((u) => u.status === "UNDER_CONSTRUCTION").length,
      reservedUnits: projectUnits.filter((u) => u.status === "RESERVED").length,
      rentedUnits: projectUnits.filter((u) => u.status === "RENTED").length,
      createdUnits: projectUnits.filter((u) => u.originType === "CREATED").length,
      purchasedUnits: projectUnits.filter((u) => u.originType === "PURCHASED").length,
      landCost,
      constructionCost: constructionCost.lt(0) ? new Decimal(0) : constructionCost,
      totalAssetValue,
      revenue: projectRevenue,
      availableParcels: projectParcels.filter((p) => p.status === "AVAILABLE").length,
      parcelArea: projectParcels
        .filter((p) => p.status === "AVAILABLE")
        .reduce((s, p) => s.plus(new Decimal(p.area)), new Decimal(0)),
    };
  });

  // ── Monthly additions (last 12 months) ──
  const now = new Date();
  const monthlyMap = new Map<string, { created: number; purchased: number }>();
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    monthlyMap.set(key, { created: 0, purchased: 0 });
  }

  for (const unit of units) {
    const date = unit.originType === "PURCHASED" ? unit.purchaseDate : unit.createdAt;
    if (!date) continue;
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    const entry = monthlyMap.get(key);
    if (entry) {
      if (unit.originType === "PURCHASED") entry.purchased++;
      else entry.created++;
    }
  }

  const monthlyAdditions: MonthlyAddition[] = [...monthlyMap.entries()].map(([month, v]) => ({
    month,
    created: v.created,
    purchased: v.purchased,
    total: v.created + v.purchased,
  }));

  // ── Summary totals ──
  const totalUnits = units.length;
  const availableUnits = units.filter((u) => u.status === "AVAILABLE").length;
  const soldUnits = units.filter((u) => u.status === "SOLD").length;
  const underConstructionUnits = units.filter((u) => u.status === "UNDER_CONSTRUCTION").length;
  const reservedUnits = units.filter((u) => u.status === "RESERVED").length;
  const rentedUnits = units.filter((u) => u.status === "RENTED").length;
  const createdUnits = units.filter((u) => u.originType === "CREATED").length;
  const purchasedUnits = units.filter((u) => u.originType === "PURCHASED").length;

  const totalParcels = parcels.length;
  const availableParcels = parcels.filter((p) => p.status === "AVAILABLE").length;
  const soldParcels = parcels.filter((p) => p.status === "SOLD").length;
  const partitionedParcels = parcels.filter((p) => p.status === "PARTITIONED").length;

  const totalAssetValue = projectSummaries.reduce(
    (s, p) => s.plus(p.totalAssetValue),
    new Decimal(0),
  );

  return {
    totalUnits,
    availableUnits,
    soldUnits,
    underConstructionUnits,
    reservedUnits,
    rentedUnits,
    createdUnits,
    purchasedUnits,
    totalParcels,
    availableParcels,
    soldParcels,
    partitionedParcels,
    totalAssetValue,
    totalRevenue,
    projects: projectSummaries,
    monthlyAdditions,
  };
}
