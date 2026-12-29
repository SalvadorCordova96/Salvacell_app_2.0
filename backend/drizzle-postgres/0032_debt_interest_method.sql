ALTER TABLE financial_debts
  ADD COLUMN interest_method text,
  ADD COLUMN interest_accrual_start_on date,
  ADD CONSTRAINT financial_debt_interest_method CHECK (
    (interest_type = 'rate'
      AND (interest_method IS NULL OR interest_method IN ('simple_actual_365', 'simple_actual_360', 'manual'))
      AND ((interest_method IS NOT NULL AND interest_method IN ('simple_actual_365', 'simple_actual_360') AND interest_accrual_start_on IS NOT NULL AND (next_due_on IS NULL OR interest_accrual_start_on <= next_due_on))
        OR (interest_method IS NOT NULL AND interest_method = 'manual' AND interest_accrual_start_on IS NULL)
        OR (interest_method IS NULL AND interest_accrual_start_on IS NULL)))
    OR (interest_type <> 'rate' AND interest_method IS NULL AND interest_accrual_start_on IS NULL)
  );
