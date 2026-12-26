-- Older contractor advance posting generated a journal source UUID that was
-- not persisted on the advance row. The journal_id relationship is the
-- authoritative link, so repair source identity from that source document.
-- This enables safe reversal of historical advances without weakening the
-- runtime source-identity check.
UPDATE accounting.journal_entry AS journal
SET source_id = advance.id
FROM contractors.contractor_advance AS advance
WHERE journal.id = advance.journal_id
  AND journal.company_id = advance.company_id
  AND journal.source_type = 'CONTRACTOR_ADVANCE'
  AND journal.source_id IS DISTINCT FROM advance.id;
