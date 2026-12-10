-- Employee loans advanced by the company are receivables (assets), not liabilities.
-- Keep the old 2030 account intact for historical compatibility and move the
-- employee-loan role to a dedicated 1150 asset account for every company.
INSERT INTO accounting.account
    (company_id, parent_id, code, name, root_type, account_type, is_group, normal_balance)
SELECT company.id, assets.id, '1150', 'Employee loans receivable',
       'ASSET', 'RECEIVABLE', FALSE, 'DEBIT'
FROM core.company company
JOIN accounting.account assets
  ON assets.company_id = company.id AND assets.code = '1000'
ON CONFLICT (company_id, code) DO UPDATE
SET name = EXCLUDED.name,
    root_type = 'ASSET',
    account_type = 'RECEIVABLE',
    is_group = FALSE,
    normal_balance = 'DEBIT',
    parent_id = EXCLUDED.parent_id;

UPDATE accounting.company_account_default defaults
SET employee_loan_account_id = loan_account.id
FROM accounting.account loan_account
WHERE loan_account.company_id = defaults.company_id
  AND loan_account.code = '1150';

-- Keep wallet audit types explicit for employee-loan funding and repayments.
ALTER TABLE wallets.wallet_transaction
    DROP CONSTRAINT IF EXISTS wallet_transaction_transaction_type_check;
ALTER TABLE wallets.wallet_transaction
    ADD CONSTRAINT wallet_transaction_transaction_type_check
    CHECK (transaction_type IN (
        'FUNDING','PAYMENT','ADVANCE','PAYROLL_PAYMENT',
        'REIMBURSEMENT','REVERSAL','ADJUSTMENT',
        'EMPLOYEE_LOAN','EMPLOYEE_LOAN_REPAYMENT'
    ));
