ALTER TABLE financial_obligations ADD COLUMN second_monthly_day integer;
ALTER TABLE financial_obligation_occurrences DROP CONSTRAINT financial_obligation_occurrences_status_check;
ALTER TABLE financial_obligation_occurrences ADD CONSTRAINT financial_obligation_occurrences_status_check CHECK (status IN ('pending','partially_paid','paid','cancelled','rescheduled'));
ALTER TABLE financial_obligations ADD CONSTRAINT financial_obligation_second_monthly_day CHECK (second_monthly_day IS NULL OR second_monthly_day BETWEEN 1 AND 31);
--> statement-breakpoint
CREATE TABLE financial_budgets (
  id serial PRIMARY KEY,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  scope text NOT NULL CHECK (scope IN ('business','personal')),
  category_id integer REFERENCES financial_categories(id) ON DELETE RESTRICT,
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  period_start date NOT NULL,
  limit_cents integer NOT NULL CHECK (limit_cents > 0),
  active integer NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  notes text NOT NULL DEFAULT '',
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (scope,name,currency,period_start)
);
--> statement-breakpoint
CREATE INDEX idx_financial_budgets_scope_period ON financial_budgets(scope,period_start,active);
--> statement-breakpoint
CREATE TABLE financial_funds (
  id serial PRIMARY KEY,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  scope text NOT NULL CHECK (scope IN ('business','personal')),
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  target_cents integer CHECK (target_cents IS NULL OR target_cents > 0),
  target_date date,
  active integer NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  notes text NOT NULL DEFAULT '',
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (scope,name,currency)
);
--> statement-breakpoint
CREATE INDEX idx_financial_funds_scope_active ON financial_funds(scope,active,name);
--> statement-breakpoint
CREATE TABLE financial_fund_movements (
  id serial PRIMARY KEY,
  request_key text NOT NULL UNIQUE,
  fund_id integer NOT NULL REFERENCES financial_funds(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('contribution','release','transfer_in','transfer_out','adjustment')),
  signed_amount_cents integer NOT NULL CHECK (signed_amount_cents <> 0),
  business_date date NOT NULL,
  description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 240),
  paired_movement_id integer REFERENCES financial_fund_movements(id) ON DELETE RESTRICT,
  created_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  CHECK ((kind IN ('contribution','transfer_in') AND signed_amount_cents > 0) OR (kind IN ('release','transfer_out') AND signed_amount_cents < 0) OR kind='adjustment')
);
--> statement-breakpoint
CREATE INDEX idx_financial_fund_movements_fund_date ON financial_fund_movements(fund_id,business_date,id);
--> statement-breakpoint
CREATE TABLE financial_transfers (
  id serial PRIMARY KEY,
  request_key text NOT NULL UNIQUE,
  from_account_id integer NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  to_account_id integer NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  from_scope text NOT NULL CHECK (from_scope IN ('business','personal')),
  to_scope text NOT NULL CHECK (to_scope IN ('business','personal')),
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  transfer_date date NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('internal','salary','owner_withdrawal','other')),
  description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 240),
  out_movement_id integer NOT NULL UNIQUE REFERENCES financial_movements(id) ON DELETE RESTRICT,
  in_movement_id integer NOT NULL UNIQUE REFERENCES financial_movements(id) ON DELETE RESTRICT,
  created_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  CHECK (from_account_id <> to_account_id),
  CHECK ((purpose IN ('salary','owner_withdrawal') AND from_scope='business' AND to_scope='personal') OR (purpose IN ('internal','other') AND from_scope=to_scope))
);
--> statement-breakpoint
CREATE INDEX idx_financial_transfers_date ON financial_transfers(transfer_date,from_scope,to_scope);
--> statement-breakpoint
CREATE TABLE financial_salary_settings (
  id serial PRIMARY KEY,
  monthly_target_cents integer NOT NULL CHECK (monthly_target_cents > 0),
  starts_on date NOT NULL,
  accrual_method text NOT NULL CHECK (accrual_method IN ('calendar_days')),
  active integer NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_financial_salary_settings_active ON financial_salary_settings(active) WHERE active=1;
--> statement-breakpoint
CREATE TABLE financial_salary_payments (
  id serial PRIMARY KEY,
  request_key text NOT NULL UNIQUE,
  transfer_id integer NOT NULL UNIQUE REFERENCES financial_transfers(id) ON DELETE RESTRICT,
  salary_setting_id integer NOT NULL REFERENCES financial_salary_settings(id) ON DELETE RESTRICT,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  paid_at date NOT NULL,
  created_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX idx_financial_salary_payments_date ON financial_salary_payments(paid_at,id);
--> statement-breakpoint
CREATE TABLE financial_obligation_payments (
  id serial PRIMARY KEY,
  request_key text NOT NULL UNIQUE,
  occurrence_id integer NOT NULL REFERENCES financial_obligation_occurrences(id) ON DELETE RESTRICT,
  movement_id integer NOT NULL UNIQUE REFERENCES financial_movements(id) ON DELETE RESTRICT,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  paid_at date NOT NULL,
  notes text NOT NULL DEFAULT '',
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX idx_financial_obligation_payments_occurrence ON financial_obligation_payments(occurrence_id,paid_at,id);
--> statement-breakpoint
INSERT INTO financial_obligation_payments(request_key,occurrence_id,movement_id,amount_cents,paid_at,notes,created_by_user_id)
SELECT m.request_key,m.obligation_occurrence_id,m.id,ABS(m.signed_amount_cents),m.business_date,'Pago previo a la ampliación de pagos parciales',m.created_by_user_id
FROM financial_movements m
WHERE m.obligation_occurrence_id IS NOT NULL
ON CONFLICT(request_key) DO NOTHING;
