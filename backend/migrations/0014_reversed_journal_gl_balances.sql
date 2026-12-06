-- Phase 6 fix: reversed journals must stay in the GL.
--
-- A reversal posts an opposite journal and marks the original `REVERSED`. For
-- a reversed pair to net to zero, *both* the `REVERSED` original and its
-- `POSTED` reversal must be counted. Filtering on `status = 'POSTED'` alone
-- excluded the original and left the reversal's opposite lines uncancelled,
-- producing phantom balances in the statements and this view.
--
-- Recreate `accounting.account_balance` to include `REVERSED` originals, which
-- is the correct "GL is the source of truth" behaviour: the audit trail keeps
-- both journals and they cancel exactly.
CREATE OR REPLACE VIEW accounting.account_balance AS
SELECT
    je.company_id,
    jl.account_id,
    date_trunc('month', je.posting_date)::date AS period_month,
    SUM(jl.debit_minor)  AS debit_minor,
    SUM(jl.credit_minor) AS credit_minor,
    SUM(jl.debit_minor - jl.credit_minor) AS net_debit_minor
FROM accounting.journal_line jl
JOIN accounting.journal_entry je ON je.id = jl.journal_id
WHERE je.status IN ('POSTED','REVERSED')
GROUP BY 1, 2, 3;
