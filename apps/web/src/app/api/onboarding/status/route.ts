import { NextRequest } from "next/server";
import { prisma } from "@nirman/db";
import { apiHandler, getCompany, json, requireUser } from "@/lib/server";

/**
 * GET /api/onboarding/status — the structured "what's left to set up"
 * checklist for a new/pilot company. Each item: { key, label, done, count,
 * href } — the UI renders them as a setup list; `complete` is true only
 * when every item is done.
 *
 * Ordered the way a pilot actually onboards: profile → structure → people
 * → masters → first transaction-ready state.
 */
export const GET = apiHandler(async (_req: NextRequest) => {
  await requireUser();
  const company = await getCompany();

  const [
    departments, locations, members, employees, materials, suppliers,
    customers, projects, glAccounts, users,
  ] = await Promise.all([
    prisma.department.count({ where: { companyId: company.id } }),
    prisma.stockLocation.count({ where: { companyId: company.id, deletedAt: null } }),
    prisma.userCompany.count({ where: { companyId: company.id } }),
    prisma.employee.count({ where: { companyId: company.id, deletedAt: null } }),
    prisma.material.count({ where: { companyId: company.id, deletedAt: null } }),
    prisma.supplier.count({ where: { companyId: company.id, deletedAt: null } }),
    prisma.customer.count({ where: { companyId: company.id } }),
    prisma.project.count({ where: { companyId: company.id, deletedAt: null } }),
    prisma.glAccount.count({ where: { companyId: company.id } }),
    prisma.user.count({ where: { memberships: { some: { companyId: company.id } } } }),
  ]);

  const profileDone = !!(company.name && company.gstin);

  const steps = [
    { key: "profile", label: "Company profile (name + GSTIN)", done: profileDone, count: null, href: "/settings" },
    { key: "books", label: "Books ready (chart of accounts)", done: glAccounts > 0, count: glAccounts, href: "/gl" },
    { key: "structure", label: "Departments + stock locations", done: departments > 0 && locations > 0, count: departments + locations, href: "/departments" },
    { key: "project", label: "First project created", done: projects > 0, count: projects, href: "/projects" },
    { key: "team", label: "Team invited", done: users > 1 || members > 1, count: members, href: "/settings" },
    { key: "people", label: "Employee roster", done: employees > 0, count: employees, href: "/hr" },
    { key: "materials", label: "Materials imported", done: materials > 0, count: materials, href: "/onboarding?import=items" },
    { key: "suppliers", label: "Suppliers imported", done: suppliers > 0, count: suppliers, href: "/onboarding?import=suppliers" },
    { key: "customers", label: "Customers imported", done: customers > 0, count: customers, href: "/onboarding?import=customers" },
  ];

  return json({
    complete: steps.every((s) => s.done),
    done: steps.filter((s) => s.done).length,
    total: steps.length,
    booksLockedUntil: company.glLockedUntil?.toISOString() ?? null,
    steps,
  });
});
