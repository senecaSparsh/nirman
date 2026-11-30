"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus, Building2, ChevronRight, Trash2, UserPlus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Card, CardContent } from "@/components/ui/card";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { MemberScopeFields } from "@/components/settings/member-scope-fields";
import { draftForRole, scopePayload, type MemberScopeDraft } from "@/lib/member-scope";
import { ROLE_LIST, assignableRoles, canAssignRole, type Role } from "@/lib/roles";
import { displayEmail } from "@/lib/utils";
import { usePermissions } from "@/lib/permissions";
import { useConfirm } from "@/lib/use-confirm";
import { EmptyState } from "@/components/empty-state";
import { AddressSearchField } from "@/components/address-search-field";

export type CompanyRow = {
  id: string;
  name: string;
  code: string | null;
  gstin: string | null;
  pan: string | null;
  address: string | null;
  currency: string;
  businessType: string | null;
  parentCompanyId: string | null;
  parentName: string | null;
  memberCount: number;
  hasChildren: boolean;
  /** The viewer holds an active membership here — the switch API rejects
   *  non-members, so we only offer the button where it can succeed. */
  isMember: boolean;
};

type ScopeEntry = {
  scopeKind: string;
  departmentId: string | null;
  projectId: string | null;
  departmentName: string | null;
  departmentCode: string | null;
  projectName: string | null;
};

type MemberRow = {
  id: string;
  userId: string;
  role: string;
  scopeType: string | null;
  reportsToUserCompanyId: string | null;
  name: string;
  email: string;
  active: boolean;
  scopes: ScopeEntry[];
};

export function CompaniesManager({
  companies,
  canManage,
  actorRole,
}: {
  companies: CompanyRow[];
  canManage: boolean;
  actorRole: string;
}) {
  const router = useRouter();
  const [confirm, confirmDialog] = useConfirm();
  const { canManageUsers } = usePermissions();
  const canManageCompanies = canManage && canManageUsers();
  // Roles this actor can assign (hierarchical RBAC — only roles strictly
  // below the actor's tier). Used to filter the "Add member" + inline role
  // dropdowns so a Sub-Admin only sees SUPERVISOR/SALES/ACCOUNTANT.
  const assignable = assignableRoles(actorRole);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({
    name: "",
    code: "",
    businessType: "",
    modulePreset: "",
    parentCompanyId: "",
    currency: "INR",
    gstin: "",
    pan: "",
    address: "",
    lat: null as number | null,
    lng: null as number | null,
  });
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [members, setMembers] = useState<Record<string, MemberRow[]>>({});
  const [loadingMembers, setLoadingMembers] = useState<string | null>(null);
  const [addMemberEmail, setAddMemberEmail] = useState("");
  // Default to the first role the actor can assign (hierarchy-aware).
  const [addMemberRole, setAddMemberRole] = useState<Role>(assignable[0] ?? "PROJECT_MANAGER");
  const [addingMember, setAddingMember] = useState(false);
  const [addMemberScope, setAddMemberScope] = useState<MemberScopeDraft>({ scopeType: null, entries: [] });
  const addScope = draftForRole(addMemberRole, addMemberScope);
  const [scopeOptions, setScopeOptions] = useState<Record<string, { projects: { id: string; name: string }[]; departments: { id: string; code: string; name: string; active: boolean }[] }>>({});

  async function createCompany(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) return toast.error("Name is required");
    setSaving(true);
    try {
      const res = await fetch("/api/companies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name.trim(),
          code: form.code.trim() || null,
          businessType: form.businessType.trim() || null,
          modulePreset: form.modulePreset || null,
          parentCompanyId: form.parentCompanyId || null,
          currency: form.currency,
          gstin: form.gstin.trim() || null,
          pan: form.pan.trim() || null,
          address: form.address.trim() || null,
          lat: form.lat,
          lng: form.lng,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to create company");
      toast.success("Company created");
      setCreating(false);
      setForm({ name: "", code: "", businessType: "", modulePreset: "", parentCompanyId: "", currency: "INR", gstin: "", pan: "", address: "", lat: null, lng: null });
      router.refresh();
    } catch (err: unknown) {
      toast.error((err instanceof Error ? err.message : "Failed"));
    } finally {
      setSaving(false);
    }
  }

  async function loadMembers(companyId: string) {
    setLoadingMembers(companyId);
    try {
      const [res, optionsRes] = await Promise.all([
        fetch(`/api/companies/${companyId}/members`),
        fetch(`/api/companies/${companyId}/scope-options`),
      ]);
      const data = await res.json();
      if (res.ok) setMembers((m) => ({ ...m, [companyId]: data }));
      const options = optionsRes.ok ? await optionsRes.json() : null;
      if (options) setScopeOptions((o) => ({ ...o, [companyId]: options }));
    } finally {
      setLoadingMembers(null);
    }
  }

  async function toggleExpand(companyId: string) {
    if (expanded === companyId) {
      setExpanded(null);
      return;
    }
    setExpanded(companyId);
    if (!members[companyId]) await loadMembers(companyId);
  }

  async function addMember(companyId: string) {
    if (!addMemberEmail.trim()) return toast.error("Email is required");
    const payload = scopePayload(addScope);
    if (!payload) return toast.error("Choose the access scope first");
    setAddingMember(true);
    try {
      const res = await fetch(`/api/companies/${companyId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: addMemberEmail.trim(), role: addMemberRole, ...payload }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to add member");
      toast.success(data.updated ? "Already a member — role updated, scope unchanged" : "Member added");
      setAddMemberEmail("");
      setAddMemberScope({ scopeType: null, entries: [] });
      await loadMembers(companyId);
      router.refresh();
    } catch (err: unknown) {
      toast.error((err instanceof Error ? err.message : "Failed"));
    } finally {
      setAddingMember(false);
    }
  }

  async function changeMemberRole(companyId: string, memberId: string, role: string) {
    try {
      const res = await fetch(`/api/companies/${companyId}/members/${memberId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      });
      if (!res.ok) {
        const data = await res.json();
        toast.error(data.error ?? "Failed");
        return;
      }
      toast.success("Role updated");
      await loadMembers(companyId);
    } catch {
      toast.error("Network error");
    }
  }

  async function removeMember(companyId: string, memberId: string) {
    try {
      const res = await fetch(`/api/companies/${companyId}/members/${memberId}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json();
        toast.error(data.error ?? "Failed");
        return;
      }
      toast.success("Member removed");
      await loadMembers(companyId);
      router.refresh();
    } catch {
      toast.error("Network error");
    }
  }

  async function switchTo(companyId: string) {
    try {
      const res = await fetch("/api/companies/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companyId }),
      });
      if (res.ok) router.refresh();
    } catch {
      toast.error("Failed to switch");
    }
  }

  async function deleteCompany(company: CompanyRow) {
    const ok = await confirm({
      title: `Delete "${company.name}"?`,
      description: "This will soft-delete the company. Companies with child companies cannot be deleted — remove or re-parent children first.",
      confirmLabel: "Delete",
      variant: "destructive",
    });
    if (!ok) return;
    try {
      const res = await fetch(`/api/companies/${company.id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to delete company");
      toast.success("Company deleted");
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to delete company");
    }
  }

  // Build a tree: roots first, children indented under parents.
  const byParent = new Map<string | null, CompanyRow[]>();
  for (const c of companies) {
    const key = c.parentCompanyId;
    const arr = byParent.get(key) ?? [];
    arr.push(c);
    byParent.set(key, arr);
  }
  const roots = byParent.get(null) ?? [];
  const childrenOf = (id: string) => byParent.get(id) ?? [];

  function renderRow(c: CompanyRow, depth: number): React.ReactNode {
    return (
      <div key={c.id}>
        <div
          className="flex items-center gap-2 rounded-md px-2 py-2 hover:bg-muted/40"
          style={{ paddingLeft: `${depth * 16 + 8}px` }}
        >
          {/* The expander is the interactive region; action buttons are
              siblings — real <button>s nested in a role=button would be
              invisible to some AT and fire the expander on activation. */}
          <div
            role="button"
            tabIndex={0}
            aria-expanded={expanded === c.id}
            aria-label={`Toggle ${c.name}`}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2"
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleExpand(c.id); } }}
            onClick={() => toggleExpand(c.id)}
          >
            {c.hasChildren ? (
              <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${expanded === c.id ? "rotate-90" : ""}`} />
            ) : (
              <span className="w-3.5 shrink-0" />
            )}
            <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{c.name}</div>
              {c.businessType && <div className="truncate text-micro text-muted-foreground">{c.businessType}</div>}
            </div>
            <Badge variant="muted" className="shrink-0">{c.memberCount} member{c.memberCount !== 1 ? "s" : ""}</Badge>
            {c.hasChildren && <Badge variant="outline" className="shrink-0">parent</Badge>}
          </div>
          {c.isMember && (
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0"
              onClick={() => switchTo(c.id)}
            >
              Switch to
            </Button>
          )}
          {canManageCompanies && !c.hasChildren && (
            <Button
              variant="ghost"
              size="icon-sm"
              className="shrink-0 text-muted-foreground hover:text-danger"
              onClick={() => deleteCompany(c)}
              title="Delete company"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
        {expanded === c.id && (
          <div className="border-l border-border ml-4 pl-3 py-2 space-y-3" style={{ marginLeft: `${depth * 16 + 24}px` }}>
            {loadingMembers === c.id ? (
              <div className="text-caption text-muted-foreground px-2">Loading members…</div>
            ) : (
              <>
                <Table>
                  <THead>
                    <TR className="hover:bg-transparent">
                      <TH>Name</TH>
                      <TH>Email</TH>
                      <TH>Role</TH>
                      <TH>Scope</TH>
                      {canManageCompanies && <TH className="text-right">Actions</TH>}
                    </TR>
                  </THead>
                  <TBody>
                    {(members[c.id] ?? []).map((m) => {
                      const scopeLabel =
                        m.scopeType === "DEPARTMENT"
                          ? `Dept${m.scopes.length > 1 ? `s (${m.scopes.length})` : ""}`
                          : m.scopeType === "PROJECT"
                            ? `Site${m.scopes.length > 1 ? `s (${m.scopes.length})` : ""}`
                            : "Company-wide";
                      const scopeDetail =
                        m.scopeType === "DEPARTMENT"
                          ? m.scopes.map((s) => s.departmentCode ?? s.departmentName ?? "?").join(", ")
                          : m.scopeType === "PROJECT"
                            ? m.scopes.map((s) => s.projectName ?? "?").join(", ")
                            : null;
                      const reportsTo = m.reportsToUserCompanyId
                        ? (members[c.id] ?? []).find((x) => x.id === m.reportsToUserCompanyId)
                        : null;
                      return (
                        <TR key={m.id}>
                          <TD className="font-medium">{m.name}</TD>
                          <TD className="text-muted-foreground">{displayEmail(m.email) ?? "—"}</TD>
                          <TD>
                            {canManageCompanies && canAssignRole(actorRole, m.role) ? (
                              <Select
                                aria-label={`Role for ${m.name}`}
                                value={m.role}
                                onChange={(e) => changeMemberRole(c.id, m.id, e.target.value)}
                                className="h-8 w-32 text-caption"
                              >
                                {/* Show the member's current role + any role the
                                    actor can assign (hierarchy-filtered). */}
                                {[m.role, ...assignable]
                                  .filter((r, i, arr) => arr.indexOf(r) === i)
                                  .map((r) => {
                                    const def = ROLE_LIST.find((rl) => rl.key === r);
                                    return <option key={r} value={r}>{def?.label ?? r}</option>;
                                  })}
                              </Select>
                            ) : (
                              <Badge variant="outline">{m.role}</Badge>
                            )}
                          </TD>
                          <TD>
                            <div className="text-caption">
                              <span className="font-medium">{scopeLabel}</span>
                              {scopeDetail && (
                                <span className="block text-micro text-muted-foreground" title={scopeDetail}>
                                  {scopeDetail.length > 40 ? `${scopeDetail.slice(0, 40)}…` : scopeDetail}
                                </span>
                              )}
                              {reportsTo && (
                                <span className="block text-micro text-muted-foreground">
                                  reports to {reportsTo.name}
                                </span>
                              )}
                            </div>
                          </TD>
                          {canManageCompanies && (
                            <TD className="text-right">
                              <Button variant="ghost" size="icon-sm" onClick={() => removeMember(c.id, m.id)} title="Remove member">
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </TD>
                          )}
                        </TR>
                      );
                    })}
                    {(!members[c.id] || members[c.id]!.length === 0) && (
                      <TR><TD colSpan={5}><EmptyState icon={<Users />} title="No members yet" size="compact" /></TD></TR>
                    )}
                  </TBody>
                </Table>
                {canManageCompanies && (
                  <div className="flex flex-wrap items-end gap-2 rounded-md border border-dashed p-2">
                    <div className="space-y-1">
                      <Label className="text-micro">Email</Label>
                      <Input aria-label="Member Email"
                        type="email"
                        value={addMemberEmail}
                        onChange={(e) => setAddMemberEmail(e.target.value)}
                        placeholder="user@example.com"
                        className="h-8 w-48"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-micro">Role</Label>
                      <Select aria-label="Role" value={addMemberRole} onChange={(e) => setAddMemberRole(e.target.value as Role)} className="h-8 w-32">
                        {assignable.length === 0 ? (
                          <option value="" disabled>Your role cannot create accounts</option>
                        ) : (
                          assignable.map((r) => {
                            const def = ROLE_LIST.find((rl) => rl.key === r);
                            return <option key={r} value={r}>{def?.label ?? r}</option>;
                          })
                        )}
                      </Select>
                    </div>
                    <div className="basis-full">
                      <MemberScopeFields
                        scopeRole={addMemberRole}
                        value={addScope}
                        onChange={setAddMemberScope}
                        projects={scopeOptions[c.id]?.projects ?? []}
                        departments={scopeOptions[c.id]?.departments ?? []}
                      />
                    </div>
                    <Button size="sm" onClick={() => addMember(c.id)} disabled={addingMember || assignable.length === 0 || !scopePayload(addScope)}>
                      <UserPlus className="h-3.5 w-3.5" /> Add member
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {childrenOf(c.id).map((child) => renderRow(child, depth + 1))}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <span className="text-body text-muted-foreground">
          {companies.length} compan{companies.length !== 1 ? "ies" : "y"}
        </span>
        {canManageCompanies && (
          <Button onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" /> New Company
          </Button>
        )}
      </div>

      <Card>
        <CardContent className="p-2">
          {companies.length === 0 ? (
            <EmptyState icon={<Building2 />} title="No companies yet" />
          ) : (
            roots.map((c) => renderRow(c, 0))
          )}
        </CardContent>
      </Card>

      <Dialog
        open={creating}
        onOpenChange={setCreating}
        title="New Company"
        description="Add a parent or subsidiary entity in your company group."
      >
        <form onSubmit={createCompany} className="space-y-3">
          <div className="space-y-1.5">
            <Label>Name *</Label>
            <Input aria-label="Name" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} required />
          </div>
          <div className="space-y-1.5">
            <Label>Business Type</Label>
            <Input aria-label="Business type" value={form.businessType} onChange={(e) => setForm((f) => ({ ...f, businessType: e.target.value }))} placeholder="Rice Milling & Export, Real Estate…" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cc-module-preset">What will this company use Nirman for?</Label>
            <select
              id="cc-module-preset"
              aria-label="Module preset"
              value={form.modulePreset}
              onChange={(e) => setForm((f) => ({ ...f, modulePreset: e.target.value }))}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              <option value="">Everything — decide later</option>
              <option value="CONTRACTOR">Construction contracting — sites, labour, plant</option>
              <option value="DEVELOPER">Real-estate development — unit sales + construction</option>
              <option value="TRADER">Material trading — buy, stock, sell</option>
            </select>
            <p className="text-caption text-muted-foreground">Starts the company with only the modules that kind of business needs — sales, HR, vehicles and the rest stay hidden until the owner turns them on in Settings → Modules.</p>
          </div>
          <div className="space-y-1.5">
            <Label>Document Code</Label>
            <Input aria-label="Document Code" value={form.code} onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10) }))} placeholder="e.g. SRG → PO-SRG-260914-0001" />
            <p className="text-caption text-muted-foreground">Used in document numbers so each entity keeps its own series (needed for GST invoice continuity). Leave blank to share the global series.</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Parent Company</Label>
              <Select aria-label="Parent Company" value={form.parentCompanyId} onChange={(e) => setForm((f) => ({ ...f, parentCompanyId: e.target.value }))}>
                <option value="">None (top-level)</option>
                {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Currency</Label>
              <Select aria-label="Currency" value={form.currency} onChange={(e) => setForm((f) => ({ ...f, currency: e.target.value }))}>
                {["INR", "USD", "EUR", "GBP", "AED"].map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>GSTIN</Label>
              <Input aria-label="GSTIN" value={form.gstin} onChange={(e) => setForm((f) => ({ ...f, gstin: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label>PAN</Label>
              <Input aria-label="PAN" value={form.pan} onChange={(e) => setForm((f) => ({ ...f, pan: e.target.value }))} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label hint="Pick a suggestion or use GPS — verified addresses only">Address</Label>
            <AddressSearchField
              value={form.address}
              onPick={(s) => setForm((f) => ({ ...f, address: s.address, lat: s.lat, lng: s.lng }))}
              onClear={() => setForm((f) => ({ ...f, address: "", lat: null, lng: null }))}
              placeholder="Search registered office address…"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setCreating(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Creating…" : "Create"}</Button>
          </div>
        </form>
      </Dialog>
      {confirmDialog}
    </div>
  );
}