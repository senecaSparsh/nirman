import { randomBytes, randomInt, scrypt } from "node:crypto";
import { resolve } from "node:path";

const mode = process.env.MODE ?? "dry";
const expectDb = process.env.EXPECT_DB;
if (!["dry", "apply"].includes(mode)) {
  console.error("MODE must be dry or apply");
  process.exit(2);
}
if (!expectDb) {
  console.error("set EXPECT_DB to the database name you expect (production: nirman_inventory)");
  process.exit(2);
}

const expectCount = Number(process.env.EXPECT_ACCOUNTS);
if (!Number.isInteger(expectCount) || expectCount < 1) {
  console.error("set EXPECT_ACCOUNTS to the number of credential accounts you expect (production: 7)");
  process.exit(2);
}

const { PrismaClient } = await import(resolve(process.cwd(), "../../packages/db/src/generated/prisma/index.js"));
const prisma = new PrismaClient({ log: ["error"] });

const fail = async (msg) => {
  console.error(msg);
  await prisma.$disconnect();
  process.exit(2);
};

const [{ db }] = await prisma.$queryRaw`select current_database() as db`;
if (db !== expectDb) await fail(`refusing: connected to ${db}, expected ${expectDb}`);

const accounts = await prisma.account.findMany({
  where: { providerId: "credential" },
  select: { id: true, userId: true, user: { select: { name: true, role: true } } },
});
if (accounts.length !== expectCount) await fail(`refusing: expected ${expectCount} credential accounts, found ${accounts.length}`);
accounts.sort((x, y) => x.user.name.localeCompare(y.user.name));

const userIds = accounts.map((a) => a.userId);
console.log(`database: ${db}`);
for (const a of accounts) console.log(`  ${a.user.name.padEnd(16)} ${a.user.role}`);
console.log(`live sessions now: ${await prisma.session.count({ where: { userId: { in: userIds } } })}`);

if (mode === "dry") {
  console.log("dry run: nothing written. Set MODE=apply to rotate.");
  await prisma.$disconnect();
} else {
  for (const a of accounts) {
    const password = generatePassword();
    const hash = await hashPassword(password);
    await prisma.$transaction([
      prisma.account.update({ where: { id: a.id }, data: { password: hash } }),
      prisma.user.update({
        where: { id: a.userId },
        data: { mustChangePassword: true, passwordChangedAt: new Date(), failedLoginAttempts: 0, lockedUntil: null },
      }),
    ]);
    console.log(`${a.user.name.padEnd(16)} ${a.user.role.padEnd(22)} ${password}`);
  }
  const revoked = await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.auditLog.createMany({
    data: accounts.map((a) => ({
      action: "OPS_PASSWORD_ROTATED",
      entityType: "User",
      entityId: a.userId,
      after: { mustChangePassword: true, sessionsRevoked: true },
    })),
  });
  console.log(`sessions revoked: ${revoked.count}`);
  await prisma.$disconnect();
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const key = await new Promise((res, rej) =>
    scrypt(password.normalize("NFKC"), salt, 64, { N: 16384, r: 16, p: 1, maxmem: 128 * 16384 * 16 * 2 }, (err, k) => (err ? rej(err) : res(k))),
  );
  return `${salt}:${key.toString("hex")}`;
}

function generatePassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  return Array.from({ length: 20 }, () => alphabet[randomInt(alphabet.length)]).join("");
}
