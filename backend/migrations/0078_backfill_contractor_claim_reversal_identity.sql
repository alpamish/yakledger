-- Recover reversal links for contractor claims and retention releases
-- reversed before the source documents began persisting their own links.
UPDATE contractors.claim d
SET reversal_journal_id = r.id,
    reversed_at = COALESCE(d.reversed_at, r.posted_at, now()),
    reversal_reason = COALESCE(d.reversal_reason, r.description)
FROM accounting.journal_entry o
JOIN accounting.journal_entry r ON r.reversal_of_id = o.id
WHERE d.status = 'REVERSED'
  AND d.reversal_journal_id IS NULL
  AND d.journal_id = o.id
  AND o.company_id = d.company_id
  AND o.source_type = 'CLAIM'
  AND o.source_id = d.id;

UPDATE contractors.retention_release d
SET reversal_journal_id = r.id,
    reversal_reason = COALESCE(d.reversal_reason, r.description)
FROM accounting.journal_entry o
JOIN accounting.journal_entry r ON r.reversal_of_id = o.id
WHERE d.reversed_at IS NOT NULL
  AND d.reversal_journal_id IS NULL
  AND d.journal_id = o.id
  AND o.company_id = d.company_id
  AND o.source_type = 'RETENTION_RELEASE'
  AND o.source_id = d.id;
