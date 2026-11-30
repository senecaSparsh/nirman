import { Suspense } from "react";
import { connection } from "next/server";
import { prisma } from "@nirman/db";
import { getCompany, getUserPermissions } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { NoAccess } from "@/components/no-access";
import { PageHeader } from "@/components/page-header";
import { PageLoading } from "@/components/page-loading";
import { AuditTrailView } from "./audit-view";

/**
 * /finance/audit — system-wide audit trail.
 * Server-side RBAC: requires PERM.AUDIT_VIEW — same gate as /api/audit and
 * the nav entry, so anyone the nav shows the link to can actually open it.
 * Fetches the user list for the filter dropdown and passes it to the client view.
 */
export default function AuditTrailPage() {
  return (
    <Suspense fallback={<PageLoading label="Loading audit trail…" variant="list" />}>
      <AuditTrailContent />
    </Suspense>
  );
}

async function AuditTrailContent() {
  await connection();
  const __effPerms = await getUserPermissions();
  const company = await getCompany();

  if (!__effPerms.includes(PERM.AUDIT_VIEW)) {
    return <NoAccess what="the audit trail" permission={PERM.AUDIT_VIEW} />;
  }

  // Fetch users for the filter dropdown
  const users = await prisma.user.findMany({
    take: 200,
    where: { memberships: { some: { companyId: company.id } }, isHidden: { not: true } },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });

  return (
    <>
      <PageHeader
        title="Audit Trail"
        description="System-wide activity log — every create, update, approve, and delete action across all modules, with user and timestamp."
      />
      <AuditTrailView users={users.map((u) => ({ id: u.id, name: u.name }))} />
    </>
  );
}
