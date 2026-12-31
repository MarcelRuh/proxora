import { spawn } from "node:child_process";
import { ValidationError } from "@/lib/errors";
import { getEnv } from "@/lib/env";

export function postgresEnvironment(url: string) {
  const parsed = new URL(url);
  return {
    ...process.env,
    PGHOST: parsed.hostname || "127.0.0.1",
    PGPORT: parsed.port || "5432",
    PGUSER: decodeURIComponent(parsed.username || "proxora"),
    PGPASSWORD: decodeURIComponent(parsed.password),
    PGDATABASE: decodeURIComponent(parsed.pathname.slice(1) || "proxora"),
    PGCONNECT_TIMEOUT: "10",
  };
}

export async function dumpProxoraPostgres(): Promise<Buffer> {
  const { databaseUrl } = getEnv();
  return new Promise((resolve, reject) => {
    const child = spawn(
      "pg_dump",
      ["--no-password", "--no-owner", "--no-privileges", "--clean", "--if-exists"],
      { env: postgresEnvironment(databaseUrl) },
    );
    const chunks: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => err.push(Buffer.from(chunk)));
    child.on("error", (error) => {
      reject(
        new ValidationError(
          error.message.includes("ENOENT")
            ? "pg_dump is not installed in this image"
            : error.message,
        ),
      );
    });
    child.on("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(chunks));
        return;
      }
      reject(new ValidationError(Buffer.concat(err).toString("utf8").trim() || `pg_dump exited ${code}`));
    });
  });
}
