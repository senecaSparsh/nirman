import { isValidGstin } from "@/lib/validate";

/**
 * Import engine for master lists (items, suppliers, customers).
 *
 * Pure and client-safe. The onboarding panel uses it to turn a paste or a CSV
 * into rows; the bulk PUT routes use the same duplicate and unit rules, so the
 * preview and the server agree on what a row means.
 */

export type ImportEntity = "items" | "suppliers" | "customers";
type FieldKind = "text" | "name" | "phone" | "email" | "gstin" | "pan" | "number" | "unit";
export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  synonyms: string[];
}
type Rec = Record<string, string | number | undefined>;

const PHONE_SYN = ["phone", "mobile", "mobile no", "phone no", "contact", "contact no", "contact number", "mob"];
const EMAIL_SYN = ["email", "e mail", "mail", "email id"];
const GSTIN_SYN = ["gstin", "gst", "gst no", "gst number", "gstin no"];
const ADDRESS_SYN = ["address", "location", "city", "place"];

export const IMPORT_ENTITIES: Record<ImportEntity, { label: string; noun: string; endpoint: string; fields: FieldDef[] }> = {
  items: {
    label: "Items & materials",
    noun: "item",
    endpoint: "/api/materials",
    fields: [
      { key: "name", label: "Item name", kind: "name", required: true, synonyms: ["name", "item", "item name", "material", "material name", "description", "particulars", "goods", "product"] },
      { key: "code", label: "Item code", kind: "text", synonyms: ["code", "item code", "material code", "sku", "part no", "part number", "product code"] },
      { key: "categoryName", label: "Category", kind: "text", synonyms: ["category", "category name", "group", "item group", "type", "class"] },
      { key: "unit", label: "Unit", kind: "unit", synonyms: ["unit", "uom", "units", "unit of measure", "measure"] },
      { key: "hsnCode", label: "HSN code", kind: "text", synonyms: ["hsn", "hsn code", "hsn no", "hsn sac", "sac"] },
      { key: "gstRate", label: "GST %", kind: "number", synonyms: ["gst", "gst %", "gst rate", "gst percent", "tax", "tax %"] },
      { key: "standardCost", label: "Rate", kind: "number", synonyms: ["rate", "price", "cost", "standard cost", "purchase rate", "unit rate", "rate per unit"] },
      { key: "reorderPoint", label: "Reorder level", kind: "number", synonyms: ["reorder", "reorder level", "reorder point", "min stock", "minimum", "minimum qty", "min qty"] },
    ],
  },
  suppliers: {
    label: "Suppliers & vendors",
    noun: "supplier",
    endpoint: "/api/suppliers",
    fields: [
      { key: "name", label: "Supplier name", kind: "name", required: true, synonyms: ["name", "supplier", "supplier name", "vendor", "vendor name", "party", "party name", "firm", "firm name", "seller"] },
      { key: "phone", label: "Phone", kind: "phone", synonyms: PHONE_SYN },
      { key: "email", label: "Email", kind: "email", synonyms: EMAIL_SYN },
      { key: "gstin", label: "GSTIN", kind: "gstin", synonyms: GSTIN_SYN },
      { key: "pan", label: "PAN", kind: "pan", synonyms: ["pan", "pan no", "pan number"] },
      { key: "address", label: "Address", kind: "text", synonyms: ADDRESS_SYN },
    ],
  },
  customers: {
    label: "Customers & buyers",
    noun: "customer",
    endpoint: "/api/customers",
    fields: [
      { key: "name", label: "Customer name", kind: "name", required: true, synonyms: ["name", "customer", "customer name", "buyer", "buyer name", "party", "party name", "client"] },
      { key: "phone", label: "Phone", kind: "phone", synonyms: PHONE_SYN },
      { key: "email", label: "Email", kind: "email", synonyms: EMAIL_SYN },
      { key: "gstin", label: "GSTIN", kind: "gstin", synonyms: GSTIN_SYN },
      { key: "pan", label: "PAN", kind: "pan", synonyms: ["pan", "pan no", "pan number", "buyer pan", "buyers pan"] },
      { key: "address", label: "Address", kind: "text", synonyms: ADDRESS_SYN },
    ],
  },
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9%]+/g, " ").trim();

/** Tab wins (a paste from Excel); otherwise whichever of ; or , dominates the header line. */
export function detectDelimiter(text: string): "\t" | "," | ";" {
  const first = text.replace(/^\uFEFF/, "").split(/\r?\n/).find((l) => l.trim()) ?? "";
  if (first.includes("\t")) return "\t";
  return first.split(";").length > first.split(",").length ? ";" : ",";
}

/** RFC-4180-ish parser: quoted fields may contain delimiters and newlines (multi-line Excel cells). */
export function parseSheet(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const delim = detectDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (src[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delim) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
}

/** Auto-match headers to fields by known synonyms. Unmatched fields map to -1. */
export function guessMapping(entity: ImportEntity, headers: string[]): Record<string, number> {
  const heads = headers.map(norm);
  const used = new Set<number>();
  const out: Record<string, number> = {};
  for (const f of IMPORT_ENTITIES[entity].fields) {
    const idx = heads.findIndex((h, i) => !used.has(i) && f.synonyms.includes(h));
    out[f.key] = idx;
    if (idx >= 0) used.add(idx);
  }
  return out;
}

const EMPTY = new Set(["", "-", "--", "—", "na", "n/a", "nil", "null", "none", "not available"]);
const clean = (v?: string) => {
  const t = (v ?? "").trim();
  return EMPTY.has(t.toLowerCase()) ? undefined : t;
};

const UNIT_ALIASES: Record<string, string> = {
  NO: "NOS", NUMBER: "NOS", NUMBERS: "NOS", BAGS: "BAG", KGS: "KG", KILOGRAM: "KG", KILOGRAMS: "KG",
  METER: "MTR", METERS: "MTR", METRE: "MTR", METRES: "MTR", "CU FT": "CFT", CUFT: "CFT",
  "SQ M": "SQM", LITRE: "LTR", LITER: "LTR", LITRES: "LTR", LITERS: "LTR",
};
/** Units are stored uppercase (UOM conversion keys on them); common plurals fold to the singular code. */
export function canonicalUnit(raw: string): string {
  const u = raw.replace(/\./g, "").replace(/\s+/g, " ").trim().toUpperCase();
  return UNIT_ALIASES[u] ?? u;
}

/** Two party records are the same only if their phones agree — or one side has no phone to compare. */
export function samePartyPhone(a?: string | null, b?: string | null): boolean {
  const x = (a ?? "").replace(/\D/g, "").slice(-10);
  const y = (b ?? "").replace(/\D/g, "").slice(-10);
  return !x || !y || x === y;
}

function toPhone(raw: string): string | undefined {
  for (const part of raw.split(/[\/,;|]+/)) {
    let d = part.replace(/\D/g, "");
    if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
    else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
    if (/^\d{10}$/.test(d)) return d;
  }
  return undefined;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;

export interface NormalizedRow {
  value?: Rec;
  error?: string;
  warnings: string[];
}

/**
 * Lenient by design: only a missing name stops a row. Anything else that doesn't
 * parse is left blank and reported as a warning, so one bad GSTIN never blocks
 * the other 199 rows.
 */
export function normalizeRow(entity: ImportEntity, cells: Record<string, string | undefined>): NormalizedRow {
  const value: Rec = {};
  const warnings: string[] = [];
  for (const f of IMPORT_ENTITIES[entity].fields) {
    const raw = clean(cells[f.key]);
    if (raw === undefined) continue;
    let v: string | number | undefined = raw;
    switch (f.kind) {
      case "phone":
        v = toPhone(raw);
        if (!v) warnings.push(`${f.label} not saved — needs a 10-digit mobile number`);
        break;
      case "email":
        v = raw.toLowerCase();
        if (!EMAIL_RE.test(v)) { warnings.push(`${f.label} not saved — doesn't look like an email`); v = undefined; }
        break;
      case "gstin":
        // The server rejects a GSTIN that fails the check digit, so it is left off the row and flagged.
        v = raw.replace(/\s+/g, "").toUpperCase();
        if (!isValidGstin(v)) { warnings.push(`${f.label} not saved — fails the GST check; add the right one on the record later`); v = undefined; }
        break;
      case "pan":
        v = raw.replace(/\s+/g, "").toUpperCase();
        if (!PAN_RE.test(v)) { warnings.push(`${f.label} not saved — check the 10 characters`); v = undefined; }
        break;
      case "number": {
        const n = Number(raw.replace(/[₹,%\s]/g, ""));
        const ok = Number.isFinite(n) && n >= 0 && (f.key !== "gstRate" || n <= 100);
        v = ok ? n : undefined;
        if (!ok) warnings.push(`${f.label} not saved — "${raw}" is not a valid number`);
        break;
      }
      case "unit":
        v = canonicalUnit(raw);
        break;
    }
    if (v !== undefined) value[f.key] = v;
  }
  if (!value.name) return { error: "Name is missing", warnings };
  if (entity === "items" && !value.categoryName) value.categoryName = "General";
  return { value, warnings };
}

export interface PreparedRow {
  /** Spreadsheet row number (header is row 1). */
  row: number;
  payload?: Rec;
  error?: string;
  warnings: string[];
  /** Repeats an earlier row in this same list — sent at most once. */
  duplicateOf?: number;
}

/** Mirrors the server's duplicate rule so in-list repeats are caught before any request. */
function sameRecord(entity: ImportEntity, a: Rec, b: Rec): boolean {
  const nameEq = String(a.name).toLowerCase() === String(b.name).toLowerCase();
  if (entity === "items") {
    return b.code ? !!a.code && String(a.code).toLowerCase() === String(b.code).toLowerCase() : nameEq;
  }
  return nameEq && samePartyPhone(a.phone as string | undefined, b.phone as string | undefined);
}

export function prepareRows(entity: ImportEntity, sheet: string[][], mapping: Record<string, number>, hasHeader: boolean): PreparedRow[] {
  const fields = IMPORT_ENTITIES[entity].fields;
  const body = hasHeader ? sheet.slice(1) : sheet;
  const firstRow = hasHeader ? 2 : 1;
  const out: PreparedRow[] = [];
  body.forEach((cells, i) => {
    const picked = Object.fromEntries(
      fields.map((f) => {
        const idx = mapping[f.key] ?? -1;
        return [f.key, idx >= 0 ? cells[idx] : undefined];
      }),
    );
    const n = normalizeRow(entity, picked);
    const prep: PreparedRow = { row: i + firstRow, payload: n.value, error: n.error, warnings: n.warnings };
    if (n.value) {
      const value = n.value;
      const twin = out.find((p) => p.payload && !p.duplicateOf && sameRecord(entity, p.payload, value));
      if (twin) prep.duplicateOf = twin.row;
    }
    out.push(prep);
  });
  return out;
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function toCsv(rows: (string | number)[][]): string {
  return rows
    .map((r) => r.map((c) => { const s = String(c); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(","))
    .join("\r\n");
}

export interface Verdict {
  status: "ready" | "added" | "exists" | "error";
  message?: string;
}

export function resultsFromBatch(
  batch: PreparedRow[],
  data: { skippedRows?: { row: number }[]; errors?: { row: number; error: string }[] },
  mode: "check" | "import",
): Record<number, Verdict> {
  const skipped = new Set((data.skippedRows ?? []).map((s) => s.row));
  const failed = new Map((data.errors ?? []).map((e) => [e.row, e.error]));
  const out: Record<number, Verdict> = {};
  batch.forEach((r, i) => {
    const n = i + 1;
    const message = failed.get(n);
    if (message !== undefined) out[r.row] = { status: "error", message };
    else if (skipped.has(n)) out[r.row] = { status: "exists" };
    else out[r.row] = { status: mode === "check" ? "ready" : "added" };
  });
  return out;
}

export function saveSummary(verdicts: Record<number, Verdict>): Record<Verdict["status"], number> {
  const counts: Record<Verdict["status"], number> = { ready: 0, added: 0, exists: 0, error: 0 };
  for (const v of Object.values(verdicts)) counts[v.status]++;
  return counts;
}

export function needsAttention(r: PreparedRow, v?: Verdict): boolean {
  return Boolean(r.error || r.duplicateOf || r.warnings.length || v?.status === "error");
}

export function problemLines(rows: PreparedRow[], verdicts: Record<number, Verdict>): (string | number)[][] {
  return rows.flatMap((r) => {
    const v = verdicts[r.row];
    const problem = r.error ?? (v?.status === "error" ? v.message : undefined);
    return problem ? [[r.row, String(r.payload?.name ?? ""), problem, r.warnings.join("; ")]] : [];
  });
}

export function summarizePayload(entity: ImportEntity, p?: Rec): string {
  if (!p) return "";
  const parts = entity === "items"
    ? [p.code ? `code ${p.code}` : "code assigned on save", p.categoryName ?? "General", p.unit ?? "NOS", p.standardCost !== undefined ? `₹${p.standardCost}` : undefined, p.gstRate !== undefined ? `GST ${p.gstRate}%` : undefined]
    : [p.phone, p.gstin, p.pan, p.email, p.address];
  return parts.filter((x) => x !== undefined && x !== "").join(" · ");
}

/** What a row will be saved as, or "" when it will not be written (repeat, missing name, already there, rejected). */
export function willSave(entity: ImportEntity, r: PreparedRow, v?: Verdict): string {
  if (r.duplicateOf || !r.payload || v?.status === "exists" || v?.status === "error") return "";
  return summarizePayload(entity, r.payload);
}
