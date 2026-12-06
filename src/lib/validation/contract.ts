// Shared Zod schemas + constants for the contract subsystem (Phase 2).
// Used by every /api/contracts route so validation can't drift between them.
// The type taxonomy itself lives in @/lib/contract-types (single source of
// truth shared with the client types) — re-exported here for back-compat.
import { z } from "zod";
import {
  CONTRACT_TYPE_VALUES,
  CONTRACT_TYPE_LABELS,
  PAYMENT_CYCLES,
  PAYMENT_CYCLE_LABELS,
  type ContractTypeValue,
  type PaymentCycleValue,
} from "@/lib/contract-types";

export {
  CONTRACT_TYPE_VALUES,
  CONTRACT_TYPE_LABELS,
  PAYMENT_CYCLES,
  PAYMENT_CYCLE_LABELS,
};
export type { ContractTypeValue, PaymentCycleValue };

export const CONTRACT_STATUSES = [
  "DRAFT",
  "ACTIVE",
  "SUSPENDED",
  "COMPLETED",
  "TERMINATED",
] as const;
export type ContractStatusValue = (typeof CONTRACT_STATUSES)[number];

export const CONTRACT_STATUS_LABELS: Record<ContractStatusValue, string> = {
  DRAFT: "Draft",
  ACTIVE: "Active",
  SUSPENDED: "Suspended",
  COMPLETED: "Completed",
  TERMINATED: "Terminated",
};

/** Statuses a contract may be activated into (DRAFT/SUSPENDED → ACTIVE). */
export const ACTIVATABLE_CONTRACT_STATUSES: ContractStatusValue[] = [
  "DRAFT",
  "SUSPENDED",
];

export const CONTRACT_RATE_TYPES = ["HOURLY", "DAILY", "MONTHLY", "UNIT"] as const;
export type ContractRateTypeValue = (typeof CONTRACT_RATE_TYPES)[number];

export const CONTRACT_RATE_TYPE_LABELS: Record<ContractRateTypeValue, string> = {
  HOURLY: "Hourly",
  DAILY: "Daily",
  MONTHLY: "Monthly",
  UNIT: "Per Unit",
};

export const VARIATION_STATUSES = ["PENDING", "APPROVED", "REJECTED"] as const;

const dateString = z
  .string()
  .min(1, "Date is required")
  .transform((s) => new Date(s))
  .refine((d) => !isNaN(d.getTime()), "Invalid date");

// Field shapes WITHOUT defaults, shared by the create and update schemas.
// Defaults live only on the create schema — a partial update schema that
// carries .default()s would silently rewrite missing fields (e.g. resetting
// value/retention/type to defaults on a notes-only edit).
const contractShape = {
  title: z.string().min(1, "Title is required").max(200),
  projectName: z.string().max(200).nullish(),
  contractType: z.enum(CONTRACT_TYPE_VALUES),
  value: z.number().min(0),
  startDate: dateString,
  endDate: dateString.nullish(),
  paymentTerms: z.string().max(2000).nullish(),
  paymentCycle: z.enum(PAYMENT_CYCLES),
  cycleAmount: z.number().min(0, "Cycle amount must be >= 0").nullable().nullish(),
  retentionPercent: z.number().min(0).max(100),
  advanceAllowed: z.boolean(),
  workHoursPerDay: z.number().int().min(1).max(24),
  contractDaysPerMonth: z.number().int().min(1).max(31),
  overtimeRatePercent: z.number().min(0).nullable().nullish(),
  penaltyTerms: z.string().max(2000).nullish(),
  companyProvidesFuel: z.boolean(),
  contractorProvidesOperator: z.boolean(),
  companyHandlesMaintenance: z.boolean(),
  downtimeChargeable: z.boolean(),
  notes: z.string().max(5000).nullish(),
};

export const createContractSchema = z
  .object({
    contractorId: z.string().min(1, "Contractor is required"),
    ...contractShape,
  })
  .extend({
    contractType: contractShape.contractType.default("MACHINERY_HIRE"),
    value: contractShape.value.default(0),
    paymentCycle: contractShape.paymentCycle.default("ONE_TIME"),
    retentionPercent: contractShape.retentionPercent.default(0),
    advanceAllowed: contractShape.advanceAllowed.default(true),
    workHoursPerDay: contractShape.workHoursPerDay.default(9),
    contractDaysPerMonth: contractShape.contractDaysPerMonth.default(28),
    companyProvidesFuel: contractShape.companyProvidesFuel.default(false),
    contractorProvidesOperator: contractShape.contractorProvidesOperator.default(true),
    companyHandlesMaintenance: contractShape.companyHandlesMaintenance.default(false),
    downtimeChargeable: contractShape.downtimeChargeable.default(true),
  });

export const updateContractSchema = z.object(contractShape).partial().extend({
  status: z.enum(CONTRACT_STATUSES).optional(),
});

export const createContractRateSchema = z.object({
  label: z.string().min(1, "Label is required").max(100),
  rateType: z.enum(CONTRACT_RATE_TYPES),
  unitLabel: z.string().max(50).nullish(),
  amount: z.number().min(0, "Amount must be >= 0"),
  effectiveFrom: dateString,
  effectiveTo: dateString.nullish(),
  isDefault: z.boolean().default(false),
  notes: z.string().max(2000).nullish(),
});

export const updateContractRateSchema = createContractRateSchema.partial();

export const createVariationSchema = z.object({
  description: z.string().min(1, "Description is required").max(2000),
  valueChange: z.number().default(0),
  rateLabel: z.string().max(100).nullish(),
  newAmount: z.number().min(0).nullable().nullish(),
  effectiveFrom: dateString,
});

export type CreateContractInput = z.infer<typeof createContractSchema>;
export type UpdateContractInput = z.infer<typeof updateContractSchema>;
export type CreateContractRateInput = z.infer<typeof createContractRateSchema>;
export type CreateVariationInput = z.infer<typeof createVariationSchema>;
