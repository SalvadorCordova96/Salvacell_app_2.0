CREATE TABLE financial_debt_schedule_changes (
  id serial PRIMARY KEY,
  debt_id integer NOT NULL REFERENCES financial_debts(id) ON DELETE RESTRICT,
  previous_next_due_on date NOT NULL,
  new_next_due_on date NOT NULL,
  change_type text NOT NULL CHECK (change_type IN ('suspension', 'reschedule')),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  actor_name text NOT NULL CHECK (length(trim(actor_name)) BETWEEN 1 AND 160),
  changed_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  changed_at text NOT NULL
);

CREATE INDEX idx_financial_debt_schedule_changes_debt ON financial_debt_schedule_changes(debt_id, id);
