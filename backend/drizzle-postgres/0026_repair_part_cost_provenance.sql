ALTER TABLE part_requests
  ADD COLUMN supplier_id integer REFERENCES suppliers(id),
  ADD COLUMN part_cost_source_response_id integer REFERENCES supplier_responses(id),
  ADD COLUMN part_cost_source_quote_id integer REFERENCES part_quotes(id);

ALTER TABLE part_requests
  ADD CONSTRAINT part_requests_cost_source_one
  CHECK (part_cost_source_response_id IS NULL OR part_cost_source_quote_id IS NULL);
