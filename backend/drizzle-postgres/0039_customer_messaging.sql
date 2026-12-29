CREATE TABLE IF NOT EXISTS customer_messaging_accounts (
  id serial PRIMARY KEY,
  account_key text NOT NULL UNIQUE,
  channel text NOT NULL DEFAULT 'whatsapp',
  display_name text NOT NULL DEFAULT 'WhatsApp Salvacel',
  phone_e164 text,
  status text NOT NULL DEFAULT 'disconnected',
  last_event_at text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CONSTRAINT customer_messaging_account_channel CHECK (channel IN ('whatsapp')),
  CONSTRAINT customer_messaging_account_status CHECK (status IN ('not_configured','plugin_missing','disconnected','linking','connected','degraded'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS customer_conversations (
  id serial PRIMARY KEY,
  account_id integer NOT NULL REFERENCES customer_messaging_accounts(id),
  external_chat_id text NOT NULL,
  contact_phone_raw text NOT NULL DEFAULT '',
  contact_phone_normalized text NOT NULL DEFAULT '',
  contact_display_name text NOT NULL DEFAULT '',
  customer_id integer REFERENCES customers(id) ON DELETE SET NULL,
  identity_status text NOT NULL DEFAULT 'unmatched',
  candidate_customer_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'open',
  assigned_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  unread_count integer NOT NULL DEFAULT 0,
  revision integer NOT NULL DEFAULT 0,
  last_message_at text,
  last_message_preview text NOT NULL DEFAULT '',
  last_inbound_at text,
  pending_grouping_until text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CONSTRAINT customer_conversation_identity_status CHECK (identity_status IN ('unmatched','ambiguous','confirmed')),
  CONSTRAINT customer_conversation_status CHECK (status IN ('open','pending_reply','resolved')),
  CONSTRAINT customer_conversation_unread_nonneg CHECK (unread_count >= 0),
  CONSTRAINT customer_conversation_revision_nonneg CHECK (revision >= 0),
  CONSTRAINT customer_conversation_candidates_array CHECK (jsonb_typeof(candidate_customer_ids) = 'array')
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_conversations_account_chat
  ON customer_conversations (account_id, external_chat_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_conversations_status_activity
  ON customer_conversations (status, last_message_at DESC NULLS LAST, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_conversations_phone_norm
  ON customer_conversations (contact_phone_normalized);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_conversations_customer_id
  ON customer_conversations (customer_id) WHERE customer_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS customer_reply_proposals (
  id serial PRIMARY KEY,
  conversation_id integer NOT NULL REFERENCES customer_conversations(id) ON DELETE CASCADE,
  base_revision integer NOT NULL,
  run_id text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'queued',
  draft_text text NOT NULL DEFAULT '',
  explanation text NOT NULL DEFAULT '',
  doubts jsonb NOT NULL DEFAULT '[]'::jsonb,
  authorized_references jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_message_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  instruction_version_id integer,
  model_profile_id text,
  operator_guidance text,
  selected_order_id integer REFERENCES orders(id) ON DELETE SET NULL,
  attempts integer NOT NULL DEFAULT 0,
  lease_token text,
  next_attempt_at text,
  started_at text,
  finished_at text,
  error_code text,
  error_message text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CONSTRAINT customer_proposal_status CHECK (status IN ('queued','analyzing','ready','needs_clarification','stale','approved','discarded','failed')),
  CONSTRAINT customer_proposal_attempts_nonneg CHECK (attempts >= 0),
  CONSTRAINT customer_proposal_arrays CHECK (
    jsonb_typeof(doubts) = 'array'
    AND jsonb_typeof(authorized_references) = 'array'
    AND jsonb_typeof(source_message_ids) = 'array'
  )
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_reply_proposals_conv_latest
  ON customer_reply_proposals (conversation_id, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_reply_proposals_queue
  ON customer_reply_proposals (status, next_attempt_at, id)
  WHERE status IN ('queued','analyzing');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS customer_messages (
  id serial PRIMARY KEY,
  conversation_id integer NOT NULL REFERENCES customer_conversations(id) ON DELETE CASCADE,
  account_id integer NOT NULL REFERENCES customer_messaging_accounts(id),
  external_message_id text,
  direction text NOT NULL,
  origin text NOT NULL,
  body_text text NOT NULL DEFAULT '',
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  delivery_state text NOT NULL DEFAULT 'received',
  actor_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  proposal_id integer REFERENCES customer_reply_proposals(id) ON DELETE SET NULL,
  idempotency_key text,
  provider_receipt jsonb,
  reconcile_required integer NOT NULL DEFAULT 0,
  error_code text,
  error_message text,
  occurred_at text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CONSTRAINT customer_message_direction CHECK (direction IN ('inbound','outbound')),
  CONSTRAINT customer_message_origin CHECK (origin IN ('customer','operator_manual','operator_assisted','phone_sync','system')),
  CONSTRAINT customer_message_delivery_state CHECK (delivery_state IN ('received','queued','sending','accepted_by_channel','delivered','read','failed','unknown')),
  CONSTRAINT customer_message_attachments_array CHECK (jsonb_typeof(attachments) = 'array'),
  CONSTRAINT customer_message_reconcile_bool CHECK (reconcile_required IN (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_messages_account_external_id
  ON customer_messages (account_id, external_message_id)
  WHERE external_message_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_messages_idempotency_key
  ON customer_messages (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_messages_conv_order
  ON customer_messages (conversation_id, occurred_at DESC, id DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS customer_outbound_jobs (
  id serial PRIMARY KEY,
  conversation_id integer NOT NULL REFERENCES customer_conversations(id) ON DELETE CASCADE,
  message_id integer NOT NULL REFERENCES customer_messages(id) ON DELETE CASCADE,
  proposal_id integer REFERENCES customer_reply_proposals(id) ON DELETE SET NULL,
  account_id integer NOT NULL REFERENCES customer_messaging_accounts(id),
  expected_revision integer NOT NULL,
  recipient_phone text NOT NULL,
  final_text text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  approved_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  approved_at text NOT NULL,
  state text NOT NULL DEFAULT 'approved',
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  lease_token text,
  started_at text,
  next_attempt_at text,
  external_message_id text,
  last_error_code text,
  last_error_message text,
  reconcile_required integer NOT NULL DEFAULT 0,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CONSTRAINT customer_outbound_job_state CHECK (state IN ('approved','sending','accepted_by_channel','delivered','read','failed','unknown')),
  CONSTRAINT customer_outbound_job_attempts CHECK (attempts >= 0 AND max_attempts >= 1),
  CONSTRAINT customer_outbound_job_reconcile_bool CHECK (reconcile_required IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_outbound_jobs_queue
  ON customer_outbound_jobs (state, next_attempt_at, id)
  WHERE state IN ('approved','sending');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_outbound_jobs_external_msg
  ON customer_outbound_jobs (account_id, external_message_id)
  WHERE external_message_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS customer_conversation_events (
  seq bigserial PRIMARY KEY,
  conversation_id integer REFERENCES customer_conversations(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  conversation_revision integer,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at text NOT NULL,
  CONSTRAINT customer_conv_event_type CHECK (event_type IN ('message_received','message_sent','delivery_updated','proposal_updated','conversation_updated','channel_status_updated')),
  CONSTRAINT customer_conv_event_payload_object CHECK (jsonb_typeof(payload) = 'object')
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_conversation_events_conv_seq
  ON customer_conversation_events (conversation_id, seq DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS customer_messaging_config_versions (
  id serial PRIMARY KEY,
  version_number integer NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'draft',
  base_instructions text NOT NULL DEFAULT '',
  identity_tone text NOT NULL DEFAULT '',
  workshop_hours text NOT NULL DEFAULT '',
  public_knowledge text NOT NULL DEFAULT '',
  clarification_rules text NOT NULL DEFAULT '',
  escalation_rules text NOT NULL DEFAULT '',
  model_profile_id text,
  model_profiles jsonb NOT NULL DEFAULT '[]'::jsonb,
  grouping_window_seconds integer NOT NULL DEFAULT 8,
  max_concurrency integer NOT NULL DEFAULT 3,
  ai_timeout_ms integer NOT NULL DEFAULT 20000,
  proposals_paused integer NOT NULL DEFAULT 0,
  compiled_manifest_hash text,
  compiled_artifacts jsonb,
  published_at text,
  publish_error text,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  published_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  change_reason text NOT NULL DEFAULT '',
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CONSTRAINT customer_msg_cfg_status CHECK (status IN ('draft','active','archived','failed_publish')),
  CONSTRAINT customer_msg_cfg_bounds CHECK (
    grouping_window_seconds BETWEEN 0 AND 60
    AND max_concurrency BETWEEN 1 AND 8
    AND ai_timeout_ms BETWEEN 2000 AND 60000
    AND proposals_paused IN (0, 1)
  ),
  CONSTRAINT customer_msg_cfg_profiles_array CHECK (jsonb_typeof(model_profiles) = 'array')
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_msg_cfg_single_active
  ON customer_messaging_config_versions (status)
  WHERE status = 'active';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS customer_messaging_learned_rules (
  id serial PRIMARY KEY,
  scope text NOT NULL DEFAULT 'global',
  scope_value text NOT NULL DEFAULT '',
  instruction_text text NOT NULL,
  reason text NOT NULL,
  synthesized_rule text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  version integer NOT NULL DEFAULT 1,
  source_conversation_id integer REFERENCES customer_conversations(id) ON DELETE SET NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  activated_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  activated_at text,
  disabled_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  disabled_at text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CONSTRAINT customer_learned_rule_scope CHECK (scope IN ('global','repair_type','brand','customer_faq')),
  CONSTRAINT customer_learned_rule_status CHECK (status IN ('draft','active','disabled')),
  CONSTRAINT customer_learned_rule_version_pos CHECK (version >= 1)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_learned_rules_active
  ON customer_messaging_learned_rules (status, scope, id DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS customer_messaging_operator_prefs (
  user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  panel_open integer NOT NULL DEFAULT 1,
  panel_width integer NOT NULL DEFAULT 380,
  muted integer NOT NULL DEFAULT 1,
  default_filter text NOT NULL DEFAULT 'all',
  updated_at text NOT NULL,
  CONSTRAINT customer_operator_prefs_bounds CHECK (
    panel_open IN (0, 1)
    AND muted IN (0, 1)
    AND panel_width BETWEEN 300 AND 600
    AND default_filter IN ('all','open','pending_reply','resolved')
  )
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS customer_messaging_channel_sessions (
  link_session_id text PRIMARY KEY,
  account_id integer NOT NULL REFERENCES customer_messaging_accounts(id) ON DELETE CASCADE,
  actor_user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'linking',
  provider_session_key text,
  expires_at text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CONSTRAINT customer_channel_session_status CHECK (status IN ('linking','connected','expired','cancelled','failed'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_channel_sessions_account_actor
  ON customer_messaging_channel_sessions (account_id, actor_user_id, created_at DESC);
--> statement-breakpoint
INSERT INTO customer_messaging_accounts (account_key, channel, display_name, status, created_at, updated_at)
VALUES ('default', 'whatsapp', 'WhatsApp Salvacel', 'disconnected', now()::text, now()::text)
ON CONFLICT (account_key) DO NOTHING;
--> statement-breakpoint
UPDATE roles
SET permissions = permissions || '["messaging.read"]'::jsonb,
    updated_at = now()::text
WHERE key IN ('tecnico', 'caja')
  AND jsonb_typeof(permissions) = 'array'
  AND NOT (permissions @> '["messaging.read"]'::jsonb);
--> statement-breakpoint
UPDATE roles
SET permissions = permissions || '["messaging.send"]'::jsonb,
    updated_at = now()::text
WHERE key IN ('tecnico', 'caja')
  AND jsonb_typeof(permissions) = 'array'
  AND NOT (permissions @> '["messaging.send"]'::jsonb);
