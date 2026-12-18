import { execFile } from "node:child_process";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "pg";

const execFileAsync = promisify(execFile);
const root = new URL("../", import.meta.url);
const DEMO_ORG_ID = "org_demo_stockroom";
const AUTH_DB_NAME = "learn-mcp-step-05-auth";

class SeedError extends Error {}

interface SeedTarget {
  orgId: string;
  sourceLabel: string;
}

interface D1MembershipRow {
  email: string;
  org_id: string;
  org_name: string;
  active_org_id: string | null;
}

interface WranglerD1Response {
  results?: D1MembershipRow[];
}

function parseCliArgs(args: string[]): {
  orgId?: string;
  email?: string;
  remote: boolean;
} {
  let orgId: string | undefined;
  let email: string | undefined;
  let remote = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--org") {
      const value = args[i + 1]?.trim();
      if (!value || value.startsWith("--")) {
        throw new SeedError("Usage: npm run db:seed -- (--org <orgId> | --email <email> [--remote])");
      }
      orgId = value;
      i += 1;
    } else if (arg === "--email") {
      const value = args[i + 1]?.trim();
      if (!value || value.startsWith("--")) {
        throw new SeedError("Usage: npm run db:seed -- (--org <orgId> | --email <email> [--remote])");
      }
      email = value;
      i += 1;
    } else if (arg === "--remote") {
      remote = true;
    } else {
      throw new SeedError(`Unknown argument: ${arg}. Usage: npm run db:seed -- (--org <orgId> | --email <email> [--remote])`);
    }
  }

  if ((orgId && email) || (!orgId && !email)) {
    throw new SeedError("Provide exactly one of --org <orgId> or --email <email>.");
  }

  return { orgId, email, remote };
}

async function resolveOrgFromD1(email: string, remote: boolean): Promise<SeedTarget> {
  const wranglerBin = fileURLToPath(new URL("node_modules/wrangler/bin/wrangler.js", root));
  const query = [
    'SELECT u."email" AS email, m."organizationId" AS org_id, o."name" AS org_name, s."activeOrganizationId" AS active_org_id',
    'FROM "user" u',
    'INNER JOIN "member" m ON m."userId" = u."id"',
    'INNER JOIN "organization" o ON o."id" = m."organizationId"',
    'LEFT JOIN "session" s ON s."userId" = u."id"',
    'ORDER BY s."expiresAt" DESC, m."createdAt" ASC',
  ].join(" ");

  let stdout: string;
  try {
    const result = await execFileAsync(
      process.execPath,
      [
        wranglerBin,
        "d1",
        "execute",
        AUTH_DB_NAME,
        remote ? "--remote" : "--local",
        "--json",
        "--command",
        query,
      ],
      { cwd: fileURLToPath(root), timeout: 30_000 },
    );
    stdout = result.stdout;
  } catch {
    throw new SeedError(
      `Could not query ${remote ? "remote" : "local"} D1 (${AUTH_DB_NAME}) for user company membership.`,
    );
  }

  let parsed: WranglerD1Response[];
  try {
    parsed = JSON.parse(stdout) as WranglerD1Response[];
  } catch {
    throw new SeedError("Unexpected non-JSON response from wrangler d1 execute.");
  }

  const rows = parsed[0]?.results ?? [];
  const normalizedEmail = email.toLowerCase();
  const matches = rows.filter((row) => row.email.toLowerCase() === normalizedEmail);
  if (matches.length === 0) {
    throw new SeedError(
      `No signed-in company membership found in ${remote ? "remote" : "local"} D1 for ${email}.`,
    );
  }

  const activeMatch = matches.find(
    (row) => row.active_org_id !== null && row.active_org_id === row.org_id,
  );
  const chosen = activeMatch ?? matches[0]!;
  return {
    orgId: chosen.org_id,
    sourceLabel: `${email} -> ${chosen.org_name} (${chosen.org_id})`,
  };
}

async function seed(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  try {
    // Explicit environment variables win over the ignored local file.
    loadEnvFile(fileURLToPath(new URL(".dev.vars", root)));
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw new SeedError("Could not load local database configuration.");
    }
  }

  const connectionString =
    process.env.DATABASE_MIGRATION_URL?.trim() || process.env.DATABASE_URL?.trim();
  if (!connectionString || connectionString.startsWith("REPLACE_WITH_")) {
    throw new SeedError("Set DATABASE_MIGRATION_URL or DATABASE_URL before seeding.");
  }

  const target: SeedTarget = options.orgId
    ? { orgId: options.orgId, sourceLabel: options.orgId }
    : await resolveOrgFromD1(options.email!, options.remote);

  if (target.orgId === DEMO_ORG_ID) {
    console.log(`Target company ${DEMO_ORG_ID} already holds the demo dataset; nothing to clone.`);
    return;
  }

  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 60_000,
    query_timeout: 65_000,
  });
  client.on("error", () => console.error("Postgres seed connection interrupted."));

  let inTransaction = false;
  try {
    await client.connect();
    await client.query("BEGIN");
    inTransaction = true;

    const demoCheck = await client.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM public.orders WHERE org_id = $1",
      [DEMO_ORG_ID],
    );
    if (Number(demoCheck.rows[0]?.count ?? "0") === 0) {
      throw new SeedError("Demo dataset is missing; run npm run db:migrate first.");
    }

    const stagingResult = await client.query(
      `INSERT INTO staging.flat_sales (
         org_id, order_id, order_date, line_no,
         customer_name, customer_email, customer_city,
         product_name, category_name, category_description,
         unit_price, quantity
       )
       SELECT
         $1, s.order_id, s.order_date, s.line_no,
         s.customer_name, s.customer_email, s.customer_city,
         s.product_name, s.category_name, s.category_description,
         s.unit_price, s.quantity
       FROM staging.flat_sales AS s
       WHERE s.org_id = $2
         AND NOT EXISTS (
           SELECT 1
           FROM staging.flat_sales AS existing
           WHERE existing.org_id = $1
             AND existing.order_id = s.order_id
             AND existing.line_no = s.line_no
         )`,
      [target.orgId, DEMO_ORG_ID],
    );

    const lines1nfResult = await client.query(
      `INSERT INTO normalization_1nf.sales_lines (
         org_id, order_id, line_no, order_date,
         customer_name, customer_email, customer_city,
         product_name, category_name, category_description,
         unit_price, quantity
       )
       SELECT
         $1, s.order_id, s.line_no, s.order_date,
         s.customer_name, s.customer_email, s.customer_city,
         s.product_name, s.category_name, s.category_description,
         s.unit_price, s.quantity
       FROM normalization_1nf.sales_lines AS s
       WHERE s.org_id = $2
       ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
      [target.orgId, DEMO_ORG_ID],
    );

    const orders2nfResult = await client.query(
      `INSERT INTO normalization_2nf.orders (
         org_id, order_id, order_date,
         customer_name, customer_email, customer_city
       )
       SELECT
         $1, o.order_id, o.order_date,
         o.customer_name, o.customer_email, o.customer_city
       FROM normalization_2nf.orders AS o
       WHERE o.org_id = $2
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [target.orgId, DEMO_ORG_ID],
    );

    const products2nfResult = await client.query(
      `INSERT INTO normalization_2nf.products (
         org_id, product_id, product_name, catalog_price,
         category_name, category_description
       )
       SELECT
         $1, p.product_id, p.product_name, p.catalog_price,
         p.category_name, p.category_description
       FROM normalization_2nf.products AS p
       WHERE p.org_id = $2
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [target.orgId, DEMO_ORG_ID],
    );

    const items2nfResult = await client.query(
      `INSERT INTO normalization_2nf.order_items (
         org_id, order_id, line_no, product_id, unit_price, quantity
       )
       SELECT
         $1, oi.order_id, oi.line_no, oi.product_id, oi.unit_price, oi.quantity
       FROM normalization_2nf.order_items AS oi
       WHERE oi.org_id = $2
       ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
      [target.orgId, DEMO_ORG_ID],
    );

    const customersResult = await client.query(
      `INSERT INTO public.customers (
         org_id, customer_id, customer_name, customer_email, customer_city
       )
       SELECT
         $1, c.customer_id, c.customer_name, c.customer_email, c.customer_city
       FROM public.customers AS c
       WHERE c.org_id = $2
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [target.orgId, DEMO_ORG_ID],
    );

    const categoriesResult = await client.query(
      `INSERT INTO public.categories (
         org_id, category_id, category_name, category_description
       )
       SELECT
         $1, c.category_id, c.category_name, c.category_description
       FROM public.categories AS c
       WHERE c.org_id = $2
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [target.orgId, DEMO_ORG_ID],
    );

    const productsResult = await client.query(
      `INSERT INTO public.products (
         org_id, product_id, category_id, product_name, catalog_price
       )
       SELECT
         $1, p.product_id, p.category_id, p.product_name, p.catalog_price
       FROM public.products AS p
       WHERE p.org_id = $2
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [target.orgId, DEMO_ORG_ID],
    );

    const ordersResult = await client.query(
      `INSERT INTO public.orders (
         org_id, order_id, customer_id, order_date
       )
       SELECT
         $1, o.order_id, o.customer_id, o.order_date
       FROM public.orders AS o
       WHERE o.org_id = $2
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [target.orgId, DEMO_ORG_ID],
    );

    const orderItemsResult = await client.query(
      `INSERT INTO public.order_items (
         org_id, order_id, line_no, product_id, unit_price, quantity
       )
       SELECT
         $1, oi.order_id, oi.line_no, oi.product_id, oi.unit_price, oi.quantity
       FROM public.order_items AS oi
       WHERE oi.org_id = $2
       ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
      [target.orgId, DEMO_ORG_ID],
    );

    await client.query("COMMIT");
    inTransaction = false;

    console.log(`Seeded demo sales data for ${target.sourceLabel}:`);
    console.log(
      JSON.stringify(
        {
          "staging.flat_sales": stagingResult.rowCount ?? 0,
          "normalization_1nf.sales_lines": lines1nfResult.rowCount ?? 0,
          "normalization_2nf.orders": orders2nfResult.rowCount ?? 0,
          "normalization_2nf.products": products2nfResult.rowCount ?? 0,
          "normalization_2nf.order_items": items2nfResult.rowCount ?? 0,
          "public.customers": customersResult.rowCount ?? 0,
          "public.categories": categoriesResult.rowCount ?? 0,
          "public.products": productsResult.rowCount ?? 0,
          "public.orders": ordersResult.rowCount ?? 0,
          "public.order_items": orderItemsResult.rowCount ?? 0,
        },
        null,
        2,
      ),
    );
  } finally {
    if (inTransaction) await client.query("ROLLBACK").catch(() => undefined);
    await client.end().catch(() => console.error("Could not close seed connection cleanly."));
  }
}

// Avoid printing driver errors, which can contain credentials or SQL data.
seed().catch((error: unknown) => {
  console.error(
    error instanceof SeedError
      ? error.message
      : "Seed failed; check database access and migration status.",
  );
  process.exitCode = 1;
});
