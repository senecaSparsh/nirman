"use client";

import { useMemo, useState } from "react";
import { AlertCircle, Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label, Select } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  IMPORT_ENTITIES, chunk, guessMapping, needsAttention, parseSheet, prepareRows, problemLines,
  resultsFromBatch, saveSummary, toCsv, willSave,
  type ImportEntity, type PreparedRow, type Verdict,
} from "@/lib/import-sheet";

const BATCH = 100;
const PREVIEW = 50;

type SendResult = {
  skippedRows?: { row: number; name: string }[];
  errors?: { row: number; error: string }[];
};

export function ImportPanel({ entity, onImported }: { entity: ImportEntity; onImported: () => void }) {
  const spec = IMPORT_ENTITIES[entity];
  const [text, setText] = useState("");
  const [hasHeader, setHasHeader] = useState(true);
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const [verdicts, setVerdicts] = useState<Record<number, Verdict>>({});
  const [busy, setBusy] = useState<"check" | "import" | null>(null);
  const [onlyAttention, setOnlyAttention] = useState(false);

  const sheet = useMemo(() => parseSheet(text), [text]);
  const headers = useMemo(
    () => (hasHeader ? (sheet[0] ?? []) : (sheet[0] ?? []).map((_, i) => `Column ${i + 1}`)),
    [sheet, hasHeader],
  );
  const mapping = useMemo(() => ({ ...guessMapping(entity, headers), ...overrides }), [entity, headers, overrides]);
  const rows = useMemo(() => prepareRows(entity, sheet, mapping, hasHeader), [entity, sheet, mapping, hasHeader]);
  const sendable = rows.filter((r) => r.payload && !r.duplicateOf);
  const toAdd = sendable.filter((r) => verdicts[r.row]?.status === "ready");
  const summary = saveSummary(verdicts);
  const fixCount = problemLines(rows, verdicts).length;
  const shown = onlyAttention ? rows.filter((r) => needsAttention(r, verdicts[r.row])) : rows;
  const hasRows = sheet.length > (hasHeader ? 1 : 0);

  function problemFor(r: PreparedRow): string | undefined {
    if (r.error) return r.error;
    const v = verdicts[r.row];
    return v?.status === "error" ? v.message : undefined;
  }

  function statusOf(r: PreparedRow): { label: string; tone: "ok" | "muted" | "bad" | "idle" } {
    if (r.duplicateOf) return { label: "Repeated above", tone: "muted" };
    if (problemFor(r)) return { label: "Fix needed", tone: "bad" };
    const v = verdicts[r.row];
    if (!v) return { label: "Not checked", tone: "idle" };
    if (v.status === "ready") return { label: "Will be added", tone: "ok" };
    if (v.status === "added") return { label: "Added", tone: "ok" };
    return { label: "Already in your list", tone: "muted" };
  }

  function clearChecks() {
    setVerdicts({});
  }

  function onPaste(value: string) {
    setText(value);
    setOverrides({});
    clearChecks();
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    if (/\.(xlsx?|numbers|ods)$/i.test(f.name)) {
      toast.error("Save the spreadsheet as CSV first (File → Save As → CSV), or paste it instead.");
      return;
    }
    const content = await f.text();
    if (content.includes("\u0000")) {
      toast.error("That file isn't plain text. Save it as CSV and try again.");
      return;
    }
    onPaste(content);
  }

  function setField(key: string, idx: number) {
    setOverrides((o) => ({ ...o, [key]: idx }));
    clearChecks();
  }

  async function send(items: Record<string, unknown>[], dryRun: boolean): Promise<SendResult> {
    const res = await fetch(spec.endpoint, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items, dryRun }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
    return data as SendResult;
  }

  async function check() {
    setBusy("check");
    clearChecks();
    try {
      for (const batch of chunk(sendable, BATCH)) {
        const data = await send(batch.map((r) => r.payload ?? {}), true);
        setVerdicts((prev) => ({ ...prev, ...resultsFromBatch(batch, data, "check") }));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Check failed");
    } finally {
      setBusy(null);
    }
  }

  async function importNow() {
    setBusy("import");
    let added = 0;
    try {
      for (const batch of chunk(toAdd, BATCH)) {
        const data = await send(batch.map((r) => r.payload ?? {}), false);
        const applied = resultsFromBatch(batch, data, "import");
        added += Object.values(applied).filter((v) => v.status === "added").length;
        setVerdicts((prev) => ({ ...prev, ...applied }));
      }
    } catch (err) {
      toast.error(`${err instanceof Error ? err.message : "Import stopped"}. Rows already saved are marked Added. Import again for the rest; repeats are skipped.`);
    } finally {
      setBusy(null);
      if (added > 0) {
        toast.success(`Added ${added} ${spec.noun}${added === 1 ? "" : "s"}`);
        onImported();
      }
    }
  }

  function downloadProblems() {
    const csv = toCsv([["Row", "Name", "Problem", "Notes"], ...problemLines(rows, verdicts)]);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${entity}-needs-fix.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function startOver() {
    setText("");
    setOverrides({});
    clearChecks();
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>1 · Paste or upload your {spec.label.toLowerCase()}</CardTitle>
          <CardDescription>
            In Excel, select your cells (include the heading row if you have one), copy, then click the box and paste.
            Only the name is needed. Anything unclear is left blank and listed for you to fix.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Textarea
            aria-label={`Paste ${spec.label}`}
            rows={6}
            value={text}
            onChange={(e) => onPaste(e.target.value)}
            placeholder={"Paste here (Ctrl+V / Cmd+V)…"}
          />
          <div className="flex flex-wrap items-center gap-3 text-body">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={hasHeader} onChange={(e) => { setHasHeader(e.target.checked); setOverrides({}); clearChecks(); }} />
              First row holds the column names
            </label>
            <label className="cursor-pointer text-brand hover:underline">
              or choose a CSV file
              <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" onChange={onFile} className="hidden" />
            </label>
            {text && <button type="button" className="text-muted-foreground hover:underline" onClick={startOver}>Clear</button>}
          </div>
        </CardContent>
      </Card>

      {hasRows && (
        <Card>
          <CardHeader>
            <CardTitle>2 · Check the columns</CardTitle>
            <CardDescription>
              We matched what we could. Change any column that is wrong. Columns left as &quot;not in this list&quot; are ignored.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            {spec.fields.map((f) => (
              <div key={f.key} className="space-y-1.5">
                <Label>{f.label}{f.required ? " *" : ""}</Label>
                <Select
                  aria-label={`Column for ${f.label}`}
                  value={String(mapping[f.key] ?? -1)}
                  onChange={(e) => setField(f.key, Number(e.target.value))}
                >
                  <option value="-1">— not in this list —</option>
                  {headers.map((h, i) => (
                    <option key={i} value={i}>{`${i + 1}. ${h || "(blank heading)"}`}</option>
                  ))}
                </Select>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {hasRows && (
        <Card>
          <CardHeader>
            <CardTitle>3 · Review, then import</CardTitle>
            <CardDescription>
              {`${rows.length} row${rows.length === 1 ? "" : "s"} read · ${sendable.length} ready to send · ${fixCount} need a fix`}
              {Object.keys(verdicts).length > 0 && ` · ${toAdd.length} will be added · ${summary.exists} already in your list`}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="flex items-center gap-2 text-body">
              <input type="checkbox" checked={onlyAttention} onChange={(e) => setOnlyAttention(e.target.checked)} />
              Show only rows that need attention
            </label>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-caption">
                <thead className="bg-subtle/50 text-left text-muted-foreground">
                  <tr>
                    <th className="px-2 py-1.5 font-medium">Row</th>
                    <th className="px-2 py-1.5 font-medium">Status</th>
                    <th className="px-2 py-1.5 font-medium">Name</th>
                    <th className="px-2 py-1.5 font-medium">Will save</th>
                    <th className="px-2 py-1.5 font-medium">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 && (
                    <tr><td colSpan={5} className="px-2 py-3 text-center text-muted-foreground">Nothing needs attention.</td></tr>
                  )}
                  {shown.slice(0, PREVIEW).map((r) => {
                    const s = statusOf(r);
                    const notes = [r.duplicateOf ? `Repeats row ${r.duplicateOf} — sent once` : undefined, problemFor(r), ...r.warnings].filter(Boolean).join(" · ");
                    return (
                      <tr key={r.row} className="border-t border-border/50">
                        <td className="px-2 py-1.5 text-muted-foreground">{r.row}</td>
                        <td className={cn("px-2 py-1.5 font-medium", s.tone === "ok" && "text-success", s.tone === "bad" && "text-danger", s.tone === "muted" && "text-muted-foreground")}>
                          {s.label}
                        </td>
                        <td className="px-2 py-1.5">{String(r.payload?.name ?? "")}</td>
                        <td className="px-2 py-1.5 text-muted-foreground">{willSave(entity, r, verdicts[r.row]) || "—"}</td>
                        <td className="px-2 py-1.5 text-muted-foreground">{notes}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {shown.length > PREVIEW && (
                <div className="border-t border-border/50 px-2 py-1 text-caption text-muted-foreground">
                  … and {shown.length - PREVIEW} more rows
                </div>
              )}
            </div>

            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" disabled={busy !== null || sendable.length === 0} onClick={check}>
                {busy === "check" ? "Checking…" : "Check against my list"}
              </Button>
              <Button className="flex-1" disabled={busy !== null || toAdd.length === 0} onClick={importNow}>
                {busy === "import" ? "Importing…" : `Import ${toAdd.length} new ${spec.noun}${toAdd.length === 1 ? "" : "s"}`}
              </Button>
            </div>
            <p className="text-caption text-muted-foreground">
              Safe to run again: anything already in your list is skipped and named. Nothing is saved until you press Import.
              {entity === "items" && " Items with no category go under General, which is created on first use. Opening stock quantities are not imported here yet. They need a stock count so the opening value is booked correctly."}
            </p>
          </CardContent>
        </Card>
      )}

      {summary.added > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Done</CardTitle>
            <CardDescription>You can paste another list, or fix the rows below and import them again.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="rounded-md border border-success/30 bg-success/5 p-2">
                <div className="text-figure text-success">{summary.added}</div>
                <div className="text-micro text-muted-foreground">Added</div>
              </div>
              <div className="rounded-md border border-border p-2">
                <div className="text-figure">{summary.exists}</div>
                <div className="text-micro text-muted-foreground">Already there</div>
              </div>
              <div className="rounded-md border border-danger/30 bg-danger/5 p-2">
                <div className="text-figure text-danger">{fixCount}</div>
                <div className="text-micro text-muted-foreground">Need a fix</div>
              </div>
            </div>
            {summary.exists > 0 && (
              <div className="text-caption">
                <span className="font-medium">Already in your list: </span>
                {rows.filter((r) => verdicts[r.row]?.status === "exists").slice(0, 20).map((r) => String(r.payload?.name ?? "")).join(", ")}
              </div>
            )}
            <div className="flex gap-2">
              {fixCount > 0 && (
                <Button variant="outline" className="flex-1" onClick={downloadProblems}>
                  <Download className="mr-1.5 h-3.5 w-3.5" /> Download rows that need a fix
                </Button>
              )}
              <Button variant="outline" className="flex-1" onClick={startOver}>
                <AlertCircle className="mr-1.5 h-3.5 w-3.5" /> Start a new list
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
