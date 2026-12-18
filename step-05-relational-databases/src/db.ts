import { Client } from "pg";

/** Never include driver error messages: they may contain credentials or SQL. */
export function logDatabaseError(): void {
  console.error("Postgres connection failed or closed unexpectedly.");
}

export async function withPostgres<T>(
  env: Pick<Env, "DATABASE_URL">,
  operation: (client: Client) => Promise<T>,
): Promise<T> {
  if (!env.DATABASE_URL || env.DATABASE_URL.startsWith("REPLACE_WITH_")) {
    throw new Error("Configure DATABASE_URL before using Postgres.");
  }
  const client = new Client({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 30_000,
    query_timeout: 35_000,
  });
  let closing = false;
  client.on("error", () => {
    if (!closing) {
      logDatabaseError();
    }
  });
  try {
    await client.connect();
    return await operation(client);
  } finally {
    closing = true;
    await client.end().catch(logDatabaseError);
  }
}
