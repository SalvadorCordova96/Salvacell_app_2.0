ALTER TABLE financial_source_account_mappings DROP CONSTRAINT financial_source_account_mappings_source_type_check;
--> statement-breakpoint
ALTER TABLE financial_source_account_mappings ADD CONSTRAINT financial_source_account_mappings_source_type_check
  CHECK (source_type IN ('order_payment','sale','supplier_payment','refund','cash_outflow'));
--> statement-breakpoint
ALTER TABLE financial_source_events DROP CONSTRAINT financial_source_events_source_type_check;
--> statement-breakpoint
ALTER TABLE financial_source_events ADD CONSTRAINT financial_source_events_source_type_check
  CHECK (source_type IN ('order_payment','sale','supplier_payment','refund','cash_outflow'));
