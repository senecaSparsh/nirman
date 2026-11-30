import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { prisma } from "@nirman/db";
import { approvePurchaseOrder, approveGatePass, approveRequisition, canAutoApprove, canSelfApprovePurchaseOrder, canWaiveSelfApproval } from "@nirman/services";
import { apiHandler, getCompany, getPermissionsForProject, json, requireUser, scopeWhere, getActingRole, getActingRoleForProject, getPoApprovalRole,} from "@/lib/server";
import { PERM } from "@/lib/roles";
import { companyRequisitionFilter, notCreatedBy, notSubmittedBy } from "@/lib/approval-queue";
import { z } from "zod";

/**
 * POST /api/approvals/batch
 * Body: { items: [{ type: "po" | "requisition" | "gatePass", id: string }] }
 *
 * Batch-approves multiple items. Returns per-item results.
 * If some items fail (e.g. already approved, permission error), the rest
 * still succeed — partial success is reported.
 *
 * Optimization: pre-fetch all candidate IDs in bulk (one query per type)
 * instead of N+1 individual findFirst calls inside the loop.
 */
const batchSchema = z.object({
  items: z.array(
    z.object({
      type: z.enum(["po", "requisition", "gatePass"]),
      id: z.string().min(1),
    }),
  ).min(1).max(50),
});

export const POST = apiHandler(async (req: NextRequest) => {
  const user = await requireUser();
  const company = await getCompany();

  const body = await req.json();
  const parsed = batchSchema.safeParse(body);
  if (!parsed.success) {
    return json({ error: "Invalid request", details: parsed.error.flatten() }, { status: 400 });
  }

  // Each type mirrors its service-layer self-approval rule (POs and indents: owner only).
  const selfActing = await getActingRole();
  const poSelf = canSelfApprovePurchaseOrder(selfActing) ? {} : notCreatedBy(user.id);
  const reqSelf = canWaiveSelfApproval(selfActing) ? {} : notSubmittedBy(user.id);
  const gpSelf = canAutoApprove(selfActing) ? {} : notCreatedBy(user.id);

  // ── Partition items by type ───────────────────────────────────────
  const poIds: string[] = [];
  const reqIds: string[] = [];
  const gpIds: string[] = [];
  for (const item of parsed.data.items) {
    if (item.type === "po") poIds.push(item.id);
    else if (item.type === "requisition") reqIds.push(item.id);
    else if (item.type === "gatePass") gpIds.push(item.id);
  }

  // ── Bulk-fetch valid candidates (one query per type, not N+1) ─────
  const reqScope = await scopeWhere("MaterialRequisition", {});
  const gpScope = await scopeWhere("GatePass", {});
  const poScope = await scopeWhere("PurchaseOrder", {});
  const [validPos, validReqs, validGps] = await Promise.all([
    // Fetch candidates regardless of global perm — the scoped-role lift on
    // the item's project may grant authority that the global check misses.
    poIds.length > 0
      ? prisma.purchaseOrder.findMany({
          where: { id: { in: poIds }, companyId: company.id, status: "DRAFT", ...poSelf, ...poScope },
          select: { id: true, projectId: true },
        })
      : Promise.resolve([]),
    reqIds.length > 0
      ? prisma.materialRequisition.findMany({
          where: { id: { in: reqIds }, ...companyRequisitionFilter(company.id), status: "SUBMITTED", ...reqSelf, ...reqScope },
          select: { id: true, projectId: true },
        })
      : Promise.resolve([]),
    gpIds.length > 0
      ? prisma.gatePass.findMany({
          where: { id: { in: gpIds }, companyId: company.id, status: "PENDING", ...gpSelf, ...gpScope },
          select: { id: true, projectId: true },
        })
      : Promise.resolve([]),
  ]);

  const validPoIds = new Map(validPos.map((p) => [p.id, p.projectId]));
  const validReqIds = new Map(validReqs.map((r) => [r.id, r.projectId]));
  const validGpIds = new Map(validGps.map((g) => [g.id, g.projectId]));

  // ── Process each item ─────────────────────────────────────────────
  const results: Array<{
    type: string;
    id: string;
    success: boolean;
    error?: string;
  }> = [];

  for (const item of parsed.data.items) {
    try {
      if (item.type === "po") {
        const poProjectId = validPoIds.get(item.id);
        // A scoped-PM on this PO's project carries PO_APPROVE locally — global
        // perm alone would hide the scoped hat.
        const poAllowed = (await getPermissionsForProject(poProjectId ?? null)).includes(PERM.PO_APPROVE);
        if (!poAllowed) {
          results.push({ type: item.type, id: item.id, success: false, error: "No permission to approve POs" });
          continue;
        }
        if (!validPoIds.has(item.id)) {
          results.push({ type: item.type, id: item.id, success: false, error: "PO not found, not in DRAFT status, or you cannot approve your own PO" });
          continue;
        }
        await approvePurchaseOrder(item.id, await getPoApprovalRole(poProjectId ?? null), user.id, undefined, true);
        results.push({ type: item.type, id: item.id, success: true });
      } else if (item.type === "requisition") {
        const reqProjectId = validReqIds.get(item.id);
        const reqRole = (await getActingRoleForProject(reqProjectId ?? null)) ?? (await getActingRole());
        const reqAllowed = (await getPermissionsForProject(reqProjectId ?? null)).includes(PERM.REQUISITION_APPROVE);
        if (!reqAllowed) {
          results.push({ type: item.type, id: item.id, success: false, error: "No permission to approve indents" });
          continue;
        }
        if (!validReqIds.has(item.id)) {
          results.push({ type: item.type, id: item.id, success: false, error: "Indent not found, not submitted, or you cannot approve your own indent" });
          continue;
        }
        await approveRequisition(item.id, user.id, undefined, reqRole);
        results.push({ type: item.type, id: item.id, success: true });
      } else if (item.type === "gatePass") {
        const gpProjectId = validGpIds.get(item.id);
        const gpRole = (await getActingRoleForProject(gpProjectId ?? null)) ?? (await getActingRole());
        const gpAllowed = (await getPermissionsForProject(gpProjectId ?? null)).includes(PERM.GATE_PASS_APPROVE);
        if (!gpAllowed) {
          results.push({ type: item.type, id: item.id, success: false, error: "No permission to approve gate passes" });
          continue;
        }
        if (!validGpIds.has(item.id)) {
          results.push({ type: item.type, id: item.id, success: false, error: "Gate pass not found, not pending, or you cannot approve your own gate pass" });
          continue;
        }
        const approved = await approveGatePass(item.id, user.id, undefined, gpRole);
        // Approval succeeded but the linked transaction may have failed to
        // auto-execute (e.g. insufficient stock) — surface that to the
        // approver instead of silently leaving a PENDING issue.
        results.push({
          type: item.type,
          id: item.id,
          success: true,
          ...(approved?.executionError ? { warning: approved.executionError } : {}),
        });
      }
    } catch (err) {
      results.push({
        type: item.type,
        id: item.id,
        success: false,
        error: err instanceof Error ? err.message : "Unknown error",
      });
    }
  }

  // ── Revalidate all affected pages ─────────────────────────────────
  const anyPo = results.some((r) => r.type === "po" && r.success);
  const anyReq = results.some((r) => r.type === "requisition" && r.success);
  const anyGp = results.some((r) => r.type === "gatePass" && r.success);

  revalidatePath("/approvals");
    revalidatePath("/m/approvals");
  if (anyPo) {
    revalidatePath("/procurement");
    revalidatePath("/m/procurement");
  }
  if (anyReq) {
    revalidatePath("/requisitions");
    revalidatePath("/m/procurement");
  }
  if (anyGp) {
    revalidatePath("/gate-passes");
    revalidatePath("/m/gate-pass");
  }

  const succeeded = results.filter((r) => r.success).length;
  const failed = results.length - succeeded;

  return json({
    results,
    summary: { total: results.length, succeeded, failed },
  });
});
