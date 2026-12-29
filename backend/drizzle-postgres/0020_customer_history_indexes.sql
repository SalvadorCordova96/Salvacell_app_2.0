DROP INDEX IF EXISTS idx_orders_customer_id;
DROP INDEX IF EXISTS idx_sales_customer_id;
CREATE INDEX idx_orders_customer_history ON orders(customer_id,created_at DESC,id DESC);
CREATE INDEX idx_sales_customer_history ON sales(customer_id,created_at DESC,id DESC);
