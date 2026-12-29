UPDATE financial_source_events e
SET business_date = (p.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date
FROM payments p
WHERE e.source_type = 'order_payment'
  AND e.source_id = p.id
  AND e.business_date IS DISTINCT FROM (p.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date;
--> statement-breakpoint
UPDATE financial_source_events e
SET business_date = (s.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date
FROM sales s
WHERE e.source_type = 'sale'
  AND e.source_id = s.id
  AND e.business_date IS DISTINCT FROM (s.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date;
--> statement-breakpoint
UPDATE financial_source_events e
SET business_date = (sp.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date
FROM supplier_payments sp
WHERE e.source_type = 'supplier_payment'
  AND e.source_id = sp.id
  AND e.business_date IS DISTINCT FROM (sp.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date;
--> statement-breakpoint
UPDATE financial_source_events e
SET business_date = (r.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date
FROM order_resolutions r
WHERE e.source_type = 'refund'
  AND e.source_id = r.id
  AND e.business_date IS DISTINCT FROM (r.created_at::timestamptz AT TIME ZONE 'America/Tijuana')::date;
--> statement-breakpoint
UPDATE financial_movements m
SET business_date = e.business_date
FROM financial_source_events e
WHERE m.source_type = e.source_type
  AND m.source_id = e.source_id
  AND e.source_type IN ('order_payment', 'sale', 'supplier_payment', 'refund')
  AND m.business_date IS DISTINCT FROM e.business_date;
--> statement-breakpoint
UPDATE financial_movements reversal
SET business_date = (reversal.occurred_at::timestamptz AT TIME ZONE 'America/Tijuana')::date
FROM financial_movements original
JOIN financial_source_events e
  ON e.source_type = original.source_type
 AND e.source_id = original.source_id
WHERE reversal.reverses_movement_id = original.id
  AND reversal.source_type = e.source_type || '_void'
  AND reversal.source_id = e.source_id
  AND reversal.business_date IS DISTINCT FROM
      (reversal.occurred_at::timestamptz AT TIME ZONE 'America/Tijuana')::date;
