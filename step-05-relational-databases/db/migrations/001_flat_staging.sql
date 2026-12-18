-- Migration 001: Messy Spreadsheet Staging Table (Unnormalized)
--
-- Why this exists:
--   Represents a real-world CSV/spreadsheet export arriving from a Stockroom
--   customer before relational normalization. Every row repeats customer,
--   order, product, and category attributes, and three rows pack multiple
--   products into semicolon-separated cells.
--
-- Intentional data defects preserved here for anomaly demonstrations:
--   1. City inconsistencies:
--      - Greenleaf Grocers appears as 'Austin' (Jan-May), 'Austin, TX' (Aug),
--        and 'Round Rock' (Oct-Nov) after moving warehouses.
--      - Harbor Street Books appears as 'Seattle' (Jan-Jun) and 'Tacoma' (Sep-Dec).
--   2. Bundled multi-product cells (violates 1NF):
--      - ORD-2026-008 (line 2), ORD-2026-015 (line 1), ORD-2026-022 (line 2).
--   3. Single-order customer (delete anomaly):
--      - Atlas Auto Parts appears only on ORD-2026-004.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  line_no integer NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_name text NOT NULL,
  category_name text NOT NULL,
  category_description text NOT NULL,
  unit_price text NOT NULL,
  quantity text NOT NULL
);

CREATE INDEX IF NOT EXISTS flat_sales_org_order_idx
  ON staging.flat_sales (org_id, order_id, line_no);

INSERT INTO staging.flat_sales (
  org_id,
  order_id,
  order_date,
  line_no,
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
  v.org_id,
  v.order_id,
  v.order_date,
  v.line_no,
  v.customer_name,
  v.customer_email,
  v.customer_city,
  v.product_name,
  v.category_name,
  v.category_description,
  v.unit_price,
  v.quantity
FROM (
  VALUES
    -- January 2026
    ('org_demo_stockroom', 'ORD-2026-001', DATE '2026-01-08', 1, 'Greenleaf Grocers', 'purchasing@greenleaf.example', 'Austin', 'Barcode Scanner Pro', 'POS & Scanning Hardware', 'Barcode scanners, receipt printers, and countertop POS terminals', '139.00', '2'),
    ('org_demo_stockroom', 'ORD-2026-001', DATE '2026-01-08', 2, 'Greenleaf Grocers', 'purchasing@greenleaf.example', 'Austin', 'Thermal Label Roll (1000ct)', 'Labels & Consumables', 'Thermal labels, receipt paper rolls, and shipping ribbons', '18.50', '10'),
    ('org_demo_stockroom', 'ORD-2026-002', DATE '2026-01-21', 1, 'Harbor Street Books', 'orders@harborbooks.example', 'Seattle', 'Thermal Receipt Printer', 'POS & Scanning Hardware', 'Barcode scanners, receipt printers, and countertop POS terminals', '229.00', '1'),
    ('org_demo_stockroom', 'ORD-2026-002', DATE '2026-01-21', 2, 'Harbor Street Books', 'orders@harborbooks.example', 'Seattle', 'BPA-Free Receipt Paper (50pk)', 'Labels & Consumables', 'Thermal labels, receipt paper rolls, and shipping ribbons', '42.00', '3'),

    -- February 2026
    ('org_demo_stockroom', 'ORD-2026-003', DATE '2026-02-06', 1, 'Crescent Pharmacy', 'supply@crescentrx.example', 'Chicago', 'Thermal Label Roll (1000ct)', 'Labels & Consumables', 'Thermal labels, receipt paper rolls, and shipping ribbons', '18.50', '12'),
    ('org_demo_stockroom', 'ORD-2026-003', DATE '2026-02-06', 2, 'Crescent Pharmacy', 'supply@crescentrx.example', 'Chicago', 'Modular Shelf Bin (24pk)', 'Warehouse Storage', 'Heavy-duty shelf bins, pallet markers, and tote dividers', '78.00', '4'),
    ('org_demo_stockroom', 'ORD-2026-004', DATE '2026-02-18', 1, 'Atlas Auto Parts', 'buyer@atlasauto.example', 'Detroit', 'Magnetic Pallet Markers (50pk)', 'Warehouse Storage', 'Heavy-duty shelf bins, pallet markers, and tote dividers', '27.50', '6'),

    -- March 2026
    ('org_demo_stockroom', 'ORD-2026-005', DATE '2026-03-04', 1, 'Greenleaf Grocers', 'purchasing@greenleaf.example', 'Austin', 'Corrugated Mailer Box (100pk)', 'Shipping & Packaging', 'Corrugated mailers, kraft tape, and protective void fill', '64.00', '5'),
    ('org_demo_stockroom', 'ORD-2026-006', DATE '2026-03-19', 1, 'Summit Outdoor Gear', 'ops@summitgear.example', 'Denver', 'Barcode Scanner Pro', 'POS & Scanning Hardware', 'Barcode scanners, receipt printers, and countertop POS terminals', '139.00', '3'),
    ('org_demo_stockroom', 'ORD-2026-006', DATE '2026-03-19', 2, 'Summit Outdoor Gear', 'ops@summitgear.example', 'Denver', 'Reinforced Kraft Tape (12pk)', 'Shipping & Packaging', 'Corrugated mailers, kraft tape, and protective void fill', '34.00', '6'),

    -- April 2026
    ('org_demo_stockroom', 'ORD-2026-007', DATE '2026-04-03', 1, 'Harbor Street Books', 'orders@harborbooks.example', 'Seattle', 'Corrugated Mailer Box (100pk)', 'Shipping & Packaging', 'Corrugated mailers, kraft tape, and protective void fill', '64.00', '4'),
    ('org_demo_stockroom', 'ORD-2026-008', DATE '2026-04-14', 1, 'Maple & Rye Bakery', 'hello@maplerye.example', 'Portland', 'BPA-Free Receipt Paper (50pk)', 'Labels & Consumables', 'Thermal labels, receipt paper rolls, and shipping ribbons', '42.00', '2'),
    ('org_demo_stockroom', 'ORD-2026-008', DATE '2026-04-14', 2, 'Maple & Rye Bakery', 'hello@maplerye.example', 'Portland', 'Barcode Scanner Pro; Thermal Label Roll (1000ct)', 'POS & Scanning Hardware; Labels & Consumables', 'Barcode scanners, receipt printers, and countertop POS terminals; Thermal labels, receipt paper rolls, and shipping ribbons', '139.00; 18.50', '2; 6'),

    -- May 2026
    ('org_demo_stockroom', 'ORD-2026-009', DATE '2026-05-07', 1, 'Crescent Pharmacy', 'supply@crescentrx.example', 'Chicago', 'Thermal Receipt Printer', 'POS & Scanning Hardware', 'Barcode scanners, receipt printers, and countertop POS terminals', '229.00', '2'),
    ('org_demo_stockroom', 'ORD-2026-010', DATE '2026-05-22', 1, 'Greenleaf Grocers', 'purchasing@greenleaf.example', 'Austin', 'Modular Shelf Bin (24pk)', 'Warehouse Storage', 'Heavy-duty shelf bins, pallet markers, and tote dividers', '78.00', '5'),
    ('org_demo_stockroom', 'ORD-2026-010', DATE '2026-05-22', 2, 'Greenleaf Grocers', 'purchasing@greenleaf.example', 'Austin', 'Magnetic Pallet Markers (50pk)', 'Warehouse Storage', 'Heavy-duty shelf bins, pallet markers, and tote dividers', '27.50', '4'),

    -- June 2026
    ('org_demo_stockroom', 'ORD-2026-011', DATE '2026-06-09', 1, 'Summit Outdoor Gear', 'ops@summitgear.example', 'Denver', 'Corrugated Mailer Box (100pk)', 'Shipping & Packaging', 'Corrugated mailers, kraft tape, and protective void fill', '64.00', '8'),
    ('org_demo_stockroom', 'ORD-2026-011', DATE '2026-06-09', 2, 'Summit Outdoor Gear', 'ops@summitgear.example', 'Denver', 'Modular Shelf Bin (24pk)', 'Warehouse Storage', 'Heavy-duty shelf bins, pallet markers, and tote dividers', '78.00', '3'),
    ('org_demo_stockroom', 'ORD-2026-012', DATE '2026-06-25', 1, 'Harbor Street Books', 'orders@harborbooks.example', 'Seattle', 'Thermal Label Roll (1000ct)', 'Labels & Consumables', 'Thermal labels, receipt paper rolls, and shipping ribbons', '18.50', '8'),

    -- July 2026 (Barcode Scanner Pro price moves from 139.00 to 149.00)
    ('org_demo_stockroom', 'ORD-2026-013', DATE '2026-07-05', 1, 'Maple & Rye Bakery', 'hello@maplerye.example', 'Portland', 'Reinforced Kraft Tape (12pk)', 'Shipping & Packaging', 'Corrugated mailers, kraft tape, and protective void fill', '34.00', '5'),
    ('org_demo_stockroom', 'ORD-2026-014', DATE '2026-07-12', 1, 'Crescent Pharmacy', 'supply@crescentrx.example', 'Chicago', 'Barcode Scanner Pro', 'POS & Scanning Hardware', 'Barcode scanners, receipt printers, and countertop POS terminals', '149.00', '2'),
    ('org_demo_stockroom', 'ORD-2026-015', DATE '2026-07-19', 1, 'Summit Outdoor Gear', 'ops@summitgear.example', 'Denver', 'Corrugated Mailer Box (100pk); Reinforced Kraft Tape (12pk)', 'Shipping & Packaging; Shipping & Packaging', 'Corrugated mailers, kraft tape, and protective void fill; Corrugated mailers, kraft tape, and protective void fill', '64.00; 34.00', '4; 3'),

    -- August 2026 (Greenleaf Grocers entered with 'Austin, TX' format inconsistency)
    ('org_demo_stockroom', 'ORD-2026-016', DATE '2026-08-04', 1, 'Maple & Rye Bakery', 'hello@maplerye.example', 'Portland', 'Thermal Receipt Printer', 'POS & Scanning Hardware', 'Barcode scanners, receipt printers, and countertop POS terminals', '229.00', '1'),
    ('org_demo_stockroom', 'ORD-2026-017', DATE '2026-08-18', 1, 'Greenleaf Grocers', 'purchasing@greenleaf.example', 'Austin, TX', 'Barcode Scanner Pro', 'POS & Scanning Hardware', 'Barcode scanners, receipt printers, and countertop POS terminals', '149.00', '4'),
    ('org_demo_stockroom', 'ORD-2026-017', DATE '2026-08-18', 2, 'Greenleaf Grocers', 'purchasing@greenleaf.example', 'Austin, TX', 'BPA-Free Receipt Paper (50pk)', 'Labels & Consumables', 'Thermal labels, receipt paper rolls, and shipping ribbons', '42.00', '6'),

    -- September 2026 (Harbor Street Books moves hub to Tacoma)
    ('org_demo_stockroom', 'ORD-2026-018', DATE '2026-09-09', 1, 'Crescent Pharmacy', 'supply@crescentrx.example', 'Chicago', 'Modular Shelf Bin (24pk)', 'Warehouse Storage', 'Heavy-duty shelf bins, pallet markers, and tote dividers', '78.00', '6'),
    ('org_demo_stockroom', 'ORD-2026-019', DATE '2026-09-21', 1, 'Harbor Street Books', 'orders@harborbooks.example', 'Tacoma', 'Corrugated Mailer Box (100pk)', 'Shipping & Packaging', 'Corrugated mailers, kraft tape, and protective void fill', '64.00', '7'),
    ('org_demo_stockroom', 'ORD-2026-019', DATE '2026-09-21', 2, 'Harbor Street Books', 'orders@harborbooks.example', 'Tacoma', 'Reinforced Kraft Tape (12pk)', 'Shipping & Packaging', 'Corrugated mailers, kraft tape, and protective void fill', '34.00', '4'),

    -- October 2026 (Greenleaf Grocers moves warehouse to Round Rock)
    ('org_demo_stockroom', 'ORD-2026-020', DATE '2026-10-06', 1, 'Summit Outdoor Gear', 'ops@summitgear.example', 'Denver', 'Thermal Label Roll (1000ct)', 'Labels & Consumables', 'Thermal labels, receipt paper rolls, and shipping ribbons', '18.50', '15'),
    ('org_demo_stockroom', 'ORD-2026-021', DATE '2026-10-15', 1, 'Greenleaf Grocers', 'purchasing@greenleaf.example', 'Round Rock', 'Thermal Receipt Printer', 'POS & Scanning Hardware', 'Barcode scanners, receipt printers, and countertop POS terminals', '229.00', '2'),
    ('org_demo_stockroom', 'ORD-2026-022', DATE '2026-10-27', 1, 'Crescent Pharmacy', 'supply@crescentrx.example', 'Chicago', 'Magnetic Pallet Markers (50pk)', 'Warehouse Storage', 'Heavy-duty shelf bins, pallet markers, and tote dividers', '27.50', '5'),
    ('org_demo_stockroom', 'ORD-2026-022', DATE '2026-10-27', 2, 'Crescent Pharmacy', 'supply@crescentrx.example', 'Chicago', 'Thermal Receipt Printer; BPA-Free Receipt Paper (50pk)', 'POS & Scanning Hardware; Labels & Consumables', 'Barcode scanners, receipt printers, and countertop POS terminals; Thermal labels, receipt paper rolls, and shipping ribbons', '229.00; 42.00', '2; 4'),

    -- November 2026
    ('org_demo_stockroom', 'ORD-2026-023', DATE '2026-11-05', 1, 'Maple & Rye Bakery', 'hello@maplerye.example', 'Portland', 'Corrugated Mailer Box (100pk)', 'Shipping & Packaging', 'Corrugated mailers, kraft tape, and protective void fill', '64.00', '6'),
    ('org_demo_stockroom', 'ORD-2026-023', DATE '2026-11-05', 2, 'Maple & Rye Bakery', 'hello@maplerye.example', 'Portland', 'Thermal Label Roll (1000ct)', 'Labels & Consumables', 'Thermal labels, receipt paper rolls, and shipping ribbons', '18.50', '10'),
    ('org_demo_stockroom', 'ORD-2026-024', DATE '2026-11-18', 1, 'Greenleaf Grocers', 'purchasing@greenleaf.example', 'Round Rock', 'Barcode Scanner Pro', 'POS & Scanning Hardware', 'Barcode scanners, receipt printers, and countertop POS terminals', '149.00', '3'),
    ('org_demo_stockroom', 'ORD-2026-024', DATE '2026-11-18', 2, 'Greenleaf Grocers', 'purchasing@greenleaf.example', 'Round Rock', 'Modular Shelf Bin (24pk)', 'Warehouse Storage', 'Heavy-duty shelf bins, pallet markers, and tote dividers', '78.00', '4'),

    -- December 2026
    ('org_demo_stockroom', 'ORD-2026-025', DATE '2026-12-02', 1, 'Harbor Street Books', 'orders@harborbooks.example', 'Tacoma', 'Barcode Scanner Pro', 'POS & Scanning Hardware', 'Barcode scanners, receipt printers, and countertop POS terminals', '149.00', '2'),
    ('org_demo_stockroom', 'ORD-2026-025', DATE '2026-12-02', 2, 'Harbor Street Books', 'orders@harborbooks.example', 'Tacoma', 'BPA-Free Receipt Paper (50pk)', 'Labels & Consumables', 'Thermal labels, receipt paper rolls, and shipping ribbons', '42.00', '5'),
    ('org_demo_stockroom', 'ORD-2026-026', DATE '2026-12-04', 1, 'Summit Outdoor Gear', 'ops@summitgear.example', 'Denver', 'Magnetic Pallet Markers (50pk)', 'Warehouse Storage', 'Heavy-duty shelf bins, pallet markers, and tote dividers', '27.50', '8')
) AS v(
  org_id,
  order_id,
  order_date,
  line_no,
  customer_name,
  customer_email,
  customer_city,
  product_name,
  category_name,
  category_description,
  unit_price,
  quantity
)
WHERE NOT EXISTS (
  SELECT 1
  FROM staging.flat_sales existing
  WHERE existing.org_id = v.org_id
    AND existing.order_id = v.order_id
    AND existing.line_no = v.line_no
);
