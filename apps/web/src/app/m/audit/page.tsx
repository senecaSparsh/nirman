import { Suspense } from "react";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { prisma } from "@nirman/db";
import { ScrollText } from "lucide-react";
import { getCompany, getEffectivePermissions } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { formatDate } from "@/lib/utils";
import { MobileEmptyState } from "@/components/mobile/v2/primitives";
import { MobileSkeletonList } from "@/components/mobile/mobile-skeleton";

/**
 * /m/audit — the audit trail on phones. Desktop /finance/audit resolves here;
 * before this page existed a mobile finance user tapping the trail silently
 * landed on /m/home. Same PERM.AUDIT_VIEW gate as the API and desktop page.
 * Read-only list: who did what to which entity, newest first.
 */
export default function MobileAuditPage() {
  return (
    <Suspense fallback={<MobileSkeletonList />}>
      <MobileAuditContent />
    </Suspense>
  );
}

async function MobileAuditContent() {
  await connection();
  const __effPerms = await getEffectivePermissions();
  if (!__effPerms.includes(PERM.AUDIT_VIEW)) notFound();
  const company = await getCompany();

  const entries = await prisma.auditLog.findMany({
    where: { companyId: company.id },
    orderBy: { timestamp: "desc" },
    take: 200,
    include: {
      user: { select: { id: true, name: true } },
      onBehalfOf: { select: { id: true, name: true } },
    },
  }).catch(() => []);

  if (entries.length === 0) {
    return <MobileEmptyState icon={ScrollText} title="No audit entries yet" hint="Approvals, edits and deletes are logged here as they happen" />;
  }

  const days = new Set<string>();
  const rows = entries.map((e) => {
    const day = e.timestamp.toDateString();
    const showDay = !days.has(day);
    days.add(day);
    return { e, showDay };
  });

  return (
    <div className="flex flex-col gap-1 pb-6">
      {rows.map(({ e, showDay }) => {
        return (
          <div key={e.id}>
            {showDay ? (
              <p className="text-m-caption font-bold uppercase tracking-wide mt-3 mb-1 px-1" style={{ color: "var(--color-ink-500)" }}>
                {formatDate(e.timestamp)}
              </p>
            ) : null}
            <div
              className="rounded-[0.625rem] border px-3 py-2"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
            >
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-m-body font-semibold truncate" style={{ color: "var(--color-ink-950)" }}>
                  {e.action}
                </p>
                <span className="text-m-caption shrink-0" style={{ color: "var(--color-ink-500)" }}>
                  {e.timestamp.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
                </span>
              </div>
              <p className="text-m-caption truncate" style={{ color: "var(--color-ink-600)" }}>
                {e.entityType} · {e.entityId.slice(-8)}
              </p>
              <p className="text-m-caption truncate" style={{ color: "var(--color-ink-500)" }}>
                {e.user?.name ?? "System"}
                {e.onBehalfOf ? ` (for ${e.onBehalfOf.name})` : ""}
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
