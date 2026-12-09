import { createHash } from "node:crypto";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { PrismaClient } from "@nirman/db";
import { redactSecrets } from "../redact-secrets";
import { CLEARED_IF_FOREIGN, OWNER_COPY_SCOPE, REDACTED_FIELDS, SCRUBBED_JSON_COLUMNS, scopeWhere } from "./scope";

export type Row = Record<string, unknown> & { id: string | number };
type Delegate = { findMany(args: Record<string, unknown>): Promise<Row[]> };

export type TableEntry = { model: string; file: string; rows: number; bytes: number; sha256: string };
export type FileEntry = {
  kind: "upload" | "recording";
  id: string;
  path: string;
  bytes: number;
  sha256: string | null;
  status: "ok" | "generated" | "missing" | "unreadable" | "mismatch" | "external";
};
export type Manifest = {
  format: "nirman-owner-copy";
  formatVersion: 1;
  generatedAt: string;
  company: { id: string; name: string };
  source: { latestMigration: string | null };
  tables: TableEntry[];
  excluded: { model: string; reason: string }[];
  files: FileEntry[];
  totals: { tables: number; rows: number; files: number; fileBytes: number };
  complete: boolean;
};
export type OwnerCopyOptions = {
  db: PrismaClient;
  companyId: string;
  outDir: string;
  uploadDir: string;
  recordingsDir: string;
  batchSize?: number;
  now?: Date;
};

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export function toJsonValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Uint8Array) return Buffer.from(v).toString("base64");
  if (Array.isArray(v)) return v.map(toJsonValue);
  if (typeof v === "object") {
    const toJSON = (v as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === "function") return toJSON.call(v);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toJsonValue(x)]));
  }
  return v;
}

export function serializeRow(model: string, row: Row, companyId: string): Record<string, unknown> {
  const drop = new Set(REDACTED_FIELDS[model] ?? []);
  const clear = new Set(CLEARED_IF_FOREIGN[model] ?? []);
  const scrub = new Set(SCRUBBED_JSON_COLUMNS[model] ?? []);
  return Object.fromEntries(
    Object.entries(row)
      .filter(([k]) => !drop.has(k))
      .map(([k, v]) => [
        k,
        clear.has(k) && v !== companyId ? null : scrub.has(k) ? redactSecrets(toJsonValue(v)) : toJsonValue(v),
      ]),
  );
}

async function captureFile(
  outDir: string,
  kind: FileEntry["kind"],
  id: string,
  source: string,
  target: string,
  expect: { size: number | null; sha256?: string | null },
): Promise<FileEntry> {
  let data: Buffer;
  try {
    data = await readFile(source);
  } catch (err) {
    const status = (err as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable";
    return { kind, id, path: target, bytes: 0, sha256: null, status };
  }
  const sha256 = createHash("sha256").update(data).digest("hex");
  const intact = (expect.size === null || expect.size === data.length) && (!expect.sha256 || expect.sha256 === sha256);
  if (!intact) return { kind, id, path: target, bytes: data.length, sha256, status: "mismatch" };
  await mkdir(join(outDir, dirname(target)), { recursive: true });
  await writeFile(join(outDir, target), data);
  return { kind, id, path: target, bytes: data.length, sha256, status: "ok" };
}

function readme(m: Manifest): string {
  return [
    `Nirman company copy: ${m.company.name}`,
    `Generated ${m.generatedAt} (format ${m.format} v${m.formatVersion}).`,
    "",
    "data/<Model>.jsonl  one table per file, one JSON object per line; keys are column names.",
    "                    Decimals are exact strings, dates are ISO-8601 UTC, bytes are base64.",
    "files/              uploaded documents and call recordings, named as in the Upload and CallRecording rows.",
    "                    Generated documents (employment agreement, offer letter, appointment letter, ID card)",
    "                    have no stored file: their /print pages rebuild them from the employee record.",
    "manifest.json       row counts, SHA-256 for every file, excluded tables with reasons, and complete: true or false.",
    "",
    "Before restoring, every file's SHA-256 must match manifest.json.",
    "Left out on purpose: logins, passwords and passkeys, sessions, integration and telephony credentials",
    "(re-enter them after a restore), push endpoints, queued SMS, diagnostics, and platform-wide role defaults.",
    m.complete ? "" : "This copy is INCOMPLETE: see the files entries whose status is not ok.",
    "",
  ].join("\n");
}

export async function exportOwnerCopy(opts: OwnerCopyOptions): Promise<Manifest> {
  const { db, companyId, outDir } = opts;
  const batch = opts.batchSize ?? 1000;
  const models = Object.keys(OWNER_COPY_SCOPE).sort();
  const excluded = models.flatMap((model) => {
    const scope = OWNER_COPY_SCOPE[model];
    return scope?.kind === "excluded" ? [{ model, reason: scope.reason }] : [];
  });
  const included = models.filter((model) => OWNER_COPY_SCOPE[model]?.kind !== "excluded");
  const state = {
    companyName: undefined as string | undefined,
    latestMigration: null as string | null,
    uploads: [] as Row[],
    recordings: [] as Row[],
  };
  const tables: TableEntry[] = [];
  await mkdir(join(outDir, "data"), { recursive: true });

  await db.$transaction(
    async (tx) => {
      const [probe] = await tx.$queryRaw<{ present: boolean }[]>`SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS present`;
      if (probe?.present) {
        const [latest] = await tx.$queryRaw<{ migration_name: string }[]>`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1`;
        state.latestMigration = latest?.migration_name ?? null;
      }
      for (const model of included) {
        const where = scopeWhere(model, companyId);
        const delegate = (tx as unknown as Record<string, Delegate | undefined>)[lowerFirst(model)];
        if (!delegate) throw new Error(`owner copy: no Prisma delegate for ${model}`);
        const file = `data/${model}.jsonl`;
        const handle = await open(join(outDir, file), "w");
        const hash = createHash("sha256");
        let rows = 0;
        let bytes = 0;
        let cursor: unknown;
        try {
          for (;;) {
            const page = await delegate.findMany({
              where: cursor === undefined ? where : { AND: [where, { id: { gt: cursor } }] },
              orderBy: { id: "asc" },
              take: batch,
            });
            if (page.length === 0) break;
            const chunk = Buffer.from(page.map((row) => `${JSON.stringify(serializeRow(model, row, companyId))}\n`).join(""));
            await handle.write(chunk);
            hash.update(chunk);
            rows += page.length;
            bytes += chunk.length;
            if (model === "Company") state.companyName = String(page[0]?.name);
            if (model === "Upload") state.uploads.push(...page);
            if (model === "CallRecording") state.recordings.push(...page);
            if (page.length < batch) break;
            cursor = page[page.length - 1]?.id;
          }
        } finally {
          await handle.close();
        }
        tables.push({ model, file, rows, bytes, sha256: hash.digest("hex") });
      }
    },
    { isolationLevel: "RepeatableRead", maxWait: 30_000, timeout: 30 * 60_000 },
  );

  const companyName = state.companyName;
  if (!companyName) throw new Error(`owner copy: company ${companyId} not found`);

  const files: FileEntry[] = [];
  for (const u of state.uploads) {
    if (Number(u.size) === 0) {
      files.push({ kind: "upload", id: String(u.id), path: "", bytes: 0, sha256: null, status: "generated" });
      continue;
    }
    const name = basename(String(u.storedName));
    files.push(await captureFile(outDir, "upload", String(u.id), join(opts.uploadDir, name), `files/uploads/${name}`, { size: Number(u.size) }));
  }
  for (const r of state.recordings) {
    const url = String(r.storageUrl);
    if (!url.startsWith("/data/recordings/")) {
      files.push({ kind: "recording", id: String(r.id), path: "", bytes: 0, sha256: null, status: "external" });
      continue;
    }
    const name = basename(url);
    files.push(
      await captureFile(outDir, "recording", String(r.id), join(opts.recordingsDir, name), `files/recordings/${name}`, {
        size: r.fileSizeBytes == null ? null : Number(r.fileSizeBytes),
        sha256: r.checksum == null ? null : String(r.checksum),
      }),
    );
  }

  const manifest: Manifest = {
    format: "nirman-owner-copy",
    formatVersion: 1,
    generatedAt: (opts.now ?? new Date()).toISOString(),
    company: { id: companyId, name: companyName },
    source: { latestMigration: state.latestMigration },
    tables,
    excluded,
    files,
    totals: {
      tables: tables.length,
      rows: tables.reduce((n, t) => n + t.rows, 0),
      files: files.length,
      fileBytes: files.reduce((n, f) => n + f.bytes, 0),
    },
    complete: files.every((f) => f.status === "ok" || f.status === "generated"),
  };
  await writeFile(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(join(outDir, "README.txt"), readme(manifest));
  return manifest;
}
