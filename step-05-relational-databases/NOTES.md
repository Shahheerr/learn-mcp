Live MCP URL: https://learn-mcp-step-05.shahheerr.workers.dev/mcp

# Step 05 Notes: Relational Databases and Normal Forms with Neon

## What Was Built

- **Remote MCP Server (`learn-mcp-step-05`)** on Cloudflare Workers (`compatibility_date: "2026-12-09"`), keeping Better Auth + Cloudflare D1 (`learn-mcp-step-05-auth`) exclusively for user sign-in, OAuth 2.1/CIMD, and company/role membership (`admin` / `member`).
- **Removed KV Notes:** Replaced the step 2–4 KV notes tools and `NOTES` binding with Neon Postgres sales data (`DATABASE_URL` secret / `.dev.vars` locally).
- **Per-Request Postgres Helper (`src/db.ts`):** Opens a request-scoped `pg.Client` inside `withPostgres(env, operation)`, attaches an `error` listener (`closing` flag prevents false-positive disconnect logs on `client.end()`), and always closes cleanly in `finally` without leaking connection strings or raw SQL errors.
- **Numbered SQL Migrations & Tooling:**
  - `db/migrations/001_flat_staging.sql` -> `004_third_normal_form.sql`
  - `scripts/migrate.ts` + `scripts/migrate-core.ts` (`npm run db:migrate [-- --to NN]`): advisory-locked, checksum-verified, per-migration transactional runner that rejects explicit `BEGIN`/`COMMIT`/`END`/`ROLLBACK` statements inside migration files.
  - `scripts/seed.ts` (`npm run db:seed -- (--org <orgId> | --email <email> [--remote])`): idempotently clones the `org_demo_stockroom` staging and normalized rows into a target company without overwriting or duplicating existing rows.
- **Four Read-Only MCP Tools (`src/server.ts`, `src/sales.ts`):**
  - `describe_schema`: reads allowlisted table metadata (`columns`, composite `PK`s, composite `FK`s) from `information_schema` and `pg_catalog`—never `app_meta` and never sample business rows.
  - `answer_business_question`: runs one of ten fixed, parameterized, `auth.orgId`-scoped queries (`monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `monthly_order_count`, `average_order_value`, `units_sold_by_product`, `customers_without_orders`, `products_never_ordered`) with optional `limit`, `year`, and `month` filters.
  - `compare_designs`: runs a matching fixed question (`revenue_by_city`, `top_products`, `revenue_by_category`, `customer_directory`, `monthly_revenue`) in a `REPEATABLE READ READ ONLY` snapshot against both `staging.flat_sales` and the 3NF `public.*` tables to expose spreadsheet anomalies.
  - `list_company_members`: retained admin-only D1 company roster tool.

---

## 1NF, 2NF, and 3NF Walkthrough

### Staging (`db/migrations/001_flat_staging.sql`): `staging.flat_sales`

`staging.flat_sales` loads 39 spreadsheet-style rows (26 orders across Jan–Dec 2026 for `org_demo_stockroom`) where every row repeats customer, order, product, and category columns. Read-only SQL checks on `dev` demonstrated all three spreadsheet anomalies:

1. **Update Anomaly (conflicting cities for the same customer):**
   - `Greenleaf Grocers` (`purchasing@greenleaf.example`) appears with `'Austin'` (5 rows, Jan–May), `'Austin, TX'` (2 rows, Aug), and `'Round Rock'` (3 rows, Oct–Nov).
   - `Harbor Street Books` (`orders@harborbooks.example`) appears with `'Seattle'` (4 rows, Jan–Jun) and `'Tacoma'` (4 rows, Sep–Dec).
   - Changing a customer's city on one row leaves earlier rows inconsistent.
2. **Insert Anomaly (cannot store a customer or product without an order):**
   - `information_schema.columns` confirms `order_id`, `order_date`, `line_no`, `customer_name`, `product_name`, `unit_price`, and `quantity` are all `NOT NULL` on `staging.flat_sales`, so you cannot register a prospect customer or a new catalog product without fabricating a fake order.
3. **Delete Anomaly (deleting the sole order erases the customer):**
   - `Atlas Auto Parts` (`buyer@atlasauto.example`, `'Detroit'`) appears on only one order (`ORD-2026-004`, 1 row). Deleting that order deletes the company's only record of `Atlas Auto Parts`.

### First Normal Form (`db/migrations/002_first_normal_form.sql`): `normalization_1nf.sales_lines`

- **1NF Rule:** Every table must have a primary key, and every cell must hold one atomic value of the right data type (no repeating groups or delimited lists).
- **Columns breaking 1NF in `staging.flat_sales`:** `product_name`, `category_name`, `category_description`, `unit_price`, and `quantity` pack semicolon-separated multi-product lists into single cells on `ORD-2026-008` (line 2), `ORD-2026-015` (line 1), and `ORD-2026-022` (line 2).
- **Fix:** `normalization_1nf.sales_lines` uses composite PK `(org_id, order_id, line_no)`, converts `unit_price` to `numeric(12, 2)` and `quantity` to `integer`, and deterministically expands the 39 staging rows into **42 atomic rows** via `unnest(string_to_array(...)) WITH ORDINALITY` while preserving `staging.flat_sales`.

### Second Normal Form (`db/migrations/003_second_normal_form.sql`): `normalization_2nf.*`

- **2NF Rule:** Must be in 1NF, and every non-key column must depend on the **whole** primary key `(org_id, order_id, line_no)`—no partial dependencies.
- **Partial dependencies removed:**
  - `order_date`, `customer_name`, `customer_email`, and `customer_city` depend only on `(org_id, order_id)`, not on `line_no`.
  - `product_name`, `category_name`, and `category_description` describe the product, not a specific order line.
- **Fix:** Splits `sales_lines` into `normalization_2nf.orders` (26 rows), `normalization_2nf.products` (8 rows), and `normalization_2nf.order_items` (42 rows), deliberately leaving transitive dependencies (`customer_city` on `orders`, `category_description` on `products`) to motivate 3NF.

### Third Normal Form (`db/migrations/004_third_normal_form.sql`): `public.*`

- **3NF Rule:** Must be in 2NF with **no transitive dependencies**—every non-key column depends directly on the primary key and nothing else ("the key, the whole key, and nothing but the key").
- **Transitive dependencies removed:**
  - `customer_name`, `customer_email`, and `customer_city` moved from `orders` into `public.customers` (6 rows).
  - `category_name` and `category_description` moved from `products` into `public.categories` (4 rows).
- **Tenant-Safe Keys & Constraints:**
  - Every table puts `org_id` first in its composite PK (`(org_id, customer_id)`, `(org_id, category_id)`, `(org_id, product_id)`, `(org_id, order_id)`, `(org_id, order_id, line_no)`).
  - Composite foreign keys include `org_id` so Postgres physically rejects cross-company references.
  - Company-scoped `UNIQUE` (`(org_id, customer_email)`, `(org_id, category_name)`, `(org_id, product_name)`), `NOT NULL`, `CHECK` (`quantity > 0`, `line_no > 0`, non-negative prices, non-empty text), and exact `NUMERIC(12, 2)` money columns enforce data integrity.
- **Customer-City Reconciliation Rule:** Deduplicates by `(org_id, lower(customer_email))` ordered by `(order_date DESC, order_id DESC)`, reconciling `Greenleaf Grocers` to `'Round Rock'` and `Harbor Street Books` to `'Tacoma'`.
- **Intentional Sale-Time Price Copy:** `public.order_items.unit_price` intentionally keeps the price at the time of sale separate from `public.products.catalog_price`. Migration `004` updates `Barcode Scanner Pro` `catalog_price` to `159.00` (and `Thermal Label Roll (1000ct)` to `21.00`) while historical `order_items` preserve `139.00` / `149.00` (`$2,612.00` historical revenue for 18 units) and `18.50`.

---

## Mermaid ER Diagram (3NF Schema)

```mermaid
erDiagram
  customers {
    text org_id PK
    text customer_id PK
    text customer_name
    text customer_email UK
    text customer_city
    timestamptz created_at
  }

  categories {
    text org_id PK
    text category_id PK
    text category_name UK
    text category_description
  }

  products {
    text org_id PK
    text product_id PK
    text category_id FK
    text product_name UK
    numeric catalog_price
  }

  orders {
    text org_id PK
    text order_id PK
    text customer_id FK
    date order_date
  }

  order_items {
    text org_id PK
    text order_id PK,FK
    integer line_no PK
    text product_id FK
    numeric unit_price
    integer quantity
  }

  customers ||--o{ orders : "places (org_id, customer_id)"
  categories ||--o{ products : "groups (org_id, category_id)"
  orders ||--|{ order_items : "contains (org_id, order_id)"
  products ||--o{ order_items : "sold on (org_id, product_id)"
```

---

## How to Run, Test, and Deploy

From `step-05-relational-databases/`:

```powershell
# 1. Install dependencies & create/configure local .dev.vars from .dev.vars.example
npm install

# 2. Apply local D1 auth migrations (and remote D1 if deploying fresh)
npx wrangler d1 migrations apply learn-mcp-step-05-auth --local

# 3. Apply numbered Neon Postgres migrations (uses DATABASE_MIGRATION_URL or DATABASE_URL)
npm run db:migrate

# 4. Clone demo Stockroom sales data into a signed-in user's company (idempotent)
npm run db:seed -- --org <orgId>
# or look up from local/remote D1 by email:
npm run db:seed -- --email <user@example.com>

# 5. Typecheck & run real Postgres + OAuth/MCP integration tests in workerd (uses TEST_DATABASE_URL)
npm run typecheck
npm test

# 6. Run locally or deploy to Cloudflare Workers (after setting secrets with wrangler secret put)
npm run dev
npm run deploy
```

---

## Client Testing & Screenshots

- `claude.png`: Clean (no secrets, tokens, connection strings, or PII visible). Shows Claude invoking `learn-mcp-step-05: Describe schema` (`describe_schema`) and explaining the 3NF `public` tables (`customers`, `categories`, `products`, `orders`, `order_items`), `org_id` composite primary keys, foreign-key relationships, and evolution layers (`staging.flat_sales`).
- `chatgpt.png`: Clean (no secrets, tokens, connection strings, or PII visible). Shows ChatGPT (`@learn-mcp-step-05`) summarizing the five `public` 3NF tables, illustrating their relationships in a diagram, explaining `org_id` composite keys and cross-company isolation, highlighting `products.catalog_price` vs. `order_items.unit_price`, and introducing `staging.flat_sales`.
- **Note for submission checklist:** Both current screenshots capture `describe_schema` (schema explanation); adding follow-up screenshots (e.g., `claude-2.png` and `chatgpt-2.png`) showing a business question (`answer_business_question`) and anomaly comparison (`compare_designs`) will complete all screenshot evidence required by the Step 05 checklist.

---

## Reflection

- **What I learned:** How moving from a flat spreadsheet through 1NF, 2NF, and 3NF directly eliminates update, insert, and delete anomalies, why putting `org_id` in every composite PK and FK enforces tenant isolation inside Postgres itself, and why `order_items.unit_price` must stay a deliberate sale-time copy separate from `products.catalog_price`.
- **What was hard and how I got past it:** Running `pg` inside Cloudflare's `workerd` Vitest pool on Windows hit module-resolution and Node-builtin bundling issues (resolved via Vite SSR dependency optimization for `pg` with externalized Node built-ins and explicit `.ts` extensions for Node ESM scripts), `ARRAY_AGG(attname)` returned Postgres `name[]` strings until cast to `attname::text`, and `client.end()` TLS teardown emitted a false-positive socket error listener event until guarded with a `closing` flag.
- **What I will learn next on my own:** In Step 06, I will replace direct `DATABASE_URL` connections with Cloudflare Hyperdrive connection pooling, add paginated and transactional write tools, and enforce tenant isolation automatically with Postgres Row-Level Security (RLS).
