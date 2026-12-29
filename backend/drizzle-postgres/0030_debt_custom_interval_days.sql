ALTER TABLE financial_debts ADD COLUMN custom_interval_days integer;
ALTER TABLE financial_debts ADD CONSTRAINT financial_debt_custom_interval_days CHECK (
  custom_interval_days IS NULL OR (frequency='custom' AND custom_interval_days BETWEEN 1 AND 3650)
);
