CREATE TABLE financial_source_account_mappings (
  id serial PRIMARY KEY,
  source_type text NOT NULL CHECK (source_type IN ('order_payment','sale','supplier_payment','refund')),
  method text NOT NULL CHECK (length(trim(method)) BETWEEN 1 AND 80),
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  account_id integer NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  active integer NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE(source_type,method,currency)
);
--> statement-breakpoint
CREATE INDEX idx_financial_source_mapping_account ON financial_source_account_mappings(account_id,active);
--> statement-breakpoint
CREATE TABLE financial_source_events (
  id serial PRIMARY KEY,
  source_type text NOT NULL CHECK (source_type IN ('order_payment','sale','supplier_payment','refund')),
  source_id integer NOT NULL,
  method text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('MXN','USD')),
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  direction text NOT NULL CHECK (direction IN ('in','out')),
  business_date date NOT NULL,
  description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 240),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','linked','voided')),
  movement_id integer REFERENCES financial_movements(id) ON DELETE RESTRICT,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  created_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE(source_type,source_id),
  CHECK ((status='linked' AND movement_id IS NOT NULL) OR (status<>'linked' AND movement_id IS NULL))
);
--> statement-breakpoint
CREATE INDEX idx_financial_source_events_status ON financial_source_events(status,source_type,method,currency,business_date,id);
--> statement-breakpoint
ALTER TABLE sale_items ADD COLUMN unit_cost_cents integer CHECK (unit_cost_cents IS NULL OR unit_cost_cents>=0);
--> statement-breakpoint
ALTER TABLE sale_items ADD COLUMN cost_currency text CHECK (cost_currency IS NULL OR cost_currency IN ('MXN','USD'));
--> statement-breakpoint
INSERT INTO financial_source_events(source_type,source_id,method,currency,amount_cents,direction,business_date,description,status,created_at,updated_at)
SELECT 'order_payment',p.id,p.method,o.currency,p.amount_cents,'in',p.created_at::date,'Cobro histórico de orden · '||p.kind,'pending',p.created_at,p.created_at
FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.voided_at IS NULL AND p.kind<>'ajuste_historico' AND p.amount_cents>0
ON CONFLICT(source_type,source_id) DO NOTHING;
--> statement-breakpoint
INSERT INTO financial_source_events(source_type,source_id,method,currency,amount_cents,direction,business_date,description,status,created_at,updated_at)
SELECT 'sale',s.id,s.method,s.currency,s.total_cents-s.order_payment_cents,'in',s.created_at::date,'Venta histórica de accesorios · '||s.id,'pending',s.created_at,s.created_at
FROM sales s WHERE s.voided_at IS NULL AND s.total_cents>s.order_payment_cents
ON CONFLICT(source_type,source_id) DO NOTHING;
--> statement-breakpoint
INSERT INTO financial_source_events(source_type,source_id,method,currency,amount_cents,direction,business_date,description,status,created_at,updated_at)
SELECT 'supplier_payment',sp.id,sp.method,po.currency,sp.amount_cents,'out',sp.created_at::date,'Pago histórico a proveedor · compra '||sp.purchase_order_id,'pending',sp.created_at,sp.created_at
FROM supplier_payments sp JOIN purchase_orders po ON po.id=sp.purchase_order_id WHERE sp.voided_at IS NULL AND sp.amount_cents>0
ON CONFLICT(source_type,source_id) DO NOTHING;
--> statement-breakpoint
INSERT INTO financial_source_events(source_type,source_id,method,currency,amount_cents,direction,business_date,description,status,created_at,updated_at)
SELECT 'refund',r.id,r.method,r.currency,r.amount_cents,'out',r.created_at::date,'Devolución histórica de orden · '||r.order_id,'pending',r.created_at,r.created_at
FROM order_resolutions r WHERE r.kind='refund' AND r.method IS NOT NULL AND r.amount_cents>0
ON CONFLICT(source_type,source_id) DO NOTHING;
--> statement-breakpoint
