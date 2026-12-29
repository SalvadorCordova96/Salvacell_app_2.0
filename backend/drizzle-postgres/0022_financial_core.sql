CREATE TABLE financial_accounts (
  id serial PRIMARY KEY,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  scope text NOT NULL CHECK (scope IN ('business','personal')),
  kind text NOT NULL CHECK (kind IN ('cash','bank','card','digital','other')),
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  active integer NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (name,scope,currency)
);
--> statement-breakpoint
CREATE INDEX idx_financial_accounts_active ON financial_accounts(scope,active);
--> statement-breakpoint
CREATE TABLE financial_categories (
  id serial PRIMARY KEY,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  scope text NOT NULL CHECK (scope IN ('business','personal','both')),
  kind text NOT NULL CHECK (kind IN ('income','expense','debt','obligation','other')),
  active integer NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  sort integer NOT NULL DEFAULT 0,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (name,scope,kind)
);
--> statement-breakpoint
CREATE INDEX idx_financial_categories_scope_active ON financial_categories(scope,active,sort);
--> statement-breakpoint
CREATE TABLE financial_debts (
  id serial PRIMARY KEY,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
  creditor text NOT NULL DEFAULT '',
  scope text NOT NULL CHECK (scope IN ('business','personal')),
  kind text NOT NULL CHECK (kind IN ('loan','credit','financed_purchase','informal','interest_free','interest_bearing','other')),
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  principal_cents integer NOT NULL CHECK (principal_cents > 0),
  initial_balance_cents integer NOT NULL CHECK (initial_balance_cents BETWEEN 0 AND principal_cents),
  interest_type text NOT NULL DEFAULT 'unknown' CHECK (interest_type IN ('unknown','none','fixed','rate')),
  interest_rate_bps integer CHECK (interest_rate_bps IS NULL OR interest_rate_bps >= 0),
  interest_fixed_cents integer CHECK (interest_fixed_cents IS NULL OR interest_fixed_cents >= 0),
  target_payment_cents integer CHECK (target_payment_cents IS NULL OR target_payment_cents > 0),
  frequency text NOT NULL DEFAULT 'custom' CHECK (frequency IN ('daily','weekly','every_n_weeks','every_15_days','twice_monthly','monthly','bimonthly','quarterly','annual','custom')),
  started_on date NOT NULL,
  next_due_on date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paid','archived')),
  notes text NOT NULL DEFAULT '',
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX idx_financial_debts_scope_status ON financial_debts(scope,status,next_due_on);
--> statement-breakpoint
CREATE TABLE financial_obligations (
  id serial PRIMARY KEY,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
  scope text NOT NULL CHECK (scope IN ('business','personal')),
  category_id integer REFERENCES financial_categories(id) ON DELETE RESTRICT,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  frequency text NOT NULL CHECK (frequency IN ('once','daily','weekly','every_n_weeks','every_15_days','twice_monthly','monthly','bimonthly','quarterly','annual','custom')),
  custom_interval_days integer CHECK (custom_interval_days IS NULL OR custom_interval_days > 0),
  next_due_on date NOT NULL,
  active integer NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  notes text NOT NULL DEFAULT '',
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX idx_financial_obligations_due ON financial_obligations(scope,active,next_due_on);
--> statement-breakpoint
CREATE TABLE financial_movements (
  id serial PRIMARY KEY,
  request_key text NOT NULL UNIQUE,
  scope text NOT NULL CHECK (scope IN ('business','personal')),
  account_id integer NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('opening_balance','income','expense','financing_received','debt_principal_payment','debt_interest_payment','debt_fee','owner_withdrawal','salary_payment','transfer_in','transfer_out','reserve','reserve_release','inventory_purchase','refund','adjustment','other')),
  signed_amount_cents integer NOT NULL CHECK (signed_amount_cents <> 0),
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  category_id integer REFERENCES financial_categories(id) ON DELETE RESTRICT,
  business_date date NOT NULL,
  occurred_at text NOT NULL,
  description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 240),
  reference text NOT NULL DEFAULT '',
  source_type text,
  source_id integer,
  debt_id integer REFERENCES financial_debts(id) ON DELETE RESTRICT,
  reverses_movement_id integer REFERENCES financial_movements(id) ON DELETE RESTRICT,
  created_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  CHECK ((source_type IS NULL AND source_id IS NULL) OR (source_type IS NOT NULL AND source_id IS NOT NULL)),
  CHECK ((kind IN ('income','financing_received','transfer_in','reserve_release') AND signed_amount_cents > 0)
      OR (kind IN ('expense','debt_principal_payment','debt_interest_payment','debt_fee','owner_withdrawal','salary_payment','transfer_out','reserve','inventory_purchase','refund') AND signed_amount_cents < 0)
      OR kind IN ('opening_balance','adjustment','other'))
);
--> statement-breakpoint
CREATE INDEX idx_financial_movements_scope_date ON financial_movements(scope,business_date,id);
--> statement-breakpoint
CREATE INDEX idx_financial_movements_account_date ON financial_movements(account_id,business_date,id);
--> statement-breakpoint
CREATE INDEX idx_financial_movements_category_date ON financial_movements(category_id,business_date);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_financial_movement_source ON financial_movements(source_type,source_id) WHERE source_type IS NOT NULL AND source_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX uq_financial_movement_reversal ON financial_movements(reverses_movement_id) WHERE reverses_movement_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE financial_obligation_occurrences (
  id serial PRIMARY KEY,
  obligation_id integer NOT NULL REFERENCES financial_obligations(id) ON DELETE RESTRICT,
  due_on date NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','cancelled')),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  UNIQUE (obligation_id,due_on)
);
--> statement-breakpoint
CREATE INDEX idx_financial_obligation_occurrence_due ON financial_obligation_occurrences(status,due_on);
--> statement-breakpoint
ALTER TABLE financial_movements ADD COLUMN obligation_occurrence_id integer REFERENCES financial_obligation_occurrences(id) ON DELETE RESTRICT;
--> statement-breakpoint
CREATE TABLE financial_debt_payments (
  id serial PRIMARY KEY,
  request_key text NOT NULL UNIQUE,
  debt_id integer NOT NULL REFERENCES financial_debts(id) ON DELETE RESTRICT,
  movement_id integer NOT NULL UNIQUE REFERENCES financial_movements(id) ON DELETE RESTRICT,
  principal_cents integer NOT NULL CHECK (principal_cents >= 0),
  interest_cents integer NOT NULL DEFAULT 0 CHECK (interest_cents >= 0),
  fee_cents integer NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  paid_at text NOT NULL,
  notes text NOT NULL DEFAULT '',
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  CHECK (principal_cents + interest_cents + fee_cents > 0)
);
--> statement-breakpoint
CREATE INDEX idx_financial_debt_payments_debt_date ON financial_debt_payments(debt_id,paid_at);
