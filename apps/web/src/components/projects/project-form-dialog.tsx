"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { FileText, ShieldCheck } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/components/field";
import { required, nonNegativeNumber, numberInRange } from "@/lib/validate";
import { useInlineValidation, type ValidationRules } from "@/lib/use-inline-validation";
import { cn } from "@/lib/utils";
import { INDIAN_STATES } from "@/lib/indian-states";

export type ProjectFormValues = {
  name: string;
  type: "RESIDENTIAL" | "COMMERCIAL" | "WAREHOUSE" | "MALL" | "LAND" | "OTHER";
  status: "PLANNED" | "ACTIVE" | "COMPLETED" | "ON_HOLD";
  address?: string | null;
  state?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  totalBudget?: number | null;
  totalSellableArea?: number | null;
  description?: string | null;
  // Agreement to Sell (ATS) — registry substitute
  isATS?: boolean;
  atsRegistrationAmount?: number | null;
  atsExpectedRegistryDate?: string | null;
  // Registry number — captured when ATS = No (registry is done)
  registryNo?: string | null;
  // ── RERA registration ──
  reraNumber?: string | null;
  reraRegistrationDate?: string | null;
  reraValidityDate?: string | null;
  reraWebsiteUrl?: string | null;
  // ── RERA escrow (70% designated account) ──
  escrowBankName?: string | null;
  escrowAccountNo?: string | null;
  // ── BOCW cess (welfare board) ──
  bocwCessRate?: number | null;
  bocwCessRegNo?: string | null;
  // ── LCI threshold override ──
  lciThreshold?: number | null;
};

const TYPE_LABELS: Record<ProjectFormValues["type"], string> = {
  RESIDENTIAL: "Residential",
  COMMERCIAL: "Commercial",
  WAREHOUSE: "Warehouse",
  MALL: "Mall / Retail",
  LAND: "Land Development",
  OTHER: "Other",
};

const STATUS_LABELS: Record<ProjectFormValues["status"], string> = {
  PLANNED: "Planned",
  ACTIVE: "Active",
  COMPLETED: "Completed",
  ON_HOLD: "On Hold",
};

export function ProjectFormDialog({
  open,
  onOpenChange,
  initial,
  projectId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial?: Partial<ProjectFormValues>;
  projectId?: string;
  onCreated?: (entity: { id: string; label?: string }) => void;
}) {
  const router = useRouter();
  const isEdit = Boolean(projectId);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<ProjectFormValues>({
    name: initial?.name ?? "",
    type: initial?.type ?? "RESIDENTIAL",
    status: initial?.status ?? "PLANNED",
    address: initial?.address ?? "",
    state: initial?.state ?? "",
    startDate: initial?.startDate ?? "",
    endDate: initial?.endDate ?? "",
    totalBudget: initial?.totalBudget ?? undefined,
    totalSellableArea: initial?.totalSellableArea ?? undefined,
    description: initial?.description ?? "",
    isATS: initial?.isATS ?? false,
    atsRegistrationAmount: initial?.atsRegistrationAmount ?? undefined,
    atsExpectedRegistryDate: initial?.atsExpectedRegistryDate ?? "",
    registryNo: initial?.registryNo ?? "",
    reraNumber: initial?.reraNumber ?? "",
    reraRegistrationDate: initial?.reraRegistrationDate ?? "",
    reraValidityDate: initial?.reraValidityDate ?? "",
    reraWebsiteUrl: initial?.reraWebsiteUrl ?? "",
    escrowBankName: initial?.escrowBankName ?? "",
    escrowAccountNo: initial?.escrowAccountNo ?? "",
    bocwCessRate: initial?.bocwCessRate ?? undefined,
    bocwCessRegNo: initial?.bocwCessRegNo ?? "",
    lciThreshold: initial?.lciThreshold ?? undefined,
  });

  function set<K extends keyof ProjectFormValues>(key: K, value: ProjectFormValues[K]) {
    setForm((f) => ({ ...f, [key]: value }));
    clearError(key);
  }

  // ── Inline validation ──────────────────────────────────────────
  // Validates on blur and shows red error text under the field instantly.
  const validationRules: ValidationRules<ProjectFormValues> = {
    name: (v) => required(v as string, "Project name"),
    totalBudget: (v) => nonNegativeNumber((v ?? "") as string | number, "Total Budget"),
    totalSellableArea: (v) => nonNegativeNumber((v ?? "") as string | number, "Sellable Area"),
    lciThreshold: (v) => numberInRange((v ?? "") as string | number, 0, 100, "LCI Threshold"),
    atsRegistrationAmount: (v) => nonNegativeNumber((v ?? "") as string | number, "Registration Amount"),
  };
  const { errors, onBlur, validateAll, clearError, clearAll } = useInlineValidation<ProjectFormValues>(validationRules);

  // Reset validation errors when the dialog opens fresh.
  useEffect(() => {
    if (!open) return;
    clearAll();
  }, [open, clearAll]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!validateAll(form)) {
      toast.error("Please fix the errors in the form");
      return;
    }
    setSaving(true);
    try {
      const url = projectId ? `/api/projects/${projectId}` : "/api/projects";
      const method = projectId ? "PATCH" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to save project");
      if (isEdit) {
        toast.success("Project updated");
      } else if (onCreated) {
        toast.success("Project created");
      } else {
        const newProjectId = data.id ?? "";
        toast.success("Project created", {
          description: "Add built units (flats, shops, plots) to start tracking inventory.",
          action: {
            label: "Add Units",
            onClick: () => router.push(`/projects/${newProjectId}`),
          },
        });
      }
      onOpenChange(false);
      if (!isEdit && onCreated) {
        onCreated({ id: data.id, label: data.name });
      } else {
        router.refresh();
      }
    } catch (err: unknown) {
      toast.error((err instanceof Error ? err.message : "Something went wrong"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={isEdit ? "Edit Project" : "New Project"}
      description={isEdit ? "Update project details." : "Create a new construction or development project (site)."}
      className="max-w-xl"
    >
      <form onSubmit={onSubmit} className="space-y-3">
        <Field label="Project Name" required error={errors.name}>
          <Input
            id="p-name"
            value={form.name}
            onChange={(e) => set("name", e.target.value)}
            onBlur={() => onBlur("name", form)}
            aria-invalid={!!errors.name}
            placeholder="e.g. Apex Center — Tower One"
            required
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Type">
            <Select id="p-type" value={form.type} onChange={(e) => set("type", e.target.value as ProjectFormValues["type"])}>
              {(Object.keys(TYPE_LABELS) as ProjectFormValues["type"][]).map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Status">
            <Select id="p-status" value={form.status} onChange={(e) => set("status", e.target.value as ProjectFormValues["status"])}>
              {(Object.keys(STATUS_LABELS) as ProjectFormValues["status"][]).map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <Field label="Address">
          <Input id="p-address" value={form.address ?? ""} onChange={(e) => set("address", e.target.value)} placeholder="Site address — plot no, area, city, PIN" />
        </Field>

        <Field label="State (place of supply)">
          <Select id="p-state" value={form.state ?? ""} onChange={(e) => set("state", e.target.value || null)}>
            <option value="">— pick state —</option>
            {INDIAN_STATES.map((s) => (
              <option key={s.code} value={s.code}>{s.name}</option>
            ))}
          </Select>
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Start Date">
            <Input id="p-start" type="date" value={form.startDate ?? ""} onChange={(e) => set("startDate", e.target.value)} />
          </Field>
          <Field label="End Date">
            <Input id="p-end" type="date" value={form.endDate ?? ""} onChange={(e) => set("endDate", e.target.value)} />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Total Budget (₹)" error={errors.totalBudget}>
            <Input
              id="p-budget"
              type="number"
              min={0}
              value={form.totalBudget ?? ""}
              onChange={(e) => set("totalBudget", e.target.value === "" ? undefined : Number(e.target.value))}
              onBlur={() => onBlur("totalBudget", form)}
              aria-invalid={!!errors.totalBudget}
              placeholder="0"
            />
          </Field>
          <Field label="Sellable Area (sq.ft)" error={errors.totalSellableArea}>
            <Input
              id="p-area"
              type="number"
              min={0}
              step="any"
              value={form.totalSellableArea ?? ""}
              onChange={(e) => set("totalSellableArea", e.target.value === "" ? undefined : Number(e.target.value))}
              onBlur={() => onBlur("totalSellableArea", form)}
              aria-invalid={!!errors.totalSellableArea}
              placeholder="0"
            />
          </Field>
        </div>

        <Field label="Description">
          <Textarea id="p-desc" value={form.description ?? ""} onChange={(e) => set("description", e.target.value)} rows={3} placeholder="Optional notes" />
        </Field>

        <Field label="LCI Threshold (%) — optional" error={errors.lciThreshold}>
          <Input
            id="p-lci"
            type="number"
            min={0}
            max={100}
            step="any"
            value={form.lciThreshold ?? ""}
            onChange={(e) => set("lciThreshold", e.target.value === "" ? undefined : Number(e.target.value))}
            onBlur={() => onBlur("lciThreshold", form)}
            aria-invalid={!!errors.lciThreshold}
            placeholder="Company default"
          />
          <p className="text-caption text-muted-foreground">
            Per-project LCI (Low-Cost Item) threshold override. Items below this % of project budget are auto-procured without PO. Leave blank to use company default.
          </p>
        </Field>

        {/* ── RERA Registration ── */}
        <div className="rounded-md border border-border p-3 space-y-3">
          <div className="flex items-start gap-2">
            <ShieldCheck className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-body font-semibold">RERA Registration</div>
              <div className="text-caption text-muted-foreground">
                Mandatory for projects &gt; 500 sqm or &gt; 8 units. Without RERA, the project cannot legally be marketed or sold.
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="RERA Number">
              <Input
                id="p-rera-no"
                value={form.reraNumber ?? ""}
                onChange={(e) => set("reraNumber", e.target.value)}
                placeholder="e.g. P1234567890"
              />
            </Field>
            <Field label="Registration Date">
              <Input
                id="p-rera-date"
                type="date"
                value={form.reraRegistrationDate ?? ""}
                onChange={(e) => set("reraRegistrationDate", e.target.value)}
              />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Validity Date">
              <Input
                id="p-rera-valid"
                type="date"
                value={form.reraValidityDate ?? ""}
                onChange={(e) => set("reraValidityDate", e.target.value)}
              />
            </Field>
            <Field label="RERA Website URL">
              <Input
                id="p-rera-url"
                value={form.reraWebsiteUrl ?? ""}
                onChange={(e) => set("reraWebsiteUrl", e.target.value)}
                placeholder="https://maharera.maharashtra.gov.in/..."
              />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Escrow Bank" hint="Designated RERA account — 70% of buyer collections must sit here">
              <Input
                id="p-escrow-bank"
                value={form.escrowBankName ?? ""}
                onChange={(e) => set("escrowBankName", e.target.value)}
                placeholder="e.g. State Bank of India"
              />
            </Field>
            <Field label="Escrow Account No." hint="Separate account per RERA Section 4(2)(l)(D)">
              <Input
                id="p-escrow-acct"
                value={form.escrowAccountNo ?? ""}
                onChange={(e) => set("escrowAccountNo", e.target.value)}
                placeholder="Account number"
              />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="BOCW cess rate (%)" hint="State welfare board — 1–2% of construction cost (BOCW Cess Act 1996)">
              <Input
                id="p-bocw-rate"
                type="number"
                min="0"
                max="2"
                step="0.01"
                value={form.bocwCessRate ?? ""}
                onChange={(e) => set("bocwCessRate", e.target.value === "" ? null : Number(e.target.value))}
                placeholder="e.g. 1"
              />
            </Field>
            <Field label="BOCW registration no." hint="Welfare-board registration for this site">
              <Input
                id="p-bocw-reg"
                value={form.bocwCessRegNo ?? ""}
                onChange={(e) => set("bocwCessRegNo", e.target.value)}
                placeholder="Registration number"
              />
            </Field>
          </div>
        </div>

        {/* ── Agreement to Sell (ATS) — registry substitute ── */}
        {!isEdit && (
          <div className="rounded-md border border-border p-3 space-y-3">
            <div className="flex items-start gap-2">
              <FileText className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="text-body font-semibold">Agreement to Sell (ATS)</div>
                <div className="text-caption text-muted-foreground">
                  If the land registry isn&apos;t possible yet (e.g. registry window closed, pending conversion), record an ATS instead — a legal substitute where the registration amount is paid now but the full registry happens later.
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => set("isATS", false)}
                className={cn(
                  "rounded-md border p-2 text-center transition-colors",
                  !form.isATS ? "border-brand bg-brand/5" : "border-border hover:border-border-strong",
                )}
              >
                <div className="text-caption font-medium">No ATS</div>
                <div className="text-caption text-muted-foreground">Registry done or pending</div>
              </button>
              <button
                type="button"
                onClick={() => set("isATS", true)}
                className={cn(
                  "rounded-md border p-2 text-center transition-colors",
                  form.isATS ? "border-brand bg-brand/5" : "border-border hover:border-border-strong",
                )}
              >
                <div className="text-caption font-medium">Yes, ATS</div>
                <div className="text-caption text-muted-foreground">Amount paid, registry deferred</div>
              </button>
            </div>
            {form.isATS && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <Field label="Registration Amount (₹)" error={errors.atsRegistrationAmount}>
                  <Input
                    id="p-ats-amt"
                    type="number"
                    min={0}
                    value={form.atsRegistrationAmount ?? ""}
                    onChange={(e) => set("atsRegistrationAmount", e.target.value === "" ? undefined : Number(e.target.value))}
                    onBlur={() => onBlur("atsRegistrationAmount", form)}
                    aria-invalid={!!errors.atsRegistrationAmount}
                    placeholder="e.g. 500000"
                  />
                </Field>
                <Field label="Expected Registry Date">
                  <Input
                    id="p-ats-date"
                    type="date"
                    value={form.atsExpectedRegistryDate ?? ""}
                    onChange={(e) => set("atsExpectedRegistryDate", e.target.value || undefined)}
                  />
                </Field>
              </div>
            )}
            {!form.isATS && (
              <Field label="Registry / Sale Deed No." className="pt-1">
                <Input
                  id="p-reg-no"
                  value={form.registryNo ?? ""}
                  onChange={(e) => set("registryNo", e.target.value || undefined)}
                  placeholder="e.g. SR-1234/2025"
                />
                <p className="text-caption text-muted-foreground">
                  Enter the sale deed / registry number for the land on which this project is built.
                </p>
              </Field>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Saving…" : isEdit ? "Save Changes" : "Create Project"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}