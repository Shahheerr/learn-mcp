import type { Client } from "pg";
import { z } from "zod";
import { withPostgres } from "./db";

export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
  "monthly_order_count",
  "average_order_value",
  "units_sold_by_product",
  "customers_without_orders",
  "products_never_ordered",
] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];

export const DESIGN_COMPARISONS = [
  "revenue_by_city",
  "top_products",
  "revenue_by_category",
  "customer_directory",
  "monthly_revenue",
] as const;

export type DesignComparison = (typeof DESIGN_COMPARISONS)[number];

export const describeSchemaInputSchema = z.object({
  includeEvolutionStages: z
    .boolean()
    .optional()
    .describe(
      "When true (default), also include staging.flat_sales, normalization_1nf.sales_lines, and normalization_2nf tables alongside the 3NF public tables.",
    ),
});

export const columnMetadataSchema = z.object({
  name: z.string(),
  dataType: z.string(),
  nullable: z.boolean(),
  isPrimaryKey: z.boolean(),
});

export const foreignKeyMetadataSchema = z.object({
  constraintName: z.string(),
  columns: z.array(z.string()),
  referencesSchema: z.string(),
  referencesTable: z.string(),
  referencesColumns: z.array(z.string()),
});

export const tableMetadataSchema = z.object({
  schema: z.string(),
  table: z.string(),
  stage: z.enum(["3nf", "staging", "1nf", "2nf"]),
  purpose: z.string(),
  primaryKey: z.array(z.string()),
  foreignKeys: z.array(foreignKeyMetadataSchema),
  columns: z.array(columnMetadataSchema),
});

export const describeSchemaOutputSchema = z.object({
  tables: z.array(tableMetadataSchema),
  designNotes: z.array(z.string()),
});

export const answerBusinessQuestionInputSchema = z.object({
  question: z
    .enum(BUSINESS_QUESTIONS)
    .describe("One of the ten supported fixed, parameterized business questions."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(25)
    .optional()
    .describe("Maximum number of rows to return (1-25, default 10)."),
  year: z
    .number()
    .int()
    .min(2000)
    .max(2100)
    .optional()
    .describe("Optional 4-digit calendar year filter, e.g. 2026."),
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/, "Month must use YYYY-MM format (for example '2026-11').")
    .optional()
    .describe("Optional YYYY-MM month filter, e.g. '2026-11'."),
});

const resultValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const resultRowSchema = z.record(z.string(), resultValueSchema);

export const answerBusinessQuestionOutputSchema = z.object({
  organizationId: z.string(),
  question: z.enum(BUSINESS_QUESTIONS),
  filtersApplied: z.object({
    limit: z.number().int(),
    year: z.number().int().nullable(),
    month: z.string().nullable(),
  }),
  rowCount: z.number().int(),
  rows: z.array(resultRowSchema),
  notes: z.string(),
});

export const compareDesignsInputSchema = z.object({
  comparison: z
    .enum(DESIGN_COMPARISONS)
    .describe("Which fixed question to compare across staging.flat_sales and the 3NF public tables."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(25)
    .optional()
    .describe("Maximum rows returned per side (1-25, default 15)."),
});

export const compareDesignsOutputSchema = z.object({
  organizationId: z.string(),
  comparison: z.enum(DESIGN_COMPARISONS),
  limit: z.number().int(),
  stagingRowCount: z.number().int(),
  normalizedRowCount: z.number().int(),
  stagingRows: z.array(resultRowSchema),
  normalizedRows: z.array(resultRowSchema),
  anomaliesDetected: z.array(z.string()),
});

export type DescribeSchemaInput = z.infer<typeof describeSchemaInputSchema>;
export type DescribeSchemaOutput = z.infer<typeof describeSchemaOutputSchema>;
export type AnswerBusinessQuestionInput = z.infer<typeof answerBusinessQuestionInputSchema>;
export type AnswerBusinessQuestionOutput = z.infer<typeof answerBusinessQuestionOutputSchema>;
export type CompareDesignsInput = z.infer<typeof compareDesignsInputSchema>;
export type CompareDesignsOutput = z.infer<typeof compareDesignsOutputSchema>;

type TableStage = "3nf" | "staging" | "1nf" | "2nf";

interface AllowlistedTable {
  schema: string;
  table: string;
  stage: TableStage;
  purpose: string;
}

const ALLOWLISTED_TABLES: readonly AllowlistedTable[] = [
  {
    schema: "public",
    table: "customers",
    stage: "3nf",
    purpose: "Canonical customer directory per company (reconciled city, unique email per org_id).",
  },
  {
    schema: "public",
    table: "categories",
    stage: "3nf",
    purpose: "Product categories and descriptions, removing transitive dependency from products.",
  },
  {
    schema: "public",
    table: "products",
    stage: "3nf",
    purpose: "Product catalog per company with current catalog_price and FK to categories.",
  },
  {
    schema: "public",
    table: "orders",
    stage: "3nf",
    purpose: "Order headers per company linking order_id and order_date to a single customer.",
  },
  {
    schema: "public",
    table: "order_items",
    stage: "3nf",
    purpose: "Order lines with composite PK (org_id, order_id, line_no) and sale-time unit_price copy.",
  },
  {
    schema: "staging",
    table: "flat_sales",
    stage: "staging",
    purpose: "Unnormalized spreadsheet staging table with repeated customer/product columns and bundled cells.",
  },
  {
    schema: "normalization_1nf",
    table: "sales_lines",
    stage: "1nf",
    purpose: "1NF atomic sales lines after splitting multi-product cells into separate rows.",
  },
  {
    schema: "normalization_2nf",
    table: "orders",
    stage: "2nf",
    purpose: "2NF order headers (still carries customer_city transitively via customer_email).",
  },
  {
    schema: "normalization_2nf",
    table: "products",
    stage: "2nf",
    purpose: "2NF product catalog (still carries category_description transitively via category_name).",
  },
  {
    schema: "normalization_2nf",
    table: "order_items",
    stage: "2nf",
    purpose: "2NF order line items referencing normalization_2nf.orders and normalization_2nf.products.",
  },
];

interface DateFilter {
  clause: string;
  params: unknown[];
}

function buildOrderDateFilter(
  alias: string,
  startParamIndex: number,
  year?: number,
  month?: string,
): DateFilter {
  const predicates: string[] = [];
  const params: unknown[] = [];
  let idx = startParamIndex;

  if (year !== undefined) {
    predicates.push(`EXTRACT(YEAR FROM ${alias}.order_date)::int = $${idx}`);
    params.push(year);
    idx += 1;
  }
  if (month !== undefined) {
    predicates.push(`to_char(${alias}.order_date, 'YYYY-MM') = $${idx}`);
    params.push(month);
    idx += 1;
  }

  return {
    clause: predicates.length > 0 ? ` AND ${predicates.join(" AND ")}` : "",
    params,
  };
}

interface ColumnRow {
  table_schema: string;
  table_name: string;
  column_name: string;
  data_type: string;
  is_nullable: string;
}

interface PrimaryKeyRow {
  table_schema: string;
  table_name: string;
  columns: string[];
}

interface ForeignKeyRow {
  table_schema: string;
  table_name: string;
  constraint_name: string;
  columns: string[];
  ref_schema: string;
  ref_table: string;
  ref_columns: string[];
}

export async function describeSalesSchema(
  env: Pick<Env, "DATABASE_URL">,
  input: DescribeSchemaInput,
): Promise<DescribeSchemaOutput> {
  const includeEvolution = input.includeEvolutionStages ?? true;
  const targetTables = includeEvolution
    ? ALLOWLISTED_TABLES
    : ALLOWLISTED_TABLES.filter((t) => t.stage === "3nf");

  const schemas = targetTables.map((t) => t.schema);
  const tableNames = targetTables.map((t) => t.table);

  return withPostgres(env, async (client) => {
    const colResult = await client.query<ColumnRow>(
      `WITH allowlisted AS (
         SELECT s AS table_schema, t AS table_name, ord
         FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS a(s, t, ord)
       )
       SELECT
         c.table_schema,
         c.table_name,
         c.column_name,
         CASE
           WHEN c.data_type = 'numeric' AND c.numeric_precision IS NOT NULL
             THEN 'numeric(' || c.numeric_precision || ',' || c.numeric_scale || ')'
           ELSE c.udt_name
         END AS data_type,
         c.is_nullable
       FROM information_schema.columns AS c
       INNER JOIN allowlisted AS a
         ON a.table_schema = c.table_schema
        AND a.table_name = c.table_name
       ORDER BY a.ord, c.ordinal_position`,
      [schemas, tableNames],
    );

    const pkResult = await client.query<PrimaryKeyRow>(
      `WITH allowlisted AS (
         SELECT s AS table_schema, t AS table_name
         FROM unnest($1::text[], $2::text[]) AS a(s, t)
       )
       SELECT
         ns.nspname AS table_schema,
         cls.relname AS table_name,
         ARRAY_AGG(att.attname::text ORDER BY keys.ord) AS columns
       FROM pg_constraint AS con
       INNER JOIN pg_class AS cls ON cls.oid = con.conrelid
       INNER JOIN pg_namespace AS ns ON ns.oid = cls.relnamespace
       INNER JOIN allowlisted AS a
         ON a.table_schema = ns.nspname
        AND a.table_name = cls.relname
       CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS keys(attnum, ord)
       INNER JOIN pg_attribute AS att
         ON att.attrelid = cls.oid
        AND att.attnum = keys.attnum
       WHERE con.contype = 'p'
       GROUP BY ns.nspname, cls.relname`,
      [schemas, tableNames],
    );

    const fkResult = await client.query<ForeignKeyRow>(
      `WITH allowlisted AS (
         SELECT s AS table_schema, t AS table_name
         FROM unnest($1::text[], $2::text[]) AS a(s, t)
       )
       SELECT
         ns.nspname AS table_schema,
         cls.relname AS table_name,
         con.conname AS constraint_name,
         ARRAY_AGG(src_att.attname::text ORDER BY fk.ord) AS columns,
         ref_ns.nspname AS ref_schema,
         ref_cls.relname AS ref_table,
         ARRAY_AGG(ref_att.attname::text ORDER BY fk.ord) AS ref_columns
       FROM pg_constraint AS con
       INNER JOIN pg_class AS cls ON cls.oid = con.conrelid
       INNER JOIN pg_namespace AS ns ON ns.oid = cls.relnamespace
       INNER JOIN allowlisted AS a
         ON a.table_schema = ns.nspname
        AND a.table_name = cls.relname
       INNER JOIN pg_class AS ref_cls ON ref_cls.oid = con.confrelid
       INNER JOIN pg_namespace AS ref_ns ON ref_ns.oid = ref_cls.relnamespace
       CROSS JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS fk(src_attnum, ref_attnum, ord)
       INNER JOIN pg_attribute AS src_att
         ON src_att.attrelid = cls.oid
        AND src_att.attnum = fk.src_attnum
       INNER JOIN pg_attribute AS ref_att
         ON ref_att.attrelid = ref_cls.oid
        AND ref_att.attnum = fk.ref_attnum
       WHERE con.contype = 'f'
       GROUP BY ns.nspname, cls.relname, con.conname, ref_ns.nspname, ref_cls.relname
       ORDER BY ns.nspname, cls.relname, con.conname`,
      [schemas, tableNames],
    );

    const tables = targetTables.map((spec) => {
      const key = `${spec.schema}.${spec.table}`;
      const pkRow = pkResult.rows.find(
        (r) => `${r.table_schema}.${r.table_name}` === key,
      );
      const pkCols = pkRow?.columns ?? [];
      const pkSet = new Set(pkCols);

      const columns = colResult.rows
        .filter((r) => `${r.table_schema}.${r.table_name}` === key)
        .map((r) => ({
          name: r.column_name,
          dataType: r.data_type,
          nullable: r.is_nullable === "YES",
          isPrimaryKey: pkSet.has(r.column_name),
        }));

      const foreignKeys = fkResult.rows
        .filter((r) => `${r.table_schema}.${r.table_name}` === key)
        .map((r) => ({
          constraintName: r.constraint_name,
          columns: r.columns,
          referencesSchema: r.ref_schema,
          referencesTable: r.ref_table,
          referencesColumns: r.ref_columns,
        }));

      return {
        schema: spec.schema,
        table: spec.table,
        stage: spec.stage,
        purpose: spec.purpose,
        primaryKey: pkCols,
        foreignKeys,
        columns,
      };
    });

    return {
      tables,
      designNotes: [
        "Every table uses org_id as the leading column of its composite primary key and foreign keys, preventing cross-company joins or references in Postgres itself.",
        "public.order_items.unit_price is an intentional sale-time price copy separate from public.products.catalog_price so historical revenue stays fixed when catalog prices change.",
        "Only allowlisted sales schemas and tables are exposed; internal migration metadata and raw business rows are never returned by describe_schema.",
      ],
    };
  });
}

async function executeQuestionQuery(
  client: Client,
  orgId: string,
  input: AnswerBusinessQuestionInput,
): Promise<{ rows: Array<Record<string, string | number | boolean | null>>; notes: string }> {
  const limit = input.limit ?? 10;
  const dateFilter = buildOrderDateFilter("o", 2, input.year, input.month);

  switch (input.question) {
    case "monthly_revenue": {
      const limitParam = `$${2 + dateFilter.params.length}`;
      const res = await client.query(
        `SELECT
           to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
           COUNT(DISTINCT o.order_id)::int AS order_count,
           COALESCE(SUM(oi.quantity), 0)::int AS units_sold,
           COALESCE(SUM(oi.unit_price * oi.quantity), 0)::numeric(12, 2)::text AS revenue
         FROM public.orders AS o
         INNER JOIN public.order_items AS oi
           ON oi.org_id = o.org_id
          AND oi.order_id = o.order_id
         WHERE o.org_id = $1${dateFilter.clause}
         GROUP BY 1
         ORDER BY 1 ASC
         LIMIT ${limitParam}`,
        [orgId, ...dateFilter.params, limit],
      );
      return {
        rows: res.rows,
        notes: "Monthly revenue computed from 3NF public.orders and sale-time order_items.unit_price * quantity.",
      };
    }

    case "top_products": {
      const limitParam = `$${2 + dateFilter.params.length}`;
      const res = await client.query(
        `SELECT
           p.product_id,
           p.product_name,
           c.category_name,
           p.catalog_price::text AS current_catalog_price,
           SUM(oi.quantity)::int AS units_sold,
           COUNT(DISTINCT oi.order_id)::int AS order_count,
           SUM(oi.unit_price * oi.quantity)::numeric(12, 2)::text AS revenue
         FROM public.order_items AS oi
         INNER JOIN public.orders AS o
           ON o.org_id = oi.org_id
          AND o.order_id = oi.order_id
         INNER JOIN public.products AS p
           ON p.org_id = oi.org_id
          AND p.product_id = oi.product_id
         INNER JOIN public.categories AS c
           ON c.org_id = p.org_id
          AND c.category_id = p.category_id
         WHERE oi.org_id = $1${dateFilter.clause}
         GROUP BY p.product_id, p.product_name, c.category_name, p.catalog_price
         ORDER BY SUM(oi.unit_price * oi.quantity) DESC, units_sold DESC, p.product_name ASC
         LIMIT ${limitParam}`,
        [orgId, ...dateFilter.params, limit],
      );
      return {
        rows: res.rows,
        notes: "Ranked by historical sale revenue (order_items.unit_price * quantity); current_catalog_price shows today's catalog price for comparison.",
      };
    }

    case "best_customers": {
      const limitParam = `$${2 + dateFilter.params.length}`;
      const res = await client.query(
        `SELECT
           cust.customer_id,
           cust.customer_name,
           cust.customer_email,
           cust.customer_city,
           COUNT(DISTINCT o.order_id)::int AS order_count,
           SUM(oi.quantity)::int AS units_purchased,
           SUM(oi.unit_price * oi.quantity)::numeric(12, 2)::text AS total_spent,
           MAX(o.order_date)::text AS last_order_date
         FROM public.customers AS cust
         INNER JOIN public.orders AS o
           ON o.org_id = cust.org_id
          AND o.customer_id = cust.customer_id
         INNER JOIN public.order_items AS oi
           ON oi.org_id = o.org_id
          AND oi.order_id = o.order_id
         WHERE cust.org_id = $1${dateFilter.clause}
         GROUP BY cust.customer_id, cust.customer_name, cust.customer_email, cust.customer_city
         ORDER BY SUM(oi.unit_price * oi.quantity) DESC, order_count DESC, cust.customer_name ASC
         LIMIT ${limitParam}`,
        [orgId, ...dateFilter.params, limit],
      );
      return {
        rows: res.rows,
        notes: "Each customer appears once using their reconciled city in public.customers.",
      };
    }

    case "revenue_by_category": {
      const limitParam = `$${2 + dateFilter.params.length}`;
      const res = await client.query(
        `SELECT
           cat.category_id,
           cat.category_name,
           COUNT(DISTINCT p.product_id)::int AS distinct_products_sold,
           SUM(oi.quantity)::int AS units_sold,
           SUM(oi.unit_price * oi.quantity)::numeric(12, 2)::text AS revenue
         FROM public.categories AS cat
         INNER JOIN public.products AS p
           ON p.org_id = cat.org_id
          AND p.category_id = cat.category_id
         INNER JOIN public.order_items AS oi
           ON oi.org_id = p.org_id
          AND oi.product_id = p.product_id
         INNER JOIN public.orders AS o
           ON o.org_id = oi.org_id
          AND o.order_id = oi.order_id
         WHERE cat.org_id = $1${dateFilter.clause}
         GROUP BY cat.category_id, cat.category_name
         ORDER BY SUM(oi.unit_price * oi.quantity) DESC, cat.category_name ASC
         LIMIT ${limitParam}`,
        [orgId, ...dateFilter.params, limit],
      );
      return {
        rows: res.rows,
        notes: "Includes expanded 1NF/3NF lines from multi-product orders.",
      };
    }

    case "revenue_by_city": {
      const limitParam = `$${2 + dateFilter.params.length}`;
      const res = await client.query(
        `SELECT
           cust.customer_city,
           COUNT(DISTINCT cust.customer_id)::int AS customer_count,
           COUNT(DISTINCT o.order_id)::int AS order_count,
           SUM(oi.unit_price * oi.quantity)::numeric(12, 2)::text AS revenue
         FROM public.customers AS cust
         INNER JOIN public.orders AS o
           ON o.org_id = cust.org_id
          AND o.customer_id = cust.customer_id
         INNER JOIN public.order_items AS oi
           ON oi.org_id = o.org_id
          AND oi.order_id = o.order_id
         WHERE cust.org_id = $1${dateFilter.clause}
         GROUP BY cust.customer_city
         ORDER BY SUM(oi.unit_price * oi.quantity) DESC, cust.customer_city ASC
         LIMIT ${limitParam}`,
        [orgId, ...dateFilter.params, limit],
      );
      return {
        rows: res.rows,
        notes: "Grouped by reconciled canonical customer_city in public.customers.",
      };
    }

    case "monthly_order_count": {
      const limitParam = `$${2 + dateFilter.params.length}`;
      const res = await client.query(
        `SELECT
           to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
           COUNT(DISTINCT o.order_id)::int AS order_count,
           COUNT(oi.line_no)::int AS line_item_count,
           COALESCE(SUM(oi.quantity), 0)::int AS total_units
         FROM public.orders AS o
         INNER JOIN public.order_items AS oi
           ON oi.org_id = o.org_id
          AND oi.order_id = o.order_id
         WHERE o.org_id = $1${dateFilter.clause}
         GROUP BY 1
         ORDER BY 1 ASC
         LIMIT ${limitParam}`,
        [orgId, ...dateFilter.params, limit],
      );
      return {
        rows: res.rows,
        notes: "Distinct order count alongside normalized line_item_count per month.",
      };
    }

    case "average_order_value": {
      const res = await client.query(
        `WITH order_totals AS (
           SELECT
             o.order_id,
             SUM(oi.unit_price * oi.quantity)::numeric(12, 2) AS order_total
           FROM public.orders AS o
           INNER JOIN public.order_items AS oi
             ON oi.org_id = o.org_id
            AND oi.order_id = o.order_id
           WHERE o.org_id = $1${dateFilter.clause}
           GROUP BY o.order_id
         )
         SELECT
           COUNT(*)::int AS order_count,
           COALESCE(SUM(order_total), 0)::numeric(12, 2)::text AS total_revenue,
           COALESCE(ROUND(AVG(order_total), 2), 0)::numeric(12, 2)::text AS average_order_value,
           COALESCE(MIN(order_total), 0)::numeric(12, 2)::text AS min_order_value,
           COALESCE(MAX(order_total), 0)::numeric(12, 2)::text AS max_order_value
         FROM order_totals`,
        [orgId, ...dateFilter.params],
      );
      return {
        rows: res.rows,
        notes: "Computed from per-order sums across normalized order_items.",
      };
    }

    case "units_sold_by_product": {
      const limitParam = `$${2 + dateFilter.params.length}`;
      const res = await client.query(
        `SELECT
           p.product_id,
           p.product_name,
           cat.category_name,
           COALESCE(SUM(oi.quantity), 0)::int AS units_sold,
           COUNT(DISTINCT o.order_id)::int AS order_count,
           COALESCE(SUM(oi.unit_price * oi.quantity), 0)::numeric(12, 2)::text AS revenue
         FROM public.products AS p
         INNER JOIN public.categories AS cat
           ON cat.org_id = p.org_id
          AND cat.category_id = p.category_id
         LEFT JOIN (
           public.order_items AS oi
           INNER JOIN public.orders AS o
             ON o.org_id = oi.org_id
            AND o.order_id = oi.order_id
         )
           ON oi.org_id = p.org_id
          AND oi.product_id = p.product_id${dateFilter.clause}
         WHERE p.org_id = $1
         GROUP BY p.product_id, p.product_name, cat.category_name
         ORDER BY units_sold DESC, p.product_name ASC
         LIMIT ${limitParam}`,
        [orgId, ...dateFilter.params, limit],
      );
      return {
        rows: res.rows,
        notes: "Includes all catalog products for the company, even those with zero units sold in the filter window.",
      };
    }

    case "customers_without_orders": {
      const limitParam = `$${2 + dateFilter.params.length}`;
      const res = await client.query(
        `SELECT
           cust.customer_id,
           cust.customer_name,
           cust.customer_email,
           cust.customer_city
         FROM public.customers AS cust
         WHERE cust.org_id = $1
           AND NOT EXISTS (
             SELECT 1
             FROM public.orders AS o
             WHERE o.org_id = cust.org_id
               AND o.customer_id = cust.customer_id${dateFilter.clause}
           )
         ORDER BY cust.customer_name ASC
         LIMIT ${limitParam}`,
        [orgId, ...dateFilter.params, limit],
      );
      return {
        rows: res.rows,
        notes: "Normalized public.customers can store prospects with zero orders (impossible in flat staging).",
      };
    }

    case "products_never_ordered": {
      const limitParam = `$${2 + dateFilter.params.length}`;
      const res = await client.query(
        `SELECT
           p.product_id,
           p.product_name,
           cat.category_name,
           p.catalog_price::text AS catalog_price
         FROM public.products AS p
         INNER JOIN public.categories AS cat
           ON cat.org_id = p.org_id
          AND cat.category_id = p.category_id
         WHERE p.org_id = $1
           AND NOT EXISTS (
             SELECT 1
             FROM public.order_items AS oi
             INNER JOIN public.orders AS o
               ON o.org_id = oi.org_id
              AND o.order_id = oi.order_id
             WHERE oi.org_id = p.org_id
               AND oi.product_id = p.product_id${dateFilter.clause}
           )
         ORDER BY p.product_name ASC
         LIMIT ${limitParam}`,
        [orgId, ...dateFilter.params, limit],
      );
      return {
        rows: res.rows,
        notes: "Normalized public.products can hold catalog items before their first order (impossible in flat staging).",
      };
    }
  }
}

export async function runBusinessQuestion(
  env: Pick<Env, "DATABASE_URL">,
  orgId: string,
  input: AnswerBusinessQuestionInput,
): Promise<AnswerBusinessQuestionOutput> {
  const limit = input.limit ?? 10;
  return withPostgres(env, async (client) => {
    const { rows, notes } = await executeQuestionQuery(client, orgId, input);
    return {
      organizationId: orgId,
      question: input.question,
      filtersApplied: {
        limit,
        year: input.year ?? null,
        month: input.month ?? null,
      },
      rowCount: rows.length,
      rows,
      notes,
    };
  });
}

async function runComparisonQueries(
  client: Client,
  orgId: string,
  comparison: DesignComparison,
  limit: number,
): Promise<Omit<CompareDesignsOutput, "organizationId" | "comparison" | "limit">> {
  switch (comparison) {
    case "revenue_by_city": {
      const stagingRes = await client.query(
        `SELECT
           fs.customer_city,
           COUNT(DISTINCT fs.customer_email)::int AS customer_count,
           COUNT(DISTINCT fs.order_id)::int AS order_count,
           COUNT(*) FILTER (WHERE fs.unit_price LIKE '%;%' OR fs.quantity LIKE '%;%')::int AS skipped_bundled_rows,
           COALESCE(SUM(
             CASE
               WHEN fs.unit_price ~ '^\\s*\\d+(\\.\\d+)?\\s*$' AND fs.quantity ~ '^\\s*\\d+\\s*$'
                 THEN fs.unit_price::numeric * fs.quantity::integer
               ELSE 0
             END
           ), 0)::numeric(12, 2)::text AS revenue
         FROM staging.flat_sales AS fs
         WHERE fs.org_id = $1
         GROUP BY fs.customer_city
         ORDER BY SUM(
           CASE
             WHEN fs.unit_price ~ '^\\s*\\d+(\\.\\d+)?\\s*$' AND fs.quantity ~ '^\\s*\\d+\\s*$'
               THEN fs.unit_price::numeric * fs.quantity::integer
             ELSE 0
           END
         ) DESC, fs.customer_city ASC
         LIMIT $2`,
        [orgId, limit],
      );

      const normalizedRes = await client.query(
        `SELECT
           cust.customer_city,
           COUNT(DISTINCT cust.customer_id)::int AS customer_count,
           COUNT(DISTINCT o.order_id)::int AS order_count,
           COALESCE(SUM(oi.unit_price * oi.quantity), 0)::numeric(12, 2)::text AS revenue
         FROM public.customers AS cust
         INNER JOIN public.orders AS o
           ON o.org_id = cust.org_id
          AND o.customer_id = cust.customer_id
         INNER JOIN public.order_items AS oi
           ON oi.org_id = o.org_id
          AND oi.order_id = o.order_id
         WHERE cust.org_id = $1
         GROUP BY cust.customer_city
         ORDER BY SUM(oi.unit_price * oi.quantity) DESC, cust.customer_city ASC
         LIMIT $2`,
        [orgId, limit],
      );

      return {
        stagingRowCount: stagingRes.rows.length,
        normalizedRowCount: normalizedRes.rows.length,
        stagingRows: stagingRes.rows,
        normalizedRows: normalizedRes.rows,
        anomaliesDetected: [
          "Update/grouping anomaly: Greenleaf Grocers splits across 'Austin', 'Austin, TX', and 'Round Rock' in staging.flat_sales, and Harbor Street Books splits across 'Seattle' and 'Tacoma'.",
          "1NF bundled-cell distortion: 3 bundled multi-product rows cannot parse as single numbers in staging.flat_sales, dropping revenue from Portland, Denver, and Chicago until normalized.",
        ],
      };
    }

    case "top_products": {
      const stagingRes = await client.query(
        `SELECT
           fs.product_name,
           COUNT(*)::int AS staging_rows,
           COUNT(*) FILTER (WHERE fs.unit_price LIKE '%;%' OR fs.quantity LIKE '%;%')::int AS bundled_cell_rows,
           COALESCE(SUM(
             CASE
               WHEN fs.quantity ~ '^\\s*\\d+\\s*$' THEN fs.quantity::integer
               ELSE 0
             END
           ), 0)::int AS parsed_units,
           COALESCE(SUM(
             CASE
               WHEN fs.unit_price ~ '^\\s*\\d+(\\.\\d+)?\\s*$' AND fs.quantity ~ '^\\s*\\d+\\s*$'
                 THEN fs.unit_price::numeric * fs.quantity::integer
               ELSE 0
             END
           ), 0)::numeric(12, 2)::text AS parsed_revenue
         FROM staging.flat_sales AS fs
         WHERE fs.org_id = $1
         GROUP BY fs.product_name
         ORDER BY SUM(
           CASE
             WHEN fs.unit_price ~ '^\\s*\\d+(\\.\\d+)?\\s*$' AND fs.quantity ~ '^\\s*\\d+\\s*$'
               THEN fs.unit_price::numeric * fs.quantity::integer
             ELSE 0
           END
         ) DESC, fs.product_name ASC
         LIMIT $2`,
        [orgId, limit],
      );

      const normalizedRes = await client.query(
        `SELECT
           p.product_name,
           COUNT(oi.line_no)::int AS order_lines,
           SUM(oi.quantity)::int AS units_sold,
           SUM(oi.unit_price * oi.quantity)::numeric(12, 2)::text AS revenue
         FROM public.order_items AS oi
         INNER JOIN public.products AS p
           ON p.org_id = oi.org_id
          AND p.product_id = oi.product_id
         WHERE oi.org_id = $1
         GROUP BY p.product_name
         ORDER BY SUM(oi.unit_price * oi.quantity) DESC, p.product_name ASC
         LIMIT $2`,
        [orgId, limit],
      );

      return {
        stagingRowCount: stagingRes.rows.length,
        normalizedRowCount: normalizedRes.rows.length,
        stagingRows: stagingRes.rows,
        normalizedRows: normalizedRes.rows,
        anomaliesDetected: [
          "1NF repeating-group bug: staging.flat_sales produces bogus combined product names (for example 'Barcode Scanner Pro; Thermal Label Roll (1000ct)') with $0.00 parsed_revenue.",
          "Every product included in a bundled cell is undercounted in staging.flat_sales compared to the 3NF order_items totals.",
        ],
      };
    }

    case "revenue_by_category": {
      const stagingRes = await client.query(
        `SELECT
           fs.category_name,
           COUNT(*)::int AS staging_rows,
           COUNT(*) FILTER (WHERE fs.unit_price LIKE '%;%' OR fs.quantity LIKE '%;%')::int AS bundled_cell_rows,
           COALESCE(SUM(
             CASE
               WHEN fs.unit_price ~ '^\\s*\\d+(\\.\\d+)?\\s*$' AND fs.quantity ~ '^\\s*\\d+\\s*$'
                 THEN fs.unit_price::numeric * fs.quantity::integer
               ELSE 0
             END
           ), 0)::numeric(12, 2)::text AS parsed_revenue
         FROM staging.flat_sales AS fs
         WHERE fs.org_id = $1
         GROUP BY fs.category_name
         ORDER BY SUM(
           CASE
             WHEN fs.unit_price ~ '^\\s*\\d+(\\.\\d+)?\\s*$' AND fs.quantity ~ '^\\s*\\d+\\s*$'
               THEN fs.unit_price::numeric * fs.quantity::integer
             ELSE 0
           END
         ) DESC, fs.category_name ASC
         LIMIT $2`,
        [orgId, limit],
      );

      const normalizedRes = await client.query(
        `SELECT
           cat.category_name,
           COUNT(oi.line_no)::int AS order_lines,
           SUM(oi.quantity)::int AS units_sold,
           SUM(oi.unit_price * oi.quantity)::numeric(12, 2)::text AS revenue
         FROM public.categories AS cat
         INNER JOIN public.products AS p
           ON p.org_id = cat.org_id
          AND p.category_id = cat.category_id
         INNER JOIN public.order_items AS oi
           ON oi.org_id = p.org_id
          AND oi.product_id = p.product_id
         WHERE cat.org_id = $1
         GROUP BY cat.category_name
         ORDER BY SUM(oi.unit_price * oi.quantity) DESC, cat.category_name ASC
         LIMIT $2`,
        [orgId, limit],
      );

      return {
        stagingRowCount: stagingRes.rows.length,
        normalizedRowCount: normalizedRes.rows.length,
        stagingRows: stagingRes.rows,
        normalizedRows: normalizedRes.rows,
        anomaliesDetected: [
          "1NF repeating-group bug: staging.flat_sales invents combined category labels like 'POS & Scanning Hardware; Labels & Consumables' and 'Shipping & Packaging; Shipping & Packaging'.",
          "3NF public.categories keeps exactly the 4 real categories and includes all expanded line items.",
        ],
      };
    }

    case "customer_directory": {
      const stagingRes = await client.query(
        `SELECT DISTINCT
           fs.customer_name,
           fs.customer_email,
           fs.customer_city
         FROM staging.flat_sales AS fs
         WHERE fs.org_id = $1
         ORDER BY fs.customer_name ASC, fs.customer_city ASC
         LIMIT $2`,
        [orgId, limit],
      );

      const normalizedRes = await client.query(
        `SELECT
           c.customer_id,
           c.customer_name,
           c.customer_email,
           c.customer_city
         FROM public.customers AS c
         WHERE c.org_id = $1
         ORDER BY c.customer_name ASC
         LIMIT $2`,
        [orgId, limit],
      );

      return {
        stagingRowCount: stagingRes.rows.length,
        normalizedRowCount: normalizedRes.rows.length,
        stagingRows: stagingRes.rows,
        normalizedRows: normalizedRes.rows,
        anomaliesDetected: [
          "Update/transitive-dependency anomaly: staging.flat_sales returns multiple conflicting rows for the same customer when their city changes or is mistyped across orders.",
          "3NF public.customers stores one canonical row per customer_email per company.",
        ],
      };
    }

    case "monthly_revenue": {
      const stagingRes = await client.query(
        `SELECT
           to_char(date_trunc('month', fs.order_date), 'YYYY-MM') AS month,
           COUNT(DISTINCT fs.order_id)::int AS order_count,
           COUNT(*) FILTER (WHERE fs.unit_price LIKE '%;%' OR fs.quantity LIKE '%;%')::int AS skipped_bundled_rows,
           COALESCE(SUM(
             CASE
               WHEN fs.unit_price ~ '^\\s*\\d+(\\.\\d+)?\\s*$' AND fs.quantity ~ '^\\s*\\d+\\s*$'
                 THEN fs.unit_price::numeric * fs.quantity::integer
               ELSE 0
             END
           ), 0)::numeric(12, 2)::text AS parsed_revenue
         FROM staging.flat_sales AS fs
         WHERE fs.org_id = $1
         GROUP BY 1
         ORDER BY 1 ASC
         LIMIT $2`,
        [orgId, limit],
      );

      const normalizedRes = await client.query(
        `SELECT
           to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
           COUNT(DISTINCT o.order_id)::int AS order_count,
           SUM(oi.quantity)::int AS units_sold,
           COALESCE(SUM(oi.unit_price * oi.quantity), 0)::numeric(12, 2)::text AS revenue
         FROM public.orders AS o
         INNER JOIN public.order_items AS oi
           ON oi.org_id = o.org_id
          AND oi.order_id = o.order_id
         WHERE o.org_id = $1
         GROUP BY 1
         ORDER BY 1 ASC
         LIMIT $2`,
        [orgId, limit],
      );

      return {
        stagingRowCount: stagingRes.rows.length,
        normalizedRowCount: normalizedRes.rows.length,
        stagingRows: stagingRes.rows,
        normalizedRows: normalizedRes.rows,
        anomaliesDetected: [
          "1NF bundled-cell loss: staging.flat_sales drops revenue in April (ORD-2026-008), July (ORD-2026-015), and October (ORD-2026-022) because bundled cells cannot be parsed as single numeric prices/quantities.",
          "3NF public.order_items expands every bundled cell into atomic numeric rows so monthly totals are exact.",
        ],
      };
    }
  }
}

export async function compareSchemaDesigns(
  env: Pick<Env, "DATABASE_URL">,
  orgId: string,
  input: CompareDesignsInput,
): Promise<CompareDesignsOutput> {
  const limit = input.limit ?? 15;

  return withPostgres(env, async (client) => {
    let inTransaction = false;
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      inTransaction = true;

      const comparisonResult = await runComparisonQueries(
        client,
        orgId,
        input.comparison,
        limit,
      );

      await client.query("COMMIT");
      inTransaction = false;

      return {
        organizationId: orgId,
        comparison: input.comparison,
        limit,
        ...comparisonResult,
      };
    } finally {
      if (inTransaction) {
        await client.query("ROLLBACK").catch(() => undefined);
      }
    }
  });
}
