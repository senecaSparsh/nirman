import { getUserPermissions } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { PageHeader } from "@/components/page-header";
import { NoAccess } from "@/components/no-access";
import { OnboardingView } from "@/components/onboarding/onboarding-view";
import { IMPORT_ENTITIES, type ImportEntity } from "@/lib/import-sheet";

export const metadata = { title: "Set up · Nirman" };

const NEEDS: Record<ImportEntity, string> = {
  items: PERM.INVENTORY_MANAGE,
  suppliers: PERM.PROCUREMENT_MANAGE,
  customers: PERM.SALES_MANAGE,
};

export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ import?: string }> }) {
  const { import: tab } = await searchParams;
  const perms = await getUserPermissions();
  const entities = Object.keys(IMPORT_ENTITIES) as ImportEntity[];
  const allowed = Object.fromEntries(entities.map((e) => [e, perms.includes("*") || perms.includes(NEEDS[e])])) as Record<ImportEntity, boolean>;
  const initial = entities.find((e) => e === tab && allowed[e]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Set up your company"
        description="Add your starting lists in one place. Paste from Excel or upload a CSV. Nothing is saved until you press Import, and anything already in your list is skipped."
      />
      {entities.some((e) => allowed[e]) ? (
        <OnboardingView allowed={allowed} initial={initial} />
      ) : (
        <NoAccess what="company setup" permission="inventory, procurement or sales management" />
      )}
    </div>
  );
}
