import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import authMigrationSql from "../migrations/0001_auth.sql?raw";
import {
  applyMigrationList,
  MigrationError,
  parseAndValidateMigration,
} from "../scripts/migrate-core.ts";
import { withPostgres } from "../src/db";

const BASE_URL = "http://localhost:8787";
const MCP_URL = `${BASE_URL}/mcp`;
const MCP_PROTOCOL_VERSION = "2026-07-28";

interface JsonRpcResponse<T = unknown> {
  jsonrpc: "2.0";
  id: number | string;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface ToolCallResultPayload {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

interface TestAccount {
  userId: string;
  orgId: string;
  token: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return toBase64Url(new Uint8Array(digest));
}

function extractSessionCookie(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) {
    throw new Error("Expected set-cookie header from Better Auth.");
  }
  return setCookie
    .split(/,(?=[^;]+=[^;]+)/)
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

async function applyAuthMigrationsOnce(): Promise<void> {
  const existing = await env.AUTH_DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user'",
  ).first();
  if (existing) {
    return;
  }
  const statements = authMigrationSql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await env.AUTH_DB.batch(statements.map((sql) => env.AUTH_DB.prepare(sql)));
}

let cachedClientId: string | undefined;

async function getTestClientId(): Promise<string> {
  if (cachedClientId) return cachedClientId;
  const res = await exports.default.fetch(
    `${BASE_URL}/api/auth/oauth2/register`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Vitest Sales MCP Client",
        redirect_uris: ["https://client.example.com/callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    },
  );
  if (res.status !== 201 && res.status !== 200) {
    throw new Error(`DCR registration failed (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as { client_id: string };
  cachedClientId = data.client_id;
  return cachedClientId;
}

async function createAccountWithToken(
  name: string,
  email: string,
): Promise<TestAccount> {
  const signUpRes = await exports.default.fetch(
    `${BASE_URL}/api/auth/sign-up/email`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        email,
        password: "Password1234!",
      }),
    },
  );
  if (!signUpRes.ok) {
    throw new Error(`Sign up failed (${signUpRes.status}): ${await signUpRes.text()}`);
  }
  const signUpJson = (await signUpRes.json()) as { user: { id: string } };
  const cookie = extractSessionCookie(signUpRes);

  const memberRow = await env.AUTH_DB.prepare(
    'SELECT "organizationId" FROM "member" WHERE "userId" = ? LIMIT 1',
  )
    .bind(signUpJson.user.id)
    .first<{ organizationId: string }>();
  if (!memberRow) {
    throw new Error("Expected personal company membership after sign-up.");
  }

  const clientId = await getTestClientId();
  const redirectUri = "https://client.example.com/callback";
  const verifier = `verifier-${crypto.randomUUID()}-${crypto.randomUUID()}`;
  const challenge = await sha256Base64Url(verifier);
  const authUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("scope", "openid profile email");
  authUrl.searchParams.set("state", crypto.randomUUID());
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("resource", MCP_URL);

  const authRes = await exports.default.fetch(authUrl.toString(), {
    method: "GET",
    headers: { Cookie: cookie },
    redirect: "manual",
  });
  const location = authRes.headers.get("location");
  if (!location) throw new Error("Missing Location from /oauth2/authorize.");
  const redirectLocation = new URL(location, BASE_URL);
  let code = redirectLocation.searchParams.get("code");

  if (!code && redirectLocation.pathname === "/consent") {
    const consentRes = await exports.default.fetch(
      `${BASE_URL}/api/auth/oauth2/consent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: cookie,
        },
        body: JSON.stringify({
          accept: true,
          oauth_query: redirectLocation.search.slice(1),
        }),
      },
    );
    const consentJson = (await consentRes.json()) as { url?: string };
    code = new URL(consentJson.url ?? "").searchParams.get("code");
  }
  if (!code) throw new Error("Missing authorization code.");

  const tokenRes = await exports.default.fetch(
    `${BASE_URL}/api/auth/oauth2/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
        resource: MCP_URL,
      }).toString(),
    },
  );
  const tokenData = (await tokenRes.json()) as { access_token: string };

  return {
    userId: signUpJson.user.id,
    orgId: memberRow.organizationId,
    token: tokenData.access_token,
  };
}

async function callMcpToolRaw(
  id: number,
  name: string,
  args: Record<string, unknown>,
  token: string,
): Promise<JsonRpcResponse<ToolCallResultPayload>> {
  const response = await exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: {
      Host: "localhost:8787",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: MCP_PROTOCOL_VERSION,
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    }),
  });

  if (response.status !== 200) {
    throw new Error(`Expected HTTP 200 from /mcp, got ${response.status}`);
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return (await response.json()) as JsonRpcResponse<ToolCallResultPayload>;
  }
  const sseText = await response.text();
  const dataLine = sseText.split("\n").find((line) => line.startsWith("data: "));
  if (!dataLine) {
    throw new Error(`Unexpected SSE response: ${sseText}`);
  }
  return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse<ToolCallResultPayload>;
}

async function callToolSuccess<T extends Record<string, unknown>>(
  id: number,
  name: string,
  args: Record<string, unknown>,
  token: string,
): Promise<T> {
  const res = await callMcpToolRaw(id, name, args, token);
  if (res.error || !res.result || res.result.isError) {
    throw new Error(
      `Tool ${name} failed: ${JSON.stringify(res.error ?? res.result)}`,
    );
  }
  return (res.result.structuredContent ?? {}) as T;
}

async function cloneDemoCompanyIntoOrg(targetOrgId: string): Promise<void> {
  const demoOrg = "org_demo_stockroom";
  await withPostgres(env, async (client) => {
    await client.query("BEGIN");
    try {
      await client.query(
        `INSERT INTO staging.flat_sales (
           org_id, order_id, order_date, line_no,
           customer_name, customer_email, customer_city,
           product_name, category_name, category_description,
           unit_price, quantity
         )
         SELECT $1, order_id, order_date, line_no,
                customer_name, customer_email, customer_city,
                product_name, category_name, category_description,
                unit_price, quantity
         FROM staging.flat_sales AS s
         WHERE s.org_id = $2
           AND NOT EXISTS (
             SELECT 1 FROM staging.flat_sales e
             WHERE e.org_id = $1 AND e.order_id = s.order_id AND e.line_no = s.line_no
           )`,
        [targetOrgId, demoOrg],
      );
      await client.query(
        `INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city)
         SELECT $1, customer_id, customer_name, customer_email, customer_city
         FROM public.customers WHERE org_id = $2
         ON CONFLICT (org_id, customer_id) DO NOTHING`,
        [targetOrgId, demoOrg],
      );
      await client.query(
        `INSERT INTO public.categories (org_id, category_id, category_name, category_description)
         SELECT $1, category_id, category_name, category_description
         FROM public.categories WHERE org_id = $2
         ON CONFLICT (org_id, category_id) DO NOTHING`,
        [targetOrgId, demoOrg],
      );
      await client.query(
        `INSERT INTO public.products (org_id, product_id, category_id, product_name, catalog_price)
         SELECT $1, product_id, category_id, product_name, catalog_price
         FROM public.products WHERE org_id = $2
         ON CONFLICT (org_id, product_id) DO NOTHING`,
        [targetOrgId, demoOrg],
      );
      await client.query(
        `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
         SELECT $1, order_id, customer_id, order_date
         FROM public.orders WHERE org_id = $2
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [targetOrgId, demoOrg],
      );
      await client.query(
        `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, unit_price, quantity)
         SELECT $1, order_id, line_no, product_id, unit_price, quantity
         FROM public.order_items WHERE org_id = $2
         ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
        [targetOrgId, demoOrg],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  });
}

async function cleanupTestOrg(orgId: string): Promise<void> {
  await withPostgres(env, async (client) => {
    await client.query("DELETE FROM public.order_items WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.orders WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.products WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.categories WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.customers WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM staging.flat_sales WHERE org_id = $1", [orgId]);
  });
}

describe("Step 05 Neon Postgres sales tools and constraints (workerd)", () => {
  let seededOrgUser: TestAccount;
  let isolatedOrgUser: TestAccount;

  beforeAll(async () => {
    if (!env.TEST_DATABASE_URL || env.TEST_DATABASE_URL.startsWith("REPLACE_WITH_")) {
      throw new Error("TEST_DATABASE_URL must be configured inside Vitest worker env.");
    }
    await applyAuthMigrationsOnce();
    seededOrgUser = await createAccountWithToken(
      "Nadia Sales",
      `nadia-${crypto.randomUUID().slice(0, 8)}@stockroom.test`,
    );
    isolatedOrgUser = await createAccountWithToken(
      "Tariq Other",
      `tariq-${crypto.randomUUID().slice(0, 8)}@stockroom.test`,
    );
    await cloneDemoCompanyIntoOrg(seededOrgUser.orgId);
  });

  afterAll(async () => {
    await cleanupTestOrg(seededOrgUser.orgId);
    await cleanupTestOrg(isolatedOrgUser.orgId);
  });

  it("connects to step-05-test Neon Postgres over TLS from inside workerd", async () => {
    const row = await withPostgres(env, async (client) => {
      const res = await client.query<{ ok: number; version_count: number }>(
        "SELECT 1 AS ok, (SELECT COUNT(*)::int FROM app_meta.schema_migrations) AS version_count",
      );
      return res.rows[0];
    });
    expect(row?.ok).toBe(1);
    expect(row?.version_count).toBeGreaterThanOrEqual(4);
  });

  it("describe_schema returns allowlisted metadata without business rows or app_meta", async () => {
    const full = await callToolSuccess<{
      tables: Array<{
        schema: string;
        table: string;
        stage: string;
        primaryKey: string[];
        foreignKeys: Array<{
          columns: string[];
          referencesSchema: string;
          referencesTable: string;
          referencesColumns: string[];
        }>;
        columns: Array<{ name: string; dataType: string }>;
      }>;
    }>(101, "describe_schema", {}, seededOrgUser.token);

    expect(full.tables).toHaveLength(10);
    const fullNames = full.tables.map((t) => `${t.schema}.${t.table}`);
    expect(fullNames).toEqual(
      expect.arrayContaining([
        "public.customers",
        "public.categories",
        "public.products",
        "public.orders",
        "public.order_items",
        "staging.flat_sales",
        "normalization_1nf.sales_lines",
        "normalization_2nf.orders",
      ]),
    );
    expect(fullNames.some((n) => n.startsWith("app_meta."))).toBe(false);

    const orderItems = full.tables.find(
      (t) => t.schema === "public" && t.table === "order_items",
    );
    expect(orderItems?.primaryKey).toEqual(["org_id", "order_id", "line_no"]);
    expect(orderItems?.foreignKeys).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          columns: ["org_id", "order_id"],
          referencesSchema: "public",
          referencesTable: "orders",
          referencesColumns: ["org_id", "order_id"],
        }),
        expect.objectContaining({
          columns: ["org_id", "product_id"],
          referencesSchema: "public",
          referencesTable: "products",
          referencesColumns: ["org_id", "product_id"],
        }),
      ]),
    );

    const serialized = JSON.stringify(full);
    expect(serialized).not.toContain("Greenleaf Grocers");
    expect(serialized).not.toContain("ORD-2026-001");

    const only3nf = await callToolSuccess<{ tables: Array<{ schema: string }> }>(
      102,
      "describe_schema",
      { includeEvolutionStages: false },
      seededOrgUser.token,
    );
    expect(only3nf.tables).toHaveLength(5);
    expect(only3nf.tables.every((t) => t.schema === "public")).toBe(true);
  });

  it("answers all 10 business questions accurately against 3NF fixture totals", async () => {
    const monthlyRev = await callToolSuccess<{
      rows: Array<{ month: string; order_count: number; units_sold: number; revenue: string }>;
    }>(
      201,
      "answer_business_question",
      { question: "monthly_revenue", limit: 12 },
      seededOrgUser.token,
    );
    expect(monthlyRev.rows).toHaveLength(12);
    expect(monthlyRev.rows[0]).toMatchObject({
      month: "2026-01",
      order_count: 2,
      units_sold: 16,
      revenue: "818.00",
    });
    expect(monthlyRev.rows.find((r) => r.month === "2026-10")).toMatchObject({
      order_count: 3,
      units_sold: 28,
      revenue: "1499.00",
    });

    const filteredOct = await callToolSuccess<{
      rows: Array<{ month: string; revenue: string }>;
    }>(
      202,
      "answer_business_question",
      { question: "monthly_revenue", year: 2026, month: "2026-10" },
      seededOrgUser.token,
    );
    expect(filteredOct.rows).toEqual([
      { month: "2026-10", order_count: 3, units_sold: 28, revenue: "1499.00" },
    ]);

    const topProducts = await callToolSuccess<{
      rows: Array<{
        product_name: string;
        current_catalog_price: string;
        units_sold: number;
        revenue: string;
      }>;
    }>(
      203,
      "answer_business_question",
      { question: "top_products" },
      seededOrgUser.token,
    );
    expect(topProducts.rows).toHaveLength(8);
    expect(topProducts.rows[0]).toMatchObject({
      product_name: "Barcode Scanner Pro",
      current_catalog_price: "159.00",
      units_sold: 18,
      revenue: "2612.00",
    });

    const bestCustomers = await callToolSuccess<{
      rows: Array<{
        customer_name: string;
        customer_city: string;
        order_count: number;
        total_spent: string;
      }>;
    }>(
      204,
      "answer_business_question",
      { question: "best_customers" },
      seededOrgUser.token,
    );
    expect(bestCustomers.rows).toHaveLength(6);
    expect(bestCustomers.rows[0]).toMatchObject({
      customer_name: "Greenleaf Grocers",
      customer_city: "Round Rock",
      order_count: 6,
      total_spent: "3348.00",
    });

    const byCategory = await callToolSuccess<{
      rows: Array<{ category_name: string; units_sold: number; revenue: string }>;
    }>(
      205,
      "answer_business_question",
      { question: "revenue_by_category" },
      seededOrgUser.token,
    );
    expect(byCategory.rows).toEqual([
      expect.objectContaining({
        category_name: "POS & Scanning Hardware",
        units_sold: 26,
        revenue: "4444.00",
      }),
      expect.objectContaining({
        category_name: "Shipping & Packaging",
        units_sold: 52,
        revenue: "2788.00",
      }),
      expect.objectContaining({
        category_name: "Warehouse Storage",
        units_sold: 45,
        revenue: "2348.50",
      }),
      expect.objectContaining({
        category_name: "Labels & Consumables",
        units_sold: 81,
        revenue: "1968.50",
      }),
    ]);

    const byCity = await callToolSuccess<{
      rows: Array<{ customer_city: string; customer_count: number; revenue: string }>;
    }>(
      206,
      "answer_business_question",
      { question: "revenue_by_city" },
      seededOrgUser.token,
    );
    expect(byCity.rows).toHaveLength(6);
    expect(byCity.rows[0]).toMatchObject({
      customer_city: "Round Rock",
      customer_count: 1,
      revenue: "3348.00",
    });

    const monthlyOrders = await callToolSuccess<{
      rows: Array<{ month: string; order_count: number; line_item_count: number }>;
    }>(
      207,
      "answer_business_question",
      { question: "monthly_order_count", limit: 12 },
      seededOrgUser.token,
    );
    expect(monthlyOrders.rows).toHaveLength(12);
    const totalLines = monthlyOrders.rows.reduce((sum, r) => sum + r.line_item_count, 0);
    expect(totalLines).toBe(42);

    const aov = await callToolSuccess<{
      rows: Array<{
        order_count: number;
        total_revenue: string;
        average_order_value: string;
      }>;
    }>(
      208,
      "answer_business_question",
      { question: "average_order_value" },
      seededOrgUser.token,
    );
    expect(aov.rows[0]).toMatchObject({
      order_count: 26,
      total_revenue: "11549.00",
      average_order_value: "444.19",
    });

    const unitsByProd = await callToolSuccess<{
      rows: Array<{ product_name: string; units_sold: number }>;
    }>(
      209,
      "answer_business_question",
      { question: "units_sold_by_product" },
      seededOrgUser.token,
    );
    expect(unitsByProd.rows[0]).toMatchObject({
      product_name: "Thermal Label Roll (1000ct)",
      units_sold: 61,
    });

    const beforeNoOrders = await callToolSuccess<{ rowCount: number }>(
      210,
      "answer_business_question",
      { question: "customers_without_orders" },
      seededOrgUser.token,
    );
    expect(beforeNoOrders.rowCount).toBe(0);

    const beforeNeverOrdered = await callToolSuccess<{ rowCount: number }>(
      211,
      "answer_business_question",
      { question: "products_never_ordered" },
      seededOrgUser.token,
    );
    expect(beforeNeverOrdered.rowCount).toBe(0);

    // Insert 1 prospect customer and 1 never-ordered product to verify anti-join questions.
    await withPostgres(env, async (client) => {
      await client.query(
        `INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city)
         VALUES ($1, 'cust_prospect_supply', 'Prospect Supply Co', 'lead@prospect.example', 'Boise')
         ON CONFLICT DO NOTHING`,
        [seededOrgUser.orgId],
      );
      await client.query(
        `INSERT INTO public.products (org_id, product_id, category_id, product_name, catalog_price)
         VALUES ($1, 'prod_pallet_jack', 'cat_warehouse_storage', 'Heavy Duty Pallet Jack', 495.00)
         ON CONFLICT DO NOTHING`,
        [seededOrgUser.orgId],
      );
    });

    const afterNoOrders = await callToolSuccess<{
      rows: Array<{ customer_name: string; customer_city: string }>;
    }>(
      212,
      "answer_business_question",
      { question: "customers_without_orders" },
      seededOrgUser.token,
    );
    expect(afterNoOrders.rows).toEqual([
      expect.objectContaining({
        customer_name: "Prospect Supply Co",
        customer_city: "Boise",
      }),
    ]);

    const afterNeverOrdered = await callToolSuccess<{
      rows: Array<{ product_name: string; catalog_price: string }>;
    }>(
      213,
      "answer_business_question",
      { question: "products_never_ordered" },
      seededOrgUser.token,
    );
    expect(afterNeverOrdered.rows).toEqual([
      expect.objectContaining({
        product_name: "Heavy Duty Pallet Jack",
        catalog_price: "495.00",
      }),
    ]);
  });

  it("compare_designs exposes flat staging anomalies versus 3NF accuracy", async () => {
    const cityCmp = await callToolSuccess<{
      stagingRowCount: number;
      normalizedRowCount: number;
      stagingRows: Array<{ customer_city: string }>;
      normalizedRows: Array<{ customer_city: string }>;
      anomaliesDetected: string[];
    }>(
      301,
      "compare_designs",
      { comparison: "revenue_by_city" },
      seededOrgUser.token,
    );
    expect(cityCmp.stagingRows.map((r) => r.customer_city)).toEqual(
      expect.arrayContaining(["Austin", "Austin, TX", "Round Rock", "Seattle", "Tacoma"]),
    );
    expect(cityCmp.normalizedRows.map((r) => r.customer_city)).not.toContain("Austin");
    expect(cityCmp.normalizedRows.map((r) => r.customer_city)).not.toContain("Seattle");
    expect(cityCmp.anomaliesDetected.length).toBeGreaterThanOrEqual(2);

    const productCmp = await callToolSuccess<{
      stagingRows: Array<{ product_name: string; bundled_cell_rows: number; parsed_revenue: string }>;
      normalizedRows: Array<{ product_name: string; revenue: string }>;
    }>(
      302,
      "compare_designs",
      { comparison: "top_products" },
      seededOrgUser.token,
    );
    const bundledRow = productCmp.stagingRows.find((r) =>
      r.product_name.includes(";"),
    );
    expect(bundledRow).toBeDefined();
    expect(bundledRow?.bundled_cell_rows).toBe(1);
    expect(bundledRow?.parsed_revenue).toBe("0.00");
    expect(
      productCmp.normalizedRows.some((r) => r.product_name.includes(";")),
    ).toBe(false);

    const dirCmp = await callToolSuccess<{
      stagingRowCount: number;
      normalizedRowCount: number;
    }>(
      303,
      "compare_designs",
      { comparison: "customer_directory" },
      seededOrgUser.token,
    );
    expect(dirCmp.stagingRowCount).toBe(9);
    // 6 seeded + 1 prospect added in previous test (or >= 6 canonical rows)
    expect(dirCmp.normalizedRowCount).toBeLessThan(dirCmp.stagingRowCount);

    const monthlyCmp = await callToolSuccess<{
      stagingRows: Array<{ month: string; skipped_bundled_rows: number; parsed_revenue: string }>;
      normalizedRows: Array<{ month: string; revenue: string }>;
    }>(
      304,
      "compare_designs",
      { comparison: "monthly_revenue" },
      seededOrgUser.token,
    );
    expect(monthlyCmp.stagingRows.find((r) => r.month === "2026-10")).toMatchObject({
      skipped_bundled_rows: 1,
      parsed_revenue: "873.00",
    });
    expect(monthlyCmp.normalizedRows.find((r) => r.month === "2026-10")).toMatchObject({
      revenue: "1499.00",
    });

    const categoryCmp = await callToolSuccess<{
      stagingRowCount: number;
      normalizedRowCount: number;
    }>(
      305,
      "compare_designs",
      { comparison: "revenue_by_category" },
      seededOrgUser.token,
    );
    expect(categoryCmp.stagingRowCount).toBeGreaterThan(4);
    expect(categoryCmp.normalizedRowCount).toBe(4);
  });

  it("enforces company isolation, composite FKs, CHECK constraints, and Zod validation", async () => {
    // 1. Second company with no seeded sales sees 0 rows.
    const emptyOrgRes = await callToolSuccess<{ rowCount: number; rows: unknown[] }>(
      401,
      "answer_business_question",
      { question: "best_customers" },
      isolatedOrgUser.token,
    );
    expect(emptyOrgRes.rowCount).toBe(0);
    expect(emptyOrgRes.rows).toEqual([]);

    // 2. Cross-company FK attempt fails in Postgres (code 23503).
    await expect(
      withPostgres(env, async (client) => {
        await client.query(
          `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
           VALUES ($1, 'ORD-CROSS-TENANT', 'cust_greenleaf_grocers', DATE '2026-12-01')`,
          [isolatedOrgUser.orgId],
        );
      }),
    ).rejects.toMatchObject({ code: "23503" });

    // 3. CHECK constraints reject negative unit_price and quantity <= 0 (code 23514).
    await expect(
      withPostgres(env, async (client) => {
        await client.query(
          `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, unit_price, quantity)
           VALUES ($1, 'ORD-2026-001', 99, 'prod_barcode_scanner_pro', -5.00, 1)`,
          [seededOrgUser.orgId],
        );
      }),
    ).rejects.toMatchObject({ code: "23514" });

    await expect(
      withPostgres(env, async (client) => {
        await client.query(
          `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, unit_price, quantity)
           VALUES ($1, 'ORD-2026-001', 99, 'prod_barcode_scanner_pro', 10.00, 0)`,
          [seededOrgUser.orgId],
        );
      }),
    ).rejects.toMatchObject({ code: "23514" });

    // 4. Zod rejects unknown question, injection-shaped month, and out-of-range limit.
    const badQuestion = await callMcpToolRaw(
      402,
      "answer_business_question",
      { question: "SELECT * FROM pg_shadow" },
      seededOrgUser.token,
    );
    expect(Boolean(badQuestion.error) || Boolean(badQuestion.result?.isError)).toBe(true);

    const badMonth = await callMcpToolRaw(
      403,
      "answer_business_question",
      { question: "monthly_revenue", month: "2026-10' OR '1'='1" },
      seededOrgUser.token,
    );
    expect(Boolean(badMonth.error) || Boolean(badMonth.result?.isError)).toBe(true);

    const badLimit = await callMcpToolRaw(
      404,
      "answer_business_question",
      { question: "top_products", limit: 999 },
      seededOrgUser.token,
    );
    expect(Boolean(badLimit.error) || Boolean(badLimit.result?.isError)).toBe(true);
  });

  it("migration runner rejects transaction statements, detects checksum tampering, and rolls back failed SQL", async () => {
    expect(() =>
      parseAndValidateMigration("001_bad.sql", "BEGIN;\nSELECT 1;\nCOMMIT;"),
    ).toThrow(MigrationError);

    const testSchema = `test_mig_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const lockKey = Math.floor(Math.random() * 1_000_000) + 100;

    await withPostgres(env, async (client) => {
      try {
        const m1 = parseAndValidateMigration(
          "001_init.sql",
          `CREATE TABLE "${testSchema}".items (id int PRIMARY KEY);`,
        );
        const applied1 = await applyMigrationList(client, [m1], {
          metaSchema: testSchema,
          advisoryLockKey: lockKey,
        });
        expect(applied1).toEqual(["001_init.sql"]);

        // Tamper with 001_init.sql after it was recorded.
        const m1Tampered = parseAndValidateMigration(
          "001_init.sql",
          `CREATE TABLE "${testSchema}".items (id bigint PRIMARY KEY);`,
        );
        await expect(
          applyMigrationList(client, [m1Tampered], {
            metaSchema: testSchema,
            advisoryLockKey: lockKey,
          }),
        ).rejects.toThrow(/edited|missing/i);

        // Failing migration 002 rolls back cleanly and is NOT recorded.
        const m2Failing = parseAndValidateMigration(
          "002_fail.sql",
          `CREATE TABLE "${testSchema}".partial_table (id int);
           SELECT * FROM "${testSchema}".nonexistent_table_xyz;`,
        );
        await expect(
          applyMigrationList(client, [m1, m2Failing], {
            metaSchema: testSchema,
            advisoryLockKey: lockKey,
          }),
        ).rejects.toThrow();

        const partialExists = await client.query<{ reg: string | null }>(
          "SELECT to_regclass($1)::text AS reg",
          [`${testSchema}.partial_table`],
        );
        expect(partialExists.rows[0]?.reg).toBeNull();

        const recorded = await client.query<{ version: string }>(
          `SELECT version FROM "${testSchema}".schema_migrations ORDER BY version`,
        );
        expect(recorded.rows.map((r) => Number(r.version))).toEqual([1]);
      } finally {
        await client.query(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`).catch(() => undefined);
      }
    });
  });
});
