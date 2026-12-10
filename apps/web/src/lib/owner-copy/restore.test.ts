import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyOwnerCopy } from "./restore";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe("verifyOwnerCopy", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "owner-copy-verify-"));
    await mkdir(join(dir, "data"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function writeCopy(opts: { complete?: boolean; tamper?: boolean } = {}) {
    const body = '{"id":"c1","name":"Acme"}\n';
    await writeFile(join(dir, "data/Company.jsonl"), body);
    const manifest = {
      format: "nirman-owner-copy",
      formatVersion: 1,
      generatedAt: new Date().toISOString(),
      company: { id: "c1", name: "Acme" },
      source: { latestMigration: null },
      tables: [{ model: "Company", file: "data/Company.jsonl", rows: 1, bytes: Buffer.byteLength(body), sha256: sha(body) }],
      excluded: [],
      files: [],
      totals: { tables: 1, rows: 1, files: 0, fileBytes: 0 },
      complete: opts.complete ?? true,
    };
    if (opts.tamper) await writeFile(join(dir, "data/Company.jsonl"), body.replace("Acme", "Evil"));
    await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
  }

  it("accepts a copy whose files match the manifest", async () => {
    await writeCopy();
    expect((await verifyOwnerCopy(dir)).problems).toEqual([]);
  });

  it("reports a table whose contents differ from its checksum", async () => {
    await writeCopy({ tamper: true });
    expect((await verifyOwnerCopy(dir)).problems.join(" ")).toMatch(/Company/);
  });

  it("refuses an incomplete copy", async () => {
    await writeCopy({ complete: false });
    expect((await verifyOwnerCopy(dir)).problems.join(" ")).toMatch(/incomplete/);
  });
});
