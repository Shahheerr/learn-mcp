-- Migration 003: Second Normal Form (2NF)
--
-- 2NF Rule:
--   A table is in 2NF if it is in 1NF and every non-key column depends on the
--   WHOLE primary key (no partial dependencies on part of a composite key).
--
-- Exact partial dependencies on (org_id, order_id, line_no) in normalization_1nf.sales_lines:
--   - order_date, customer_name, customer_email, customer_city depend only on
--     (org_id, order_id), NOT on line_no.
--   - product_name, category_name, category_description are product-level facts
--     that depend on the product identity rather than (order_id, line_no).
--
-- Deliberate transitive dependencies left in 2NF (to motivate 3NF in migration 004):
--   - normalization_2nf.orders still holds customer_name, customer_email, and
--     customer_city (customer_city depends transitively on order_id via customer_email).
--   - normalization_2nf.products still holds category_name and category_description
--     (category_description depends transitively on product_id via category_name).

CREATE SCHEMA IF NOT EXISTS normalization_2nf;

CREATE TABLE IF NOT EXISTS normalization_2nf.orders (
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE IF NOT EXISTS normalization_2nf.products (
  org_id text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  catalog_price numeric(12, 2) NOT NULL CHECK (catalog_price >= 0),
  category_name text NOT NULL,
  category_description text NOT NULL,
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, product_name)
);

CREATE TABLE IF NOT EXISTS normalization_2nf.order_items (
  org_id text NOT NULL,
  order_id text NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  product_id text NOT NULL,
  unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id) REFERENCES normalization_2nf.orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES normalization_2nf.products (org_id, product_id)
);

INSERT INTO normalization_2nf.orders (
  org_id,
  order_id,
  order_date,
  customer_name,
  customer_email,
  customer_city
)
SELECT DISTINCT ON (sl.org_id, sl.order_id)
  sl.org_id,
  sl.order_id,
  sl.order_date,
  sl.customer_name,
  sl.customer_email,
  sl.customer_city
FROM normalization_1nf.sales_lines AS sl
ORDER BY sl.org_id, sl.order_id, sl.line_no ASC
ON CONFLICT (org_id, order_id) DO NOTHING;

INSERT INTO normalization_2nf.products (
  org_id,
  product_id,
  product_name,
  catalog_price,
  category_name,
  category_description
)
SELECT DISTINCT ON (sl.org_id, sl.product_name)
  sl.org_id,
  'prod_' || trim(both '_' from regexp_replace(lower(sl.product_name), '[^a-z0-9]+', '_', 'g')) AS product_id,
  sl.product_name,
  sl.unit_price AS catalog_price,
  sl.category_name,
  sl.category_description
FROM normalization_1nf.sales_lines AS sl
ORDER BY sl.org_id, sl.product_name, sl.order_date DESC, sl.order_id DESC, sl.line_no DESC
ON CONFLICT (org_id, product_id) DO NOTHING;

INSERT INTO normalization_2nf.order_items (
  org_id,
  order_id,
  line_no,
  product_id,
  unit_price,
  quantity
)
SELECT
  sl.org_id,
  sl.order_id,
  sl.line_no,
  p.product_id,
  sl.unit_price,
  sl.quantity
FROM normalization_1nf.sales_lines AS sl
INNER JOIN normalization_2nf.products AS p
  ON p.org_id = sl.org_id
 AND p.product_name = sl.product_name
ON CONFLICT (org_id, order_id, line_no) DO NOTHING;
