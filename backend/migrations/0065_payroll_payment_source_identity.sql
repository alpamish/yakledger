-- Earlier payroll payment posting generated an unrelated journal source UUID
-- before inserting the payment row. Align linked journals to the payment ID so
-- the source-document reversal workflow can verify its exact identity.
UPDATE accounting.journal_entry je
SET source_id = pp.id
FROM payroll.payroll_payment pp
WHERE pp.company_id = je.company_id
  AND pp.journal_id = je.id
  AND je.source_type = 'PAYROLL_PAYMENT'
  AND je.source_id IS DISTINCT FROM pp.id;
