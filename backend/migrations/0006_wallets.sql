-- YakhshiLedger 2.0 — Phase 4: Company wallets owned by partners/employees.
--
-- A wallet has its own GL account so its balance is always derivable from the
-- ledger. CUSTODIAL wallets hold company cash and are assets. PERSONAL wallets
-- record money the company owes a partner/employee after they paid a company
-- obligation (for example a contractor claim); they are liabilities until
-- reimbursed.

CREATE SCHEMA IF NOT EXISTS wallets;

CREATE TABLE wallets.wallet (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    code            TEXT NOT NULL,
    name            TEXT NOT NULL,
    wallet_type     TEXT NOT NULL
                    CHECK (wallet_type IN ('CUSTODIAL','PERSONAL')),
    holder_type     TEXT NOT NULL
                    CHECK (holder_type IN ('PARTNER','EMPLOYEE','OTHER')),
    holder_id       UUID,
    holder_user_id  UUID REFERENCES core.app_user(id),
    holder_name     TEXT NOT NULL,
    account_id      UUID NOT NULL UNIQUE REFERENCES accounting.account(id),
    currency        CHAR(3) NOT NULL DEFAULT 'AFN',
    status          TEXT NOT NULL DEFAULT 'ACTIVE'
                    CHECK (status IN ('ACTIVE','INACTIVE','CLOSED')),
    notes           TEXT,
    created_by      UUID REFERENCES core.app_user(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    version         INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, code)
);
CREATE INDEX idx_wallet_holder ON wallets.wallet (company_id, holder_type, holder_id);
CREATE INDEX idx_wallet_account ON wallets.wallet (company_id, account_id);

CREATE TABLE wallets.wallet_transaction (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id        UUID NOT NULL REFERENCES core.company(id),
    wallet_id         UUID NOT NULL REFERENCES wallets.wallet(id),
    transaction_type  TEXT NOT NULL
                      CHECK (transaction_type IN (
                        'FUNDING','PAYMENT','ADVANCE','PAYROLL_PAYMENT',
                        'REIMBURSEMENT','REVERSAL','ADJUSTMENT'
                      )),
    amount_minor      BIGINT NOT NULL CHECK (amount_minor <> 0),
    journal_id        UUID REFERENCES accounting.journal_entry(id),
    project_id        UUID REFERENCES projects.project(id),
    cost_center_id    UUID REFERENCES projects.cost_center(id),
    description       TEXT NOT NULL,
    source_type       TEXT NOT NULL,
    source_id         UUID NOT NULL,
    idempotency_key   TEXT,
    occurred_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by        UUID REFERENCES core.app_user(id),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (company_id, idempotency_key),
    CHECK (project_id IS NOT NULL OR cost_center_id IS NOT NULL)
);
CREATE INDEX idx_wallet_tx_wallet ON wallets.wallet_transaction (wallet_id, occurred_at, id);
CREATE INDEX idx_wallet_tx_source ON wallets.wallet_transaction (company_id, source_type, source_id);
CREATE INDEX idx_wallet_tx_journal ON wallets.wallet_transaction (journal_id);

-- Payments may be made from a wallet instead of cash/bank. The wallet's GL
-- account is copied into cash_account_id so existing queries keep working.
ALTER TABLE payments.payment
    ADD COLUMN wallet_id UUID REFERENCES wallets.wallet(id);
CREATE INDEX idx_payment_wallet ON payments.payment (company_id, wallet_id);
