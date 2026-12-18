import { readdir, readFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "pg";
import {
  applyMigrationList,
  MigrationError,
  type MigrationInput,
  parseAndValidateMigration,
} from "./migrate-core.ts";

const root = new URL("../", import.meta.url);

function targetVersion(args: string[]): number {
  if (args.length === 0) return Infinity;
  if (args.length !== 2 || args[0] !== "--to" || !/^\d+$/.test(args[1]!)) {
    throw new MigrationError("Usage: npm run db:migrate -- [--to NN]");
  }
  const version = Number(args[1]);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new MigrationError("Migration target must be a positive safe integer.");
  }
  return version;
}

export async function loadSqlMigrations(directory: URL): Promise<MigrationInput[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const migrations: MigrationInput[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".sql")) continue;
    const sql = await readFile(new URL(entry.name, directory), "utf8");
    migrations.push(parseAndValidateMigration(entry.name, sql));
  }
  return migrations.sort((a, b) => a.version - b.version);
}

async function migrate(): Promise<void> {
  const target = targetVersion(process.argv.slice(2));
  try {
    // Explicit environment variables win over the ignored local file.
    loadEnvFile(fileURLToPath(new URL(".dev.vars", root)));
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw new MigrationError("Could not load local database configuration.");
    }
  }
  const connectionString =
    process.env.DATABASE_MIGRATION_URL?.trim() || process.env.DATABASE_URL?.trim();
  if (!connectionString || connectionString.startsWith("REPLACE_WITH_")) {
    throw new MigrationError("Set DATABASE_MIGRATION_URL or DATABASE_URL before migrating.");
  }

  const migrations = await loadSqlMigrations(new URL("db/migrations/", root));
  if (migrations.length === 0) {
    console.log("No numbered SQL migrations found; no database connection opened.");
    return;
  }

  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 60_000,
    query_timeout: 65_000,
  });
  client.on("error", () => console.error("Postgres migration connection interrupted."));
  try {
    await client.connect();
    const appliedNow = await applyMigrationList(client, migrations, { target });
    for (const filename of appliedNow) {
      console.log(`Applied ${filename}`);
    }
    console.log("Migrations are up to date.");
  } finally {
    await client.end().catch(() => console.error("Could not close migration connection cleanly."));
  }
}

const isEntryPoint =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
  // Avoid printing driver errors, which can contain credentials or SQL data.
  migrate().catch((error: unknown) => {
    console.error(
      error instanceof MigrationError
        ? error.message
        : "Migration failed; check database access and the pending SQL file.",
    );
    process.exitCode = 1;
  });
}
