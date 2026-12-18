-- Migration 004: Third Normal Form (3NF) + Intentional Sale-Price Copy
--
-- 3NF Rule:
--   A table is in 3NF if it is in 2NF and has NO transitive dependencies:
--   every non-key column must depend directly on the primary key and nothing
--   else ("the key, the whole key, and nothing but the key").
--
-- Exact transitive dependencies removed from normalization_2nf:
--   1. In normalization_2nf.orders: customer_name, customer_email, and customer_city
--      depended transitively on (org_id, order_id) via the customer. Moving them
--      to public.customers stores each customer once per org_id and resolves
--      conflicting city spellings/moves.
--   2. In normalization_2nf.products: category_description depended transitively
--      on (org_id, product_id) via category_name. Moving category_name and
--      category_description to public.categories stores each category once per org_id.
--
-- Intentional copy on purpose (deliberate denormalization on order_items):
--   public.order_items.unit_price keeps the price charged at the time of sale
--   separate from public.products.catalog_price. When catalog prices change,
--   historical order totals must stay unchanged.

CREATE TABLE IF NOT EXISTS public.customers (
  org_id text NOT NULL,
  customer_id text NOT NULL,
  customer_name text NOT NULL CHECK (length(trim(customer_name)) > 0),
  customer_email text NOT NULL CHECK (length(trim(customer_email)) > 0),
  customer_city text NOT NULL CHECK (length(trim(customer_city)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, customer_email)
);

CREATE TABLE IF NOT EXISTS public.categories (
  org_id text NOT NULL,
  category_id text NOT NULL,
  category_name text NOT NULL CHECK (length(trim(category_name)) > 0),
  category_description text NOT NULL CHECK (length(trim(category_description)) > 0),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, category_name)
);

CREATE TABLE IF NOT EXISTS public.products (
  org_id text NOT NULL,
  product_id text NOT NULL,
  category_id text NOT NULL,
  product_name text NOT NULL CHECK (length(trim(product_name)) > 0),
  catalog_price numeric(12, 2) NOT NULL CHECK (catalog_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, product_name),
  FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE IF NOT EXISTS public.orders (
  org_id text NOT NULL,
  order_id text NOT NULL,
  customer_id text NOT NULL,
  order_date date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE IF NOT EXISTS public.order_items (
  org_id text NOT NULL,
  order_id text NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  product_id text NOT NULL,
  unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id) REFERENCES public.orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);

CREATE INDEX IF NOT EXISTS products_org_category_idx
  ON public.products (org_id, category_id);

CREATE INDEX IF NOT EXISTS orders_org_date_idx
  ON public.orders (org_id, order_date);

CREATE INDEX IF NOT EXISTS orders_org_customer_idx
  ON public.orders (org_id, customer_id);

CREATE INDEX IF NOT EXISTS order_items_org_product_idx
  ON public.order_items (org_id, product_id);

-- Customer-city reconciliation rule:
--   Deduplicate by (org_id, customer_email) and keep the customer_name and
--   customer_city from the customer's most recent order (order_date DESC, order_id DESC).
--   This deterministically resolves Greenleaf Grocers ('Austin' / 'Austin, TX' / 'Round Rock')
--   to 'Round Rock' and Harbor Street Books ('Seattle' / 'Tacoma') to 'Tacoma'.
INSERT INTO public.customers (
  org_id,
  customer_id,
  customer_name,
  customer_email,
  customer_city
)
SELECT DISTINCT ON (o.org_id, lower(o.customer_email))
  o.org_id,
  'cust_' || trim(both '_' from regexp_replace(lower(o.customer_name), '[^a-z0-9]+', '_', 'g')) AS customer_id,
  o.customer_name,
  lower(o.customer_email) AS customer_email,
  o.customer_city
FROM normalization_2nf.orders AS o
ORDER BY o.org_id, lower(o.customer_email), o.order_date DESC, o.order_id DESC
ON CONFLICT (org_id, customer_id) DO NOTHING;

INSERT INTO public.categories (
  org_id,
  category_id,
  category_name,
  category_description
)
SELECT DISTINCT ON (p.org_id, p.category_name)
  p.org_id,
  'cat_' || trim(both '_' from regexp_replace(lower(p.category_name), '[^a-z0-9]+', '_', 'g')) AS category_id,
  p.category_name,
  p.category_description
FROM normalization_2nf.products AS p
ORDER BY p.org_id, p.category_name
ON CONFLICT (org_id, category_id) DO NOTHING;

INSERT INTO public.products (
  org_id,
  product_id,
  category_id,
  product_name,
  catalog_price
)
SELECT
  p.org_id,
  p.product_id,
  c.category_id,
  p.product_name,
  p.catalog_price
FROM normalization_2nf.products AS p
INNER JOIN public.categories AS c
  ON c.org_id = p.org_id
 AND c.category_name = p.category_name
ON CONFLICT (org_id, product_id) DO NOTHING;

INSERT INTO public.orders (
  org_id,
  order_id,
  customer_id,
  order_date
)
SELECT
  o.org_id,
  o.order_id,
  c.customer_id,
  o.order_date
FROM normalization_2nf.orders AS o
INNER JOIN public.customers AS c
  ON c.org_id = o.org_id
 AND c.customer_email = lower(o.customer_email)
ON CONFLICT (org_id, order_id) DO NOTHING;

INSERT INTO public.order_items (
  org_id,
  order_id,
  line_no,
  product_id,
  unit_price,
  quantity
)
SELECT
  oi.org_id,
  oi.order_id,
  oi.line_no,
  oi.product_id,
  oi.unit_price,
  oi.quantity
FROM normalization_2nf.order_items AS oi
ON CONFLICT (org_id, order_id, line_no) DO NOTHING;

-- Demonstrate why order_items.unit_price is an intentional sale-time copy:
-- Update current catalog prices for two products while leaving historical
-- order_items.unit_price values untouched.
UPDATE public.products
SET catalog_price = 159.00
WHERE org_id = 'org_demo_stockroom'
  AND product_name = 'Barcode Scanner Pro';

UPDATE public.products
SET catalog_price = 21.00
WHERE org_id = 'org_demo_stockroom'
  AND product_name = 'Thermal Label Roll (1000ct)';
