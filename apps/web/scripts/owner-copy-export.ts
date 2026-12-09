import { prisma } from "@nirman/db";
import { exportOwnerCopy } from "../src/lib/owner-copy/export";
import { recordingsDir, uploadDir } from "../src/lib/storage-paths";

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main() {
  const companyId = flag("company");
  const outDir = flag("out");
  if (!companyId || !outDir) throw new Error("usage: tsx scripts/owner-copy-export.ts --company <companyId> --out <dir>");
  const expectDb = process.env.EXPECT_DB;
  if (!expectDb) throw new Error("set EXPECT_DB to the database you intend to read");
  const [probe] = await prisma.$queryRaw<{ current_database: string }[]>`SELECT current_database()`;
  if (probe?.current_database !== expectDb) throw new Error(`connected to ${probe?.current_database}, expected ${expectDb}`);
  const manifest = await exportOwnerCopy({ db: prisma, companyId, outDir, uploadDir: uploadDir(), recordingsDir: recordingsDir() });
  console.log(
    JSON.stringify(
      {
        outDir,
        company: manifest.company,
        complete: manifest.complete,
        totals: manifest.totals,
        problems: manifest.files.filter((f) => f.status !== "ok"),
      },
      null,
      2,
    ),
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
