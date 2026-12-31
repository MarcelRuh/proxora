import { PrismaClient } from "@prisma/client";
import { execFileSync } from "node:child_process";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { postgresEnvironment } from "./services/proxora-backup";

async function backupBeforeMigration() {
  const prisma = new PrismaClient();
  try {
    const [schema] = await prisma.$queryRaw<{ initialized: boolean; populated: boolean }[]>`
      SELECT to_regclass('"_prisma_migrations"') IS NOT NULL AS initialized,
             EXISTS(SELECT FROM information_schema.tables WHERE table_schema = current_schema()
                    AND table_name <> '_prisma_migrations') AS populated`;
    if (!schema.populated) return;

    if (schema.initialized) {
      const history = await prisma.$queryRaw<{ migration_name: string; finished_at: Date | null }[]>`
        SELECT migration_name, finished_at FROM "_prisma_migrations" WHERE rolled_back_at IS NULL`;
      if (history.some(row => !row.finished_at)) throw new Error("Unresolved migration");
      const applied = new Set(history.map(row => row.migration_name));
      const migrations = await readdir("prisma/migrations", { withFileTypes: true });
      if (migrations.every(entry => !entry.isDirectory() || applied.has(entry.name))) return;
    }

    process.umask(0o077);
    await mkdir("/pre-migration", { recursive: true });
    const target = "/pre-migration/proxora.dump";
    const temp = target + ".partial";
    const options = { env: postgresEnvironment(process.env.DATABASE_URL!), timeout: 300_000, stdio: "ignore" as const };
    try {
      execFileSync("pg_dump", ["--no-password", "--format=custom", "--file", temp], options);
      execFileSync("pg_restore", ["--list", temp], options);
      await rename(temp, target);
      console.log("Pre-migration backup verified");
    } finally {
      await rm(temp, { force: true });
    }
  } finally {
    await prisma.$disconnect();
  }
}

backupBeforeMigration().catch(() => {
  console.error("Pre-migration check failed. Check connectivity, migration history and backup storage.");
  process.exitCode = 1;
});
