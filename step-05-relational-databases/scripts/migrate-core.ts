import { createHash } from "node:crypto";
import type { Client } from "pg";

export class MigrationError extends Error {}

export interface MigrationInput {
  version: number;
  filename: string;
  sql: string;
  checksum: string;
}

export interface ApplyMigrationsOptions {
  target?: number;
  metaSchema?: string;
  advisoryLockKey?: number;
}

const IDENTIFIER_PATTERN = /^[a-z_][a-z0-9_]*$/;

export function parseAndValidateMigration(filename: string, sql: string): MigrationInput {
  const match = /^(\d+)_[a-z0-9_-]+\.sql$/.exec(filename);
  if (!match) {
    throw new MigrationError(`Invalid migration filename: ${filename}`);
  }
  const version = Number(match[1]);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new MigrationError("Migration versions must be unique positive safe integers.");
  }
  // The runner owns transactions; reject explicit transaction boundaries.
  if (/^\s*(BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK)\b/im.test(sql)) {
    throw new MigrationError(`Migration must not control transactions: ${filename}`);
  }
  return {
    version,
    filename,
    sql,
    checksum: createHash("sha256").update(sql).digest("hex"),
  };
}

export async function applyMigrationList(
  client: Client,
  rawMigrations: MigrationInput[],
  options: ApplyMigrationsOptions = {},
): Promise<string[]> {
  const target = options.target ?? Infinity;
  const metaSchema = options.metaSchema ?? "app_meta";
  const advisoryLockKey = options.advisoryLockKey ?? 1;

  if (!IDENTIFIER_PATTERN.test(metaSchema)) {
    throw new MigrationError("Invalid metadata schema name.");
  }

  const versions = new Set<number>();
  for (const item of rawMigrations) {
    if (!Number.isSafeInteger(item.version) || item.version < 1 || versions.has(item.version)) {
      throw new MigrationError("Migration versions must be unique positive safe integers.");
    }
    versions.add(item.version);
  }

  const migrations = [...rawMigrations].sort((a, b) => a.version - b.version);
  if (target !== Infinity && !versions.has(target)) {
    throw new MigrationError("Requested target migration does not exist.");
  }
  if (migrations.length === 0) {
    return [];
  }

  let transaction = false;
  const appliedNow: string[] = [];

  try {
    // A session lock spans all per-migration transactions and releases on disconnect.
    const lock = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(51705, $1) AS locked",
      [advisoryLockKey],
    );
    if (!lock.rows[0]?.locked) {
      throw new MigrationError("Another migration runner is active.");
    }

    await client.query("BEGIN");
    transaction = true;
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${metaSchema}"`);
    await client.query(`CREATE TABLE IF NOT EXISTS "${metaSchema}".schema_migrations (
      version bigint PRIMARY KEY,
      filename text NOT NULL UNIQUE,
      checksum text NOT NULL CHECK (length(checksum) = 64),
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const applied = await client.query<{ version: string; filename: string; checksum: string }>(
      `SELECT version, filename, checksum FROM "${metaSchema}".schema_migrations ORDER BY version`,
    );
    const appliedVersions = new Set(applied.rows.map((row) => Number(row.version)));
    for (const row of applied.rows) {
      const migration = migrations.find((item) => item.version === Number(row.version));
      if (!migration || migration.filename !== row.filename || migration.checksum !== row.checksum) {
        throw new MigrationError(
          "Applied migration is missing or has been edited; restore the original file.",
        );
      }
    }
    const highestApplied = Math.max(0, ...appliedVersions);
    if (highestApplied > target) {
      throw new MigrationError("Database is beyond --to; downgrades are not supported.");
    }
    if (
      migrations.some(
        (item) => item.version < highestApplied && !appliedVersions.has(item.version),
      )
    ) {
      throw new MigrationError(
        "Cannot insert an earlier migration after later versions have run.",
      );
    }
    await client.query("COMMIT");
    transaction = false;

    for (const migration of migrations) {
      if (migration.version > target || appliedVersions.has(migration.version)) {
        continue;
      }
      await client.query("BEGIN");
      transaction = true;
      await client.query(migration.sql);
      await client.query(
        `INSERT INTO "${metaSchema}".schema_migrations (version, filename, checksum) VALUES ($1, $2, $3)`,
        [migration.version, migration.filename, migration.checksum],
      );
      await client.query("COMMIT");
      transaction = false;
      appliedNow.push(migration.filename);
    }

    return appliedNow;
  } finally {
    if (transaction) {
      await client.query("ROLLBACK").catch(() => undefined);
    }
  }
}
