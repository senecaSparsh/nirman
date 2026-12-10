import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import type { PrismaClient } from "@nirman/db";
import type { FileEntry, Manifest } from "./export";

const BATCH_ROWS = 500;

export type RestoreTargets = { uploadDir: string; recordingsDir: string };

type Digest = { bytes: number; sha256: string; lines: number };

async function digest(path: string): Promise<Digest> {
  const hash = createHash("sha256");
  let bytes = 0;
  let lines = 0;
  for await (const chunk of createReadStream(path)) {
    const buf = chunk as Buffer;
    hash.update(buf);
    bytes += buf.length;
    for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) lines++;
  }
  return { bytes, sha256: hash.digest("hex"), lines };
}

export async function verifyOwnerCopy(dir: string): Promise<{ manifest: Manifest; problems: string[] }> {
  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as Manifest;
  const problems: string[] = [];
  if (manifest.format !== "nirman-owner-copy" || manifest.formatVersion !== 1) {
    problems.push("not a Nirman owner copy in a format this version can read");
  }
  if (!manifest.complete) problems.push("the copy is incomplete: at least one file is not ok");
  for (const t of manifest.tables) {
    const d = await digest(join(dir, t.file)).catch(() => null);
    if (!d || d.bytes !== t.bytes || d.sha256 !== t.sha256 || d.lines !== t.rows) {
      problems.push(`${t.model}: file missing, or its checksum or row count differs from the manifest`);
    }
  }
  for (const f of manifest.files) {
    if (f.status !== "ok") continue;
    const d = await digest(join(dir, f.path)).catch(() => null);
    if (!d || d.bytes !== f.bytes || d.sha256 !== f.sha256) {
      problems.push(`${f.kind} ${f.id}: file missing, or its checksum differs from the manifest`);
    }
  }
  return { manifest, problems };
}

async function copyFiles(dir: string, files: FileEntry[], targets: RestoreTargets): Promise<number> {
  let copied = 0;
  for (const f of files) {
    if (f.status !== "ok") continue;
    const target = join(f.kind === "upload" ? targets.uploadDir : targets.recordingsDir, basename(f.path));
    if (await stat(target).then(() => true, () => false)) {
      if ((await digest(target)).sha256 === f.sha256) continue;
      throw new Error(`${target} already exists with different content; refusing to overwrite it`);
    }
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(dir, f.path), target);
    copied++;
  }
  return copied;
}

/**
 * Restores an owner copy into an empty Nirman database. Everything is verified
 * first. The rows load in one transaction with foreign keys deferred, then the
 * keys are checked immediately, so a dangling reference aborts the whole restore.
 * Row counts and journal balance are tied out before the commit.
 */
export async function restoreOwnerCopy(prisma: PrismaClient, dir: string, targets: RestoreTargets) {
  const { manifest, problems } = await verifyOwnerCopy(dir);
  if (problems.length > 0) throw new Error(`owner copy failed verification:\n${problems.join("\n")}`);

  const tables = new Set(
    (await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`).map(
      (r) => r.tablename,
    ),
  );
  const missing = manifest.tables.map((t) => t.model).filter((m) => !tables.has(m));
  if (missing.length > 0) throw new Error(`database lacks tables from the copy (run migrations first): ${missing.join(", ")}`);

  const copiedFiles = await copyFiles(dir, manifest.files, targets);

  const rows = await prisma.$transaction(
    async (tx) => {
      const [company] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "Company"`;
      if ((company?.n ?? 0) > 0) throw new Error("restore target must be empty: companies already exist");

      const fks = await tx.$queryRaw<{ tbl: string; con: string }[]>`
        SELECT conrelid::regclass::text AS tbl, conname AS con
        FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace`;
      for (const { tbl, con } of fks) {
        await tx.$executeRawUnsafe(`ALTER TABLE ${tbl} ALTER CONSTRAINT "${con}" DEFERRABLE INITIALLY DEFERRED`);
      }

      let total = 0;
      for (const t of manifest.tables) {
        const lines = createInterface({ input: createReadStream(join(dir, t.file)), crlfDelay: Infinity });
        let batch: unknown[] = [];
        let inserted = 0;
        const flush = async () => {
          if (batch.length === 0) return;
          inserted += await tx.$executeRawUnsafe(
            `INSERT INTO "${t.model}" SELECT * FROM jsonb_populate_recordset(NULL::"${t.model}", $1::jsonb)`,
            JSON.stringify(batch),
          );
          batch = [];
        };
        for await (const line of lines) {
          if (line.length === 0) continue;
          batch.push(JSON.parse(line));
          if (batch.length >= BATCH_ROWS) await flush();
        }
        await flush();
        if (inserted !== t.rows) throw new Error(`${t.model}: inserted ${inserted} rows, the manifest says ${t.rows}`);
        total += inserted;
      }

      await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");
      for (const { tbl, con } of fks) {
        await tx.$executeRawUnsafe(`ALTER TABLE ${tbl} ALTER CONSTRAINT "${con}" NOT DEFERRABLE`);
      }

      const [unbalanced] = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM (
          SELECT je.id FROM "JournalEntry" je JOIN "JournalLine" jl ON jl."journalEntryId" = je.id
          GROUP BY je.id HAVING SUM(jl.debit) <> SUM(jl.credit)) x`;
      if ((unbalanced?.n ?? 0) > 0) throw new Error(`${unbalanced?.n} journal entries do not balance`);
      return total;
    },
    { timeout: 600_000, maxWait: 30_000 },
  );

  return { tables: manifest.tables.length, rows, files: copiedFiles };
}
