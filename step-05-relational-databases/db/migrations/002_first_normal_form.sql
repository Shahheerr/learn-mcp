-- Migration 002: First Normal Form (1NF)
--
-- 1NF Rule:
--   Every table must have a primary key, and every cell must hold a single
--   atomic value of the right data type (no repeating groups or delimited lists).
--
-- Exact columns in staging.flat_sales that break 1NF:
--   - product_name: packs multiple products into one cell (e.g. 'Barcode Scanner Pro; Thermal Label Roll (1000ct)')
--   - category_name: packs multiple category names into one cell
--   - category_description: packs multiple category descriptions into one cell
--   - unit_price: stored as text holding multiple prices (e.g. '139.00; 18.50') instead of numeric(12, 2)
--   - quantity: stored as text holding multiple quantities (e.g. '2; 6') instead of integer
--
-- This migration creates normalization_1nf.sales_lines with atomic typed
-- columns and deterministically expands bundled cells into individual order
-- lines while preserving staging.flat_sales untouched.

CREATE SCHEMA IF NOT EXISTS normalization_1nf;

CREATE TABLE IF NOT EXISTS normalization_1nf.sales_lines (
  org_id text NOT NULL,
  order_id text NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  order_date date NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_name text NOT NULL,
  category_name text NOT NULL,
  category_description text NOT NULL,
  unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, line_no)
);

INSERT INTO normalization_1nf.sales_lines (
  org_id,
  order_id,
  line_no,
  order_date,
  customer_name,
  customer_email,
  customer_city,
  product_name,
  category_name,
  category_description,
  unit_price,
  quantity
)
SELECT
  fs.org_id,
  fs.order_id,
  ROW_NUMBER() OVER (
    PARTITION BY fs.org_id, fs.order_id
    ORDER BY fs.line_no, item.ordinality
  )::integer AS line_no,
  fs.order_date,
  trim(fs.customer_name) AS customer_name,
  trim(fs.customer_email) AS customer_email,
  trim(fs.customer_city) AS customer_city,
  trim(item.product_name) AS product_name,
  trim(item.category_name) AS category_name,
  trim(item.category_description) AS category_description,
  trim(item.unit_price)::numeric(12, 2) AS unit_price,
  trim(item.quantity)::integer AS quantity
FROM staging.flat_sales AS fs
CROSS JOIN LATERAL unnest(
  string_to_array(fs.product_name, ';'),
  string_to_array(fs.category_name, ';'),
  string_to_array(fs.category_description, ';'),
  string_to_array(fs.unit_price, ';'),
  string_to_array(fs.quantity, ';')
) WITH ORDINALITY AS item(
  product_name,
  category_name,
  category_description,
  unit_price,
  quantity,
  ordinality
)
ON CONFLICT (org_id, order_id, line_no) DO NOTHING;
