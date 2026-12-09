import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrismaClient } from "@nirman/db";
import { describe, expect, it } from "vitest";
import { exportOwnerCopy, type Row, serializeRow } from "./export";
import { OWNER_COPY_SCOPE } from "./scope";

const C = "company-1";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function fakeDb(data: Record<string, Row[]>) {
  const calls: { model: string; where: unknown }[] = [];
  const seen: { txOptions?: unknown } = {};
  const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
  const byDelegate = new Map(Object.entries(data).map(([model, rows]) => [lower(model), rows]));
  const delegate = (delegateName: string) => ({
    findMany: async (args: { where: unknown; take: number }) => {
      calls.push({ model: delegateName.charAt(0).toUpperCase() + delegateName.slice(1), where: args.where });
      const gt = (args.where as { AND?: [unknown, { id: { gt: string } }] }).AND?.[1].id.gt;
      return (byDelegate.get(delegateName) ?? [])
        .filter((r) => gt === undefined || String(r.id) > gt)
        .sort((a, b) => String(a.id).localeCompare(String(b.id)))
        .slice(0, args.take);
    },
  });
  const tx = new Proxy({} as Record<string, unknown>, {
    get: (target, key: string) => (key === "$queryRaw" ? async () => [{ present: false }] : (target[key] ??= delegate(key))),
  });
  const db = {
    $transaction: async (fn: (t: unknown) => Promise<unknown>, opts: unknown) => {
      seen.txOptions = opts;
      return fn(tx);
    },
  };
  return { db: db as unknown as PrismaClient, calls, seen };
}

const baseData = (): Record<string, Row[]> => ({
  Company: [{ id: C, name: "Acme Builders", parentCompanyId: "parent-x" }],
  User: [
    { id: "u1", companyId: C, email: "a@example.test" },
    { id: "u2", companyId: "other-co", email: "b@example.test" },
  ],
  Employee: [{ id: "e1", companyId: C, name: "Ravi", contractToken: "secret-contract", offerToken: "secret-offer" }],
  Session: [{ id: "s1", companyId: C, token: "session-secret" }],
  Project: [{ id: "p1", companyId: C, name: "Tower A" }],
});

async function run(data: Record<string, Row[]>, opts: { batchSize?: number; uploadDir?: string; recordingsDir?: string } = {}) {
  const outDir = await mkdtemp(join(tmpdir(), "owner-copy-out-"));
  const fake = fakeDb(data);
  const manifest = await exportOwnerCopy({
    db: fake.db,
    companyId: C,
    outDir,
    uploadDir: opts.uploadDir ?? (await mkdtemp(join(tmpdir(), "uploads-"))),
    recordingsDir: opts.recordingsDir ?? (await mkdtemp(join(tmpdir(), "recordings-"))),
    batchSize: opts.batchSize,
    now: new Date("2026-12-09T00:00:00Z"),
  });
  return { ...fake, manifest, outDir };
}

const lines = async (path: string) =>
  (await readFile(path, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

describe("owner copy export", () => {
  it("filters every table to the company and never queries excluded tables", async () => {
    const { calls, manifest } = await run(baseData());
    const queried = new Set(calls.map((c) => c.model));
    for (const excluded of manifest.excluded.map((e) => e.model)) expect(queried.has(excluded)).toBe(false);
    for (const call of calls.filter((c) => OWNER_COPY_SCOPE[c.model]?.kind !== "shared")) {
      expect(JSON.stringify(call.where), call.model).toContain(C);
    }
    expect(calls.find((c) => c.model === "HsnGstRate")?.where).toEqual({});
    expect(manifest.tables.length + manifest.excluded.length).toBe(Object.keys(OWNER_COPY_SCOPE).length);
  });

  it("removes secrets and clears references to other companies", async () => {
    const { outDir } = await run(baseData());
    const [employee] = await lines(join(outDir, "data/Employee.jsonl"));
    expect(employee).not.toHaveProperty("contractToken");
    expect(employee).not.toHaveProperty("offerToken");
    const users = await lines(join(outDir, "data/User.jsonl"));
    expect(users.find((u) => u.id === "u1")?.companyId).toBe(C);
    expect(users.find((u) => u.id === "u2")?.companyId).toBeNull();
    const [company] = await lines(join(outDir, "data/Company.jsonl"));
    expect(company?.parentCompanyId).toBeNull();
  });

  it("pages through large tables without losing or repeating rows", async () => {
    const projects = Array.from({ length: 5 }, (_, i) => ({ id: `p${i + 1}`, companyId: C, name: `P${i + 1}` }));
    const { outDir, manifest } = await run({ ...baseData(), Project: projects }, { batchSize: 2 });
    const rows = await lines(join(outDir, "data/Project.jsonl"));
    expect(rows.map((r) => r.id)).toEqual(["p1", "p2", "p3", "p4", "p5"]);
    expect(manifest.tables.find((t) => t.model === "Project")?.rows).toBe(5);
  });

  it("reads everything from one repeatable-read snapshot", async () => {
    const { seen } = await run(baseData());
    expect(seen.txOptions).toMatchObject({ isolationLevel: "RepeatableRead" });
  });

  it("copies verified uploads and recordings and reports every problem", async () => {
    const uploadDir = await mkdtemp(join(tmpdir(), "uploads-"));
    const recordingsDir = await mkdtemp(join(tmpdir(), "recordings-"));
    await writeFile(join(uploadDir, "uuid-ok.pdf"), "hello");
    await writeFile(join(uploadDir, "uuid-size.pdf"), "hello");
    await writeFile(join(recordingsDir, "r-ok.mp3"), "audio-bytes");
    await writeFile(join(recordingsDir, "r-sum.mp3"), "audio-bytes");
    const data = baseData();
    data.Upload = [
      { id: "u-ok", companyId: C, storedName: "uuid-ok.pdf", size: 5 },
      { id: "u-missing", companyId: C, storedName: "uuid-gone.pdf", size: 5 },
      { id: "u-size", companyId: C, storedName: "uuid-size.pdf", size: 9 },
      { id: "u-gen", companyId: C, storedName: "offer-letter-e1.pdf", size: 0 },
    ];
    data.CallRecording = [
      { id: "r-ok", storageUrl: "/data/recordings/r-ok.mp3", fileSizeBytes: 11, checksum: sha("audio-bytes") },
      { id: "r-sum", storageUrl: "/data/recordings/r-sum.mp3", fileSizeBytes: 11, checksum: sha("different") },
      { id: "r-ext", storageUrl: "s3://bucket/r-ext.mp3", fileSizeBytes: 11, checksum: null },
    ];
    const { manifest, outDir } = await run(data, { uploadDir, recordingsDir });
    const status = Object.fromEntries(manifest.files.map((f) => [f.id, f.status]));
    expect(status).toEqual({
      "u-ok": "ok",
      "u-missing": "missing",
      "u-size": "mismatch",
      "u-gen": "generated",
      "r-ok": "ok",
      "r-sum": "mismatch",
      "r-ext": "external",
    });
    expect(manifest.complete).toBe(false);
    expect(await readFile(join(outDir, "files/uploads/uuid-ok.pdf"), "utf8")).toBe("hello");
    await expect(readFile(join(outDir, "files/uploads/uuid-size.pdf"))).rejects.toThrow();
    await expect(readFile(join(outDir, "files/recordings/r-sum.mp3"))).rejects.toThrow();
  });

  it("treats generated documents as rebuilt from source data, not as missing", async () => {
    const data = baseData();
    data.Upload = [{ id: "u-gen", companyId: C, storedName: "agreement-e1.pdf", size: 0 }];
    const { manifest } = await run(data);
    expect(manifest.files).toEqual([expect.objectContaining({ id: "u-gen", status: "generated" })]);
    expect(manifest.complete).toBe(true);
  });

  it("writes checksums and row counts that match the files on disk", async () => {
    const { manifest, outDir } = await run(baseData());
    for (const t of manifest.tables) {
      const bytes = await readFile(join(outDir, t.file));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(t.sha256);
      expect(t.bytes).toBe(bytes.length);
      expect(t.rows).toBe(bytes.toString("utf8").split("\n").filter(Boolean).length);
    }
    expect(JSON.parse(await readFile(join(outDir, "manifest.json"), "utf8")).company.name).toBe("Acme Builders");
  });

  it("scrubs credentials that earlier audit rows recorded in their JSON payloads", () => {
    const out = serializeRow(
      "AuditLog",
      { id: "a1", companyId: C, action: "SM_CREATE", before: null, after: { label: "Phone", token: "raw-bearer-value" } },
      C,
    );
    expect(out.after).toEqual({ label: "Phone", token: "[redacted]" });
    expect(out.action).toBe("SM_CREATE");
  });

  it("serializes decimals, big integers, dates and bytes without loss", () => {
    const out = serializeRow(
      "Project",
      {
        id: "p",
        companyId: C,
        amount: { toJSON: () => "12.50" },
        big: BigInt(7),
        at: new Date("2026-01-02T03:04:05.000Z"),
        blob: new Uint8Array([104, 105]),
        meta: { nested: [BigInt(1)] },
      },
      C,
    );
    expect(out).toEqual({
      id: "p",
      companyId: C,
      amount: "12.50",
      big: "7",
      at: "2026-01-02T03:04:05.000Z",
      blob: "aGk=",
      meta: { nested: ["1"] },
    });
  });
});
