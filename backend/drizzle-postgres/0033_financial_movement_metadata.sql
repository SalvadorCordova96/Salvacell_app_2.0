ALTER TABLE financial_movements
  ADD COLUMN payment_method text NOT NULL DEFAULT '',
  ADD COLUMN beneficiary text NOT NULL DEFAULT '',
  ADD COLUMN notes text NOT NULL DEFAULT '',
  ADD CONSTRAINT financial_movement_metadata CHECK (
    length(payment_method) <= 80
    AND length(beneficiary) <= 160
    AND length(notes) <= 500
    AND (payment_method = '' OR kind IN ('income', 'expense'))
    AND (beneficiary = '' OR kind IN ('income', 'expense'))
    AND (notes = '' OR kind IN ('income', 'expense'))
  );
