-- Preserve source history while allowing only fully unrecovered contractor advances to be reversed.
ALTER TYPE "AdvanceStatus" ADD VALUE IF NOT EXISTS 'REVERSED';
ALTER TYPE "ContractorLedgerEntryType" ADD VALUE IF NOT EXISTS 'ADVANCE_REVERSAL';
ALTER TABLE "ContractorAdvance" ADD COLUMN IF NOT EXISTS "reversedAt" TIMESTAMP(3);
