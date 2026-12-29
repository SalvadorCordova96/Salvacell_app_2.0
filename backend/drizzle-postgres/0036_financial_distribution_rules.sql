CREATE TABLE financial_distribution_rules (
  id serial PRIMARY KEY,
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  active boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  horizon_days integer NOT NULL CHECK (horizon_days BETWEEN 1 AND 365),
  reserve_cents integer NOT NULL CHECK (reserve_cents BETWEEN 0 AND 2000000000),
  remainder_policy text NOT NULL CHECK (remainder_policy IN ('unassigned','fund')),
  remainder_fund_id integer REFERENCES financial_funds(id) ON DELETE RESTRICT,
  destinations jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(destinations)='array'),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  updated_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE(currency,name),
  CHECK ((remainder_policy='fund' AND remainder_fund_id IS NOT NULL) OR (remainder_policy='unassigned' AND remainder_fund_id IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_financial_distribution_active_currency ON financial_distribution_rules(currency) WHERE active=TRUE;
--> statement-breakpoint
CREATE INDEX idx_financial_distribution_currency ON financial_distribution_rules(currency,active,name);
--> statement-breakpoint
CREATE TABLE financial_distribution_requests (
  id serial PRIMARY KEY,
  request_key text NOT NULL UNIQUE CHECK (request_key ~ '^[A-Za-z0-9-]{8,100}$'),
  action_type text NOT NULL CHECK (action_type IN ('save','apply')),
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  expected_revision integer NOT NULL CHECK (expected_revision>=0),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object'),
  result jsonb NOT NULL CHECK (jsonb_typeof(result)='object'),
  created_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX idx_financial_distribution_requests_created ON financial_distribution_requests(created_at DESC,id DESC);
