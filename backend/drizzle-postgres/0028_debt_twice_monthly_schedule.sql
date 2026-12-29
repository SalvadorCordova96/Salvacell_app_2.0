ALTER TABLE financial_debts ADD COLUMN second_monthly_day integer;
ALTER TABLE financial_debts ADD CONSTRAINT financial_debt_second_monthly_day CHECK (
  second_monthly_day IS NULL OR (frequency='twice_monthly' AND second_monthly_day BETWEEN 1 AND 31)
);
