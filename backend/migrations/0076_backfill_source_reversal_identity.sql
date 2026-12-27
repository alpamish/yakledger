-- Backfill source-document reversal identity from immutable journal links
-- for reversals posted before these columns were introduced.
UPDATE contractors.contractor_advance d
SET reversal_journal_id = r.id,
    reversed_at = COALESCE(d.reversed_at, r.posted_at, now()),
    reversal_reason = COALESCE(
        d.reversal_reason,
        (SELECT ae.after->>'reason'
           FROM core.audit_event ae
          WHERE ae.company_id = d.company_id
            AND ae.entity_type = 'CONTRACTOR_ADVANCE'
            AND ae.entity_id = d.id
            AND ae.action = 'CONTRACTOR_ADVANCE_REVERSED'
          ORDER BY ae.occurred_at DESC LIMIT 1),
        r.description
    )
FROM accounting.journal_entry o
JOIN accounting.journal_entry r ON r.reversal_of_id = o.id
WHERE d.status = 'REVERSED'
  AND d.reversal_journal_id IS NULL
  AND d.journal_id = o.id
  AND o.company_id = d.company_id
  AND o.source_type = 'CONTRACTOR_ADVANCE'
  AND o.source_id = d.journal_source_id;

UPDATE payroll.employee_advance d
SET reversal_journal_id = r.id,
    reversed_at = COALESCE(d.reversed_at, r.posted_at, now()),
    reversal_reason = COALESCE(
        d.reversal_reason,
        (SELECT ae.after->>'reason'
           FROM core.audit_event ae
          WHERE ae.company_id = d.company_id
            AND ae.entity_type = 'EMPLOYEE_ADVANCE'
            AND ae.entity_id = d.id
            AND ae.action = 'EMPLOYEE_ADVANCE_REVERSED'
          ORDER BY ae.occurred_at DESC LIMIT 1),
        r.description
    )
FROM accounting.journal_entry o
JOIN accounting.journal_entry r ON r.reversal_of_id = o.id
WHERE d.status = 'REVERSED'
  AND d.reversal_journal_id IS NULL
  AND d.journal_id = o.id
  AND o.company_id = d.company_id
  AND o.source_type = 'EMPLOYEE_ADVANCE'
  AND o.source_id = d.id;

UPDATE payroll.employee_loan d
SET reversal_journal_id = r.id,
    reversed_at = COALESCE(d.reversed_at, r.posted_at, now()),
    reversal_reason = COALESCE(
        d.reversal_reason,
        (SELECT ae.after->>'reason'
           FROM core.audit_event ae
          WHERE ae.company_id = d.company_id
            AND ae.entity_type = 'EMPLOYEE_LOAN'
            AND ae.entity_id = d.id
            AND ae.action = 'EMPLOYEE_LOAN_REVERSED'
          ORDER BY ae.occurred_at DESC LIMIT 1),
        r.description
    )
FROM accounting.journal_entry o
JOIN accounting.journal_entry r ON r.reversal_of_id = o.id
WHERE d.status = 'CANCELLED'
  AND d.reversal_journal_id IS NULL
  AND d.journal_id = o.id
  AND o.company_id = d.company_id
  AND o.source_type = 'EMPLOYEE_LOAN'
  AND o.source_id = d.id;

UPDATE payroll.employee_loan_repayment d
SET reversal_journal_id = r.id,
    reversed_at = COALESCE(d.reversed_at, r.posted_at, now()),
    reversal_reason = COALESCE(
        d.reversal_reason,
        (SELECT ae.after->>'reason'
           FROM core.audit_event ae
          WHERE ae.company_id = d.company_id
            AND ae.entity_type = 'EMPLOYEE_LOAN_REPAYMENT'
            AND ae.entity_id = d.id
            AND ae.action = 'EMPLOYEE_LOAN_REPAYMENT_REVERSED'
          ORDER BY ae.occurred_at DESC LIMIT 1),
        r.description
    )
FROM accounting.journal_entry o
JOIN accounting.journal_entry r ON r.reversal_of_id = o.id
WHERE d.status = 'REVERSED'
  AND d.reversal_journal_id IS NULL
  AND d.journal_id = o.id
  AND o.company_id = d.company_id
  AND o.source_type = 'EMPLOYEE_LOAN_REPAYMENT'
  AND o.source_id = d.id;

UPDATE payroll.payroll_payment d
SET reversal_journal_id = r.id,
    reversed_at = COALESCE(d.reversed_at, r.posted_at, now()),
    reversal_reason = COALESCE(
        d.reversal_reason,
        (SELECT ae.after->>'reason'
           FROM core.audit_event ae
          WHERE ae.company_id = d.company_id
            AND ae.entity_type = 'PAYROLL_PAYMENT'
            AND ae.entity_id = d.id
            AND ae.action = 'PAYROLL_PAYMENT_REVERSED'
          ORDER BY ae.occurred_at DESC LIMIT 1),
        r.description
    )
FROM accounting.journal_entry o
JOIN accounting.journal_entry r ON r.reversal_of_id = o.id
WHERE d.status = 'REVERSED'
  AND d.reversal_journal_id IS NULL
  AND d.journal_id = o.id
  AND o.company_id = d.company_id
  AND o.source_type = 'PAYROLL_PAYMENT'
  AND o.source_id = d.journal_source_id;

UPDATE payroll.payroll_run d
SET reversal_journal_id = r.id,
    reversed_at = COALESCE(d.reversed_at, r.posted_at, now()),
    reversal_reason = COALESCE(
        d.reversal_reason,
        (SELECT ae.after->>'reason'
           FROM core.audit_event ae
          WHERE ae.company_id = d.company_id
            AND ae.entity_type = 'PAYROLL_RUN'
            AND ae.entity_id = d.id
            AND ae.action = 'PAYROLL_RUN_REVERSED'
          ORDER BY ae.occurred_at DESC LIMIT 1),
        r.description
    )
FROM accounting.journal_entry o
JOIN accounting.journal_entry r ON r.reversal_of_id = o.id
WHERE d.status = 'REVERSED'
  AND d.reversal_journal_id IS NULL
  AND d.journal_id = o.id
  AND o.company_id = d.company_id
  AND o.source_type = 'PAYROLL_RUN'
  AND o.source_id = d.id;
