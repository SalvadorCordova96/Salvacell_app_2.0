ALTER TABLE financial_debt_payments
  ADD COLUMN application_mode text NOT NULL DEFAULT 'principal_reduction',
  ADD COLUMN installments_advanced integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE financial_debt_payments
  ADD CONSTRAINT financial_debt_payment_application_values CHECK (
    (application_mode='principal_reduction' AND installments_advanced=0)
    OR (application_mode='advance_installments' AND installments_advanced BETWEEN 1 AND 520)
  );
--> statement-breakpoint
ALTER TABLE financial_obligations
  ADD COLUMN priority smallint NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5);
--> statement-breakpoint
CREATE TABLE financial_obligation_changes (
  id serial PRIMARY KEY,
  obligation_id integer NOT NULL REFERENCES financial_obligations(id) ON DELETE RESTRICT,
  occurrence_id integer REFERENCES financial_obligation_occurrences(id) ON DELETE RESTRICT,
  related_occurrence_id integer REFERENCES financial_obligation_occurrences(id) ON DELETE RESTRICT,
  request_key text NOT NULL UNIQUE CHECK (request_key ~ '^[A-Za-z0-9-]{8,100}$'),
  change_type text NOT NULL CHECK (change_type IN ('updated','rescheduled','cancelled')),
  apply_to text CHECK (apply_to IS NULL OR apply_to IN ('occurrence','future')),
  previous_snapshot jsonb NOT NULL,
  new_snapshot jsonb NOT NULL,
  request_payload jsonb NOT NULL,
  result jsonb NOT NULL,
  reason text NOT NULL DEFAULT '' CHECK (length(reason)<=500),
  actor_name text NOT NULL CHECK (length(trim(actor_name)) BETWEEN 1 AND 160),
  changed_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  changed_at text NOT NULL,
  CHECK ((change_type='updated' AND apply_to IS NOT NULL) OR (change_type<>'updated' AND apply_to IS NULL)),
  CHECK ((change_type='updated' AND reason='') OR (change_type<>'updated' AND length(trim(reason)) BETWEEN 1 AND 500)),
  CHECK ((change_type='rescheduled' AND occurrence_id IS NOT NULL AND related_occurrence_id IS NOT NULL)
      OR (change_type<>'rescheduled' AND related_occurrence_id IS NULL))
);
--> statement-breakpoint
CREATE INDEX idx_financial_obligation_changes_obligation ON financial_obligation_changes(obligation_id,id);
--> statement-breakpoint
CREATE INDEX idx_financial_obligation_changes_occurrence ON financial_obligation_changes(occurrence_id,id);
