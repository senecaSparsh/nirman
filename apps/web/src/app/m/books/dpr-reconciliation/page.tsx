import { connection } from "next/server";
import { getUserPermissions } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { NoAccess } from "@/components/no-access";
import { ViewLoader } from "./view-loader";

export const metadata = { title: "DPR-Finance Reconciliation · Nirman" };

/**
 * /m/books/dpr-reconciliation — the finance review queue comparing
 * DPR-recorded costs against GL-posted costs. Desktop has it at
 * /finance/dpr-reconciliation; this is the same queue over the same API,
 * rendered as field-legible cards so cost-posting review doesn't chain
 * a finance lead to their desk.
 */
export default async function MobileDprReconciliationPage() {
  await connection();
  const perms = await getUserPermissions();
  if (!perms.includes(PERM.FINANCE_VIEW)) {
    return <NoAccess what="the DPR-Finance reconciliation" permission={PERM.FINANCE_VIEW} />;
  }
  return <ViewLoader />;
}
