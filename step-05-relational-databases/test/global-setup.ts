import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import type { TestProject } from "vitest/node";
import { loadSqlMigrations } from "../scripts/migrate.ts";
import { applyMigrationList } from "../scripts/migrate-core.ts";

declare module "vitest" {
  export interface ProvidedContext {
    testDatabaseUrl: string;
  }
}

const root = new URL("../", import.meta.url);

export default async function globalSetup(project: TestProject): Promise<void> {
  try {
    loadEnvFile(fileURLToPath(new URL(".dev.vars", root)));
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw new Error("Could not load .dev.vars for TEST_DATABASE_URL.");
    }
  }

  const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim();
  if (!testDatabaseUrl || testDatabaseUrl.startsWith("REPLACE_WITH_")) {
    throw new Error(
      "TEST_DATABASE_URL is required for Vitest Postgres integration tests; configure it in .dev.vars or environment.",
    );
  }

  const migrations = await loadSqlMigrations(new URL("db/migrations/", root));
  const client = new Client({
    connectionString: testDatabaseUrl,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 60_000,
    query_timeout: 65_000,
  });
  client.on("error", () => console.error("Postgres test migration connection interrupted."));

  try {
    await client.connect();
    await applyMigrationList(client, migrations);
  } finally {
    await client.end().catch(() => undefined);
  }

  project.provide("testDatabaseUrl", testDatabaseUrl);
}
