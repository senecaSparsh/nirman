import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { prisma } from "@nirman/db";
import { jsonBody, apiHandler, getCompany, json, requireEffectivePermission, scopeWhere } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { withSerializableTransaction } from "@nirman/services";

/**
 * GET /api/leads/dedup — find duplicate leads (same name + phone) in the
 * current company. Returns groups of duplicates so the UI can show them
 * for review before merging.
 *
 * The owner's ask: "जो नाम नंबर दोनों डुप्लीकेट है वो हटा दे" — remove leads
 * where both name AND phone are duplicate.
 */
export const GET = apiHandler(async () => {
  await requireEffectivePermission(PERM.SALES_VIEW);
  const company = await getCompany();

  // Find all non-deleted leads, group by (name, phone)
  const leads = await prisma.lead.findMany({
    where: { companyId: company.id, deletedAt: null, ...await scopeWhere("Lead", {}) },
    select: {
      id: true,
      name: true,
      phone: true,
      stage: true,
      priority: true,
      source: true,
      createdAt: true,
      lastContactAt: true,
      nextFollowUpAt: true,
      assignedTo: { select: { name: true } },
      _count: { select: { activities: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  // Group by normalized (name + phone) — phone reduces to last 10 digits so
  // "+91 98765 43210", "09876543210" and "9876543210" group together.
  const groups = new Map<string, typeof leads>();
  for (const lead of leads) {
    const phoneKey = lead.phone.replace(/\D/g, "").slice(-10);
    const nameKey = lead.name.trim().toLowerCase().replace(/\s+/g, " ");
    const key = `${nameKey}|${phoneKey}`;
    const arr = groups.get(key) ?? [];
    arr.push(lead);
    groups.set(key, arr);
  }

  // Only return groups with > 1 lead (duplicates)
  const duplicates = Array.from(groups.entries())
    .filter(([, arr]) => arr.length > 1)
    .map(([key, arr]) => ({
      key,
      leads: arr.map((l) => ({
        id: l.id,
        name: l.name,
        phone: l.phone,
        stage: l.stage,
        priority: l.priority,
        source: l.source,
        createdAt: l.createdAt.toISOString(),
        lastContactAt: l.lastContactAt?.toISOString() ?? null,
        nextFollowUpAt: l.nextFollowUpAt?.toISOString() ?? null,
        assignedToName: l.assignedTo?.name ?? null,
        activityCount: l._count.activities,
      })),
    }));

  return json({ duplicates, totalDuplicateLeads: duplicates.reduce((sum, g) => sum + g.leads.length, 0) });
});

/**
 * POST /api/leads/dedup — merge a group of duplicate leads into one.
 * Keeps the oldest lead (most activity), soft-deletes the rest, and
 * moves all activities from the deleted leads to the kept lead.
 *
 * Body: { keepId: string, deleteIds: string[] }
 */
export const POST = apiHandler(async (req: NextRequest) => {
  const _user = await requireEffectivePermission(PERM.SALES_MANAGE);
  const company = await getCompany();
  const body = await jsonBody(req);
  if (body instanceof Response) return body;
  const keepId: string = body.keepId;
  const deleteIds: string[] = body.deleteIds ?? [];

  if (!keepId || deleteIds.length === 0) {
    return json({ error: "keepId and deleteIds are required" }, { status: 400 });
  }

  // Verify all leads belong to this company
  const allIds = [keepId, ...deleteIds];
  const leads = await prisma.lead.findMany({
    where: { id: { in: allIds }, companyId: company.id, deletedAt: null, ...await scopeWhere("Lead", {}) },
    select: {
      id: true, stage: true, convertedCustomerId: true, activities: { select: { id: true } },
      email: true, interestedUnitId: true, interestedUnitType: true, budgetMin: true, budgetMax: true,
      notes: true, nextFollowUpAt: true, lastContactAt: true, assignedToId: true, priority: true, score: true, lostReason: true,
    },
  });

  if (leads.length !== allIds.length) {
    return json({ error: "Some leads not found" }, { status: 404 });
  }

  const keepLead = leads.find((l) => l.id === keepId);
  if (!keepLead) return json({ error: "Lead to keep not found" }, { status: 404 });

  const protectedDelete = leads.find(
    (l) => deleteIds.includes(l.id) && (l.stage === "BOOKED" || l.convertedCustomerId != null),
  );
  if (protectedDelete) {
    return json(
      { error: "A booked/converted lead can't be deleted — keep it and merge the others into it" },
      { status: 409 },
    );
  }

  const dupLeads = deleteIds
    .map((id) => leads.find((l) => l.id === id))
    .filter((l): l is (typeof leads)[number] => Boolean(l));

  // Merge scalars so nothing the dupes knew is lost: the furthest funnel
  // stage / highest priority / latest contact win; empty keeper fields get
  // backfilled; differing notes are concatenated (a note is someone's
  // memory of a call — deleting it silently is the worst merge outcome).
  const STAGE_RANK: Record<string, number> = { LOST: -1, NEW: 0, CONTACTED: 1, SITE_VISIT: 2, NEGOTIATION: 3, BOOKED: 4 };
  const PRIORITY_RANK: Record<string, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, HOT: 3 };
  const best = <T>(vals: T[], rank: (v: T) => number) => vals.reduce((a, b) => (rank(b) > rank(a) ? b : a));
  const mergedNotes = [keepLead.notes, ...dupLeads.map((d) => d.notes)]
    .filter((n): n is string => Boolean(n?.trim()))
    .filter((n, i, arr) => arr.indexOf(n) === i)
    .join("\n") || null;
  const followUps = [keepLead.nextFollowUpAt, ...dupLeads.map((d) => d.nextFollowUpAt)].filter((d): d is Date => Boolean(d));
  const contacts = [keepLead.lastContactAt, ...dupLeads.map((d) => d.lastContactAt)].filter((d): d is Date => Boolean(d));

  const keeperPatch = {
    stage: best([keepLead.stage, ...dupLeads.map((d) => d.stage)], (s) => STAGE_RANK[s] ?? 0) as typeof keepLead.stage,
    priority: best([keepLead.priority, ...dupLeads.map((d) => d.priority)], (p) => PRIORITY_RANK[p] ?? 0) as typeof keepLead.priority,
    score: Math.max(keepLead.score, ...dupLeads.map((d) => d.score)),
    email: keepLead.email ?? dupLeads.find((d) => d.email)?.email ?? null,
    interestedUnitId: keepLead.interestedUnitId ?? dupLeads.find((d) => d.interestedUnitId)?.interestedUnitId ?? null,
    interestedUnitType: keepLead.interestedUnitType ?? dupLeads.find((d) => d.interestedUnitType)?.interestedUnitType ?? null,
    budgetMin: keepLead.budgetMin ?? dupLeads.find((d) => d.budgetMin != null)?.budgetMin ?? null,
    budgetMax: keepLead.budgetMax ?? dupLeads.find((d) => d.budgetMax != null)?.budgetMax ?? null,
    assignedToId: keepLead.assignedToId ?? dupLeads.find((d) => d.assignedToId)?.assignedToId ?? null,
    lostReason: keepLead.lostReason ?? dupLeads.find((d) => d.lostReason)?.lostReason ?? null,
    notes: mergedNotes,
    nextFollowUpAt: followUps.length > 0 ? new Date(Math.min(...followUps.map((d) => d.getTime()))) : null,
    lastContactAt: contacts.length > 0 ? new Date(Math.max(...contacts.map((d) => d.getTime()))) : null,
  };

  await withSerializableTransaction(async (tx) => {
    await tx.lead.update({ where: { id: keepId }, data: keeperPatch });
    for (const dupLead of dupLeads) {
      // Re-parent activities to the kept lead
      await tx.leadActivity.updateMany({
        where: { leadId: dupLead.id },
        data: { leadId: keepId },
      });

      // Soft-delete the duplicate
      await tx.lead.update({
        where: { id: dupLead.id },
        data: { deletedAt: new Date() },
      });
    }
  });

  revalidatePath("/sales");
  revalidatePath("/m/customers");
    revalidatePath("/m/real-estate?tab=customers");
  return json({ keptId: keepId, deletedCount: deleteIds.length });
});
