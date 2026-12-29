ALTER TABLE stock_movements ADD COLUMN request_key text;
--> statement-breakpoint
CREATE UNIQUE INDEX uq_stock_movements_request_key
  ON stock_movements(request_key) WHERE request_key IS NOT NULL;
