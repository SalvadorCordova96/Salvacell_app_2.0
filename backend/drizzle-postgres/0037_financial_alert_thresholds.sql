CREATE TABLE financial_alert_thresholds (
  id serial PRIMARY KEY,
  scope text NOT NULL CHECK (scope IN ('business','personal')),
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  threshold_cents integer NOT NULL CHECK (threshold_cents BETWEEN 0 AND 2000000000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  updated_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE(scope,currency)
);
--> statement-breakpoint
CREATE TABLE financial_alert_threshold_requests (
  id serial PRIMARY KEY,
  request_key text NOT NULL UNIQUE CHECK (request_key ~ '^[A-Za-z0-9-]{8,100}$'),
  scope text NOT NULL CHECK (scope IN ('business','personal')),
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  expected_revision integer NOT NULL CHECK (expected_revision>=0),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object'),
  result jsonb NOT NULL CHECK (jsonb_typeof(result)='object'),
  created_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX idx_financial_alert_threshold_requests_created ON financial_alert_threshold_requests(created_at DESC,id DESC);
