ALTER TABLE financial_debts ADD COLUMN interval_weeks integer;
ALTER TABLE financial_debts ADD CONSTRAINT financial_debt_interval_weeks CHECK (
  interval_weeks IS NULL OR (frequency='every_n_weeks' AND interval_weeks BETWEEN 1 AND 520)
);
