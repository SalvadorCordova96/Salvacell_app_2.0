CREATE TABLE financial_movement_evidence (
  id serial PRIMARY KEY,
  movement_id integer NOT NULL REFERENCES financial_movements(id) ON DELETE RESTRICT,
  request_key text NOT NULL UNIQUE CHECK (request_key ~ '^[A-Za-z0-9-]{8,100}$'),
  storage_key text NOT NULL UNIQUE CHECK (storage_key ~ '^[a-f0-9-]{36}[.](jpg|png|webp)$'),
  original_name text NOT NULL CHECK (length(trim(original_name)) BETWEEN 1 AND 120),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 12000000),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  created_at text NOT NULL,
  deleted_at text,
  delete_reason text NOT NULL DEFAULT '',
  deleted_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  CHECK ((deleted_at IS NULL AND delete_reason='') OR (deleted_at IS NOT NULL AND length(trim(delete_reason)) BETWEEN 1 AND 240))
);
--> statement-breakpoint
CREATE INDEX idx_financial_movement_evidence_movement ON financial_movement_evidence(movement_id,created_at);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_financial_movement_evidence_active ON financial_movement_evidence(movement_id) WHERE deleted_at IS NULL;
