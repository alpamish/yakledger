-- Persist reversal provenance for remaining posted source documents.
ALTER TABLE expenses.expense
    ADD COLUMN reversal_journal_id UUID REFERENCES accounting.journal_entry(id),
    ADD COLUMN reversed_at TIMESTAMPTZ,
    ADD COLUMN reversal_reason TEXT;

ALTER TABLE assets.depreciation_run
    ADD COLUMN reversal_journal_id UUID REFERENCES accounting.journal_entry(id),
    ADD COLUMN reversed_at TIMESTAMPTZ,
    ADD COLUMN reversal_reason TEXT;

ALTER TABLE payments.payment
    ADD COLUMN reversal_journal_id UUID REFERENCES accounting.journal_entry(id),
    ADD COLUMN reversed_at TIMESTAMPTZ,
    ADD COLUMN reversal_reason TEXT;

ALTER TABLE procurement.goods_receipt
    ADD COLUMN reversal_journal_id UUID REFERENCES accounting.journal_entry(id),
    ADD COLUMN reversed_at TIMESTAMPTZ,
    ADD COLUMN reversal_reason TEXT;

ALTER TABLE procurement.supplier_invoice
    ADD COLUMN reversal_journal_id UUID REFERENCES accounting.journal_entry(id),
    ADD COLUMN reversed_at TIMESTAMPTZ,
    ADD COLUMN reversal_reason TEXT;

CREATE UNIQUE INDEX uq_expense_reversal_journal
    ON expenses.expense(reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;
CREATE UNIQUE INDEX uq_depreciation_run_reversal_journal
    ON assets.depreciation_run(reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;
CREATE UNIQUE INDEX uq_payment_reversal_journal
    ON payments.payment(reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;
CREATE UNIQUE INDEX uq_goods_receipt_reversal_journal
    ON procurement.goods_receipt(reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;
CREATE UNIQUE INDEX uq_supplier_invoice_reversal_journal
    ON procurement.supplier_invoice(reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;

UPDATE expenses.expense d
SET reversal_journal_id = r.id,
    reversed_at = COALESCE(d.reversed_at, r.posted_at, now()),
    reversal_reason = COALESCE(d.reversal_reason, r.description)
FROM accounting.journal_entry o
JOIN accounting.journal_entry r ON r.reversal_of_id = o.id
WHERE d.status = 'REVERSED'
  AND d.reversal_journal_id IS NULL
  AND d.journal_id = o.id
  AND o.company_id = d.company_id
  AND o.source_type = 'EXPENSE'
  AND o.source_id = d.id;

UPDATE assets.depreciation_run d
SET reversal_journal_id = r.id,
    reversed_at = COALESCE(d.reversed_at, r.posted_at, now()),
    reversal_reason = COALESCE(d.reversal_reason, r.description)
FROM accounting.journal_entry o
JOIN accounting.journal_entry r ON r.reversal_of_id = o.id
WHERE d.status = 'REVERSED'
  AND d.reversal_journal_id IS NULL
  AND d.journal_id = o.id
  AND o.company_id = d.company_id
  AND o.source_type = 'DEPRECIATION_RUN'
  AND o.source_id = d.id;

UPDATE payments.payment d
SET reversal_journal_id = r.id,
    reversed_at = COALESCE(d.reversed_at, r.posted_at, now()),
    reversal_reason = COALESCE(d.reversal_reason, r.description)
FROM accounting.journal_entry o
JOIN accounting.journal_entry r ON r.reversal_of_id = o.id
WHERE d.status = 'REVERSED'
  AND d.reversal_journal_id IS NULL
  AND d.journal_id = o.id
  AND o.company_id = d.company_id
  AND o.source_type = 'PAYMENT'
  AND o.source_id = d.id;

UPDATE procurement.goods_receipt d
SET reversal_journal_id = r.id,
    reversed_at = COALESCE(d.reversed_at, r.posted_at, now()),
    reversal_reason = COALESCE(d.reversal_reason, r.description)
FROM accounting.journal_entry o
JOIN accounting.journal_entry r ON r.reversal_of_id = o.id
WHERE d.status = 'REVERSED'
  AND d.reversal_journal_id IS NULL
  AND d.journal_id = o.id
  AND o.company_id = d.company_id
  AND o.source_type = 'GOODS_RECEIPT'
  AND o.source_id = d.id;

UPDATE procurement.supplier_invoice d
SET reversal_journal_id = r.id,
    reversed_at = COALESCE(d.reversed_at, r.posted_at, now()),
    reversal_reason = COALESCE(d.reversal_reason, r.description)
FROM accounting.journal_entry o
JOIN accounting.journal_entry r ON r.reversal_of_id = o.id
WHERE d.status = 'REVERSED'
  AND d.reversal_journal_id IS NULL
  AND d.journal_id = o.id
  AND o.company_id = d.company_id
  AND o.source_type = 'SUPPLIER_INVOICE'
  AND o.source_id = d.id;
