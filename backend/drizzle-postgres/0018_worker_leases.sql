ALTER TABLE supplier_inbound_messages ADD COLUMN agent_processing_lease_token text;
--> statement-breakpoint
CREATE INDEX idx_supplier_inbound_agent_lease
  ON supplier_inbound_messages(agent_processing_state,agent_processing_started_at)
  WHERE agent_processing_state='dispatching';
