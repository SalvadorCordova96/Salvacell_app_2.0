ALTER TABLE orders
  ADD COLUMN customer_total_cents integer;

ALTER TABLE orders
  ADD CONSTRAINT orders_customer_total_nonnegative
  CHECK (customer_total_cents IS NULL OR customer_total_cents >= 0);

ALTER TABLE order_repairs
  ADD COLUMN customer_total_cents integer;

ALTER TABLE order_repairs
  ADD COLUMN part_cost_source_response_id integer REFERENCES supplier_responses(id);

ALTER TABLE order_repairs
  ADD CONSTRAINT order_repairs_customer_total_nonnegative
  CHECK (customer_total_cents IS NULL OR customer_total_cents >= 0);

ALTER TABLE order_repairs
  ADD COLUMN part_cost_source_quote_id integer REFERENCES part_quotes(id);
