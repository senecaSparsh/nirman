import { prisma } from "@nirman/db";
import { restoreOwnerCopy, verifyOwnerCopy } from "../src/lib/owner-copy/restore";
import { recordingsDir, uploadDir } from "../src/lib/storage-paths";

async function main() {
  const [dir, mode] = process.argv.slice(2);
  if (!dir) throw new Error("usage: tsx scripts/owner-copy-restore.ts <copy-dir> [--verify-only]");

  if (mode === "--verify-only") {
    const { manifest, problems } = await verifyOwnerCopy(dir);
    console.log(JSON.stringify({ company: manifest.company.name, complete: manifest.complete, rows: manifest.totals.rows, problems }, null, 2));
    process.exitCode = problems.length > 0 ? 1 : 0;
    return;
  }

  const expectDb = process.env.EXPECT_DB;
  if (!expectDb) throw new Error("set EXPECT_DB to the empty database you intend to restore into");
  if (expectDb === "nirman_inventory") throw new Error("refusing to restore into the live ledger");
  const [probe] = await prisma.$queryRaw<{ current_database: string }[]>`SELECT current_database()`;
  if (probe?.current_database !== expectDb) throw new Error(`connected to ${probe?.current_database}, expected ${expectDb}`);

  const result = await restoreOwnerCopy(prisma, dir, { uploadDir: uploadDir(), recordingsDir: recordingsDir() });
  console.log(JSON.stringify(result));
}

main()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
