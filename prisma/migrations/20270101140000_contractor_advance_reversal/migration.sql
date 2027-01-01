-- Preserve source history while allowing only fully unrecovered contractor advances to be reversed.
ALTER TYPE "AdvanceStatus" ADD VALUE 'REVERSED';
ALTER TYPE "ContractorLedgerEntryType" ADD VALUE 'ADVANCE_REVERSAL';
ALTER TABLE "ContractorAdvance" ADD COLUMN "reversedAt" TIMESTAMP(3);
