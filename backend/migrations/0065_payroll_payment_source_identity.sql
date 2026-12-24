-- Preserve the journal source ID for each payroll payment without mutating
-- immutable posted journal entries.
ALTER TABLE payroll.payroll_payment
    ADD COLUMN journal_source_id UUID;

UPDATE payroll.payroll_payment pp
SET journal_source_id = je.source_id
FROM accounting.journal_entry je
WHERE pp.company_id = je.company_id
  AND pp.journal_id = je.id
  AND je.source_type = 'PAYROLL_PAYMENT';
