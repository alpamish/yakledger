// Single source of truth for the contract-type taxonomy: canonical values,
// display labels, UI grouping, and per-type capabilities.
//
// Every contract type declares:
//   billing            — how the contract is billed
//                        TIMESHEET: hours × snapshotted rate (machinery, transport, labor)
//                        MANUAL:    lump-sum manual claim lines (building, land, services)
//                        UNIT:      unit-based manual lines (concrete m³, rebar tons, materials)
//                        BOTH:      timesheets and manual lines both allowed (vehicle hire, mixed)
//   usesHours          — workHoursPerDay / contractDaysPerMonth / overtimeRatePercent apply
//   usesResponsibility — fuel / operator / maintenance / downtime matrix applies
//   usesPaymentCycle   — recurring MONTHLY/ANNUAL payment schedule applies
//
// Canonical values mirror the PG `ContractType` enum; SQLite stores the same
// values as plain strings. Edit both schemas when adding a type here.

export const CONTRACT_TYPE_VALUES = [
  // Construction & works
  "BUILDING",
  "ROAD_CONSTRUCTION",
  "CIVIL_ENGINEERING",
  "GROUND",
  "CONCRETE_WORKS",
  "STEEL_FIXING",
  "SPECIALIZED_WORKS",
  // Leasing (property/asset rent — recurring monthly/annual schedules)
  "OFFICE_LEASE",
  "HOUSE_LEASE",
  "LAND_LEASE",
  "CAR_LEASE",
  "VEHICLE_LEASE",
  // Equipment
  "MACHINERY_HIRE",
  "VEHICLE_HIRE",
  // Services
  "TRANSPORTATION",
  "LABOR",
  "MATERIAL_SUPPLY",
  "SERVICES",
  // General
  "MIXED",
] as const;
export type ContractTypeValue = (typeof CONTRACT_TYPE_VALUES)[number];

export const CONTRACT_TYPE_LABELS: Record<ContractTypeValue, string> = {
  BUILDING: "Building Construction",
  ROAD_CONSTRUCTION: "Road Construction",
  CIVIL_ENGINEERING: "Civil Engineering",
  GROUND: "Groundworks (Earthworks)",
  CONCRETE_WORKS: "Concrete Works (Mixing & Pouring)",
  STEEL_FIXING: "Steel Fixing / Rebar Works",
  SPECIALIZED_WORKS: "Specialized Construction Works",
  OFFICE_LEASE: "Office Lease",
  HOUSE_LEASE: "House Lease",
  LAND_LEASE: "Land Lease",
  CAR_LEASE: "Car Lease",
  VEHICLE_LEASE: "Vehicle Lease",
  MACHINERY_HIRE: "Machinery & Equipment Services",
  VEHICLE_HIRE: "Vehicle Hire (Cars & Trucks)",
  TRANSPORTATION: "Transportation",
  LABOR: "Labor",
  MATERIAL_SUPPLY: "Material Supply",
  SERVICES: "General Services",
  MIXED: "Mixed",
};

export const CONTRACT_TYPE_GROUPS = [
  "CONSTRUCTION",
  "LEASING",
  "EQUIPMENT",
  "SERVICES",
  "GENERAL",
] as const;
export type ContractTypeGroup = (typeof CONTRACT_TYPE_GROUPS)[number];

export const CONTRACT_TYPE_GROUP_LABELS: Record<ContractTypeGroup, string> = {
  CONSTRUCTION: "Construction & Works",
  LEASING: "Leasing (Rent)",
  EQUIPMENT: "Equipment Hire",
  SERVICES: "Services",
  GENERAL: "General",
};

export type ContractBillingMode = "TIMESHEET" | "MANUAL" | "UNIT" | "BOTH";

export const PAYMENT_CYCLES = ["ONE_TIME", "MONTHLY", "ANNUAL"] as const;
export type PaymentCycleValue = (typeof PAYMENT_CYCLES)[number];

export const PAYMENT_CYCLE_LABELS: Record<PaymentCycleValue, string> = {
  ONE_TIME: "One-time (per claim)",
  MONTHLY: "Monthly",
  ANNUAL: "Annually",
};

export interface ContractTypeMeta {
  group: ContractTypeGroup;
  billing: ContractBillingMode;
  usesHours: boolean;
  usesResponsibility: boolean;
  usesPaymentCycle: boolean;
}

export const CONTRACT_TYPE_META: Record<ContractTypeValue, ContractTypeMeta> = {
  BUILDING: {
    group: "CONSTRUCTION",
    billing: "MANUAL",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: true,
  },
  ROAD_CONSTRUCTION: {
    group: "CONSTRUCTION",
    billing: "MANUAL",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: false,
  },
  CIVIL_ENGINEERING: {
    group: "CONSTRUCTION",
    billing: "MANUAL",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: false,
  },
  GROUND: {
    group: "CONSTRUCTION",
    billing: "MANUAL",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: false,
  },
  CONCRETE_WORKS: {
    group: "CONSTRUCTION",
    billing: "UNIT",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: false,
  },
  STEEL_FIXING: {
    group: "CONSTRUCTION",
    billing: "UNIT",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: false,
  },
  SPECIALIZED_WORKS: {
    group: "CONSTRUCTION",
    billing: "UNIT",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: false,
  },
  // Leasing: property/asset rent billed on a recurring monthly/annual
  // schedule generated from startDate/endDate/cycleAmount.
  OFFICE_LEASE: {
    group: "LEASING",
    billing: "MANUAL",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: true,
  },
  HOUSE_LEASE: {
    group: "LEASING",
    billing: "MANUAL",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: true,
  },
  LAND_LEASE: {
    group: "LEASING",
    billing: "MANUAL",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: true,
  },
  CAR_LEASE: {
    group: "LEASING",
    billing: "MANUAL",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: true,
  },
  VEHICLE_LEASE: {
    group: "LEASING",
    billing: "MANUAL",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: true,
  },
  MACHINERY_HIRE: {
    group: "EQUIPMENT",
    billing: "TIMESHEET",
    usesHours: true,
    usesResponsibility: true,
    usesPaymentCycle: false,
  },
  VEHICLE_HIRE: {
    group: "EQUIPMENT",
    billing: "BOTH",
    usesHours: true,
    usesResponsibility: true,
    usesPaymentCycle: true,
  },
  TRANSPORTATION: {
    group: "SERVICES",
    billing: "TIMESHEET",
    usesHours: true,
    usesResponsibility: true,
    usesPaymentCycle: false,
  },
  LABOR: {
    group: "SERVICES",
    billing: "TIMESHEET",
    usesHours: true,
    usesResponsibility: false,
    usesPaymentCycle: false,
  },
  MATERIAL_SUPPLY: {
    group: "SERVICES",
    billing: "UNIT",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: false,
  },
  SERVICES: {
    group: "SERVICES",
    billing: "MANUAL",
    usesHours: false,
    usesResponsibility: false,
    usesPaymentCycle: true,
  },
  MIXED: {
    group: "GENERAL",
    billing: "BOTH",
    usesHours: true,
    usesResponsibility: true,
    usesPaymentCycle: true,
  },
};

export function getContractTypeMeta(type: string): ContractTypeMeta {
  return CONTRACT_TYPE_META[type as ContractTypeValue] ?? CONTRACT_TYPE_META.MIXED;
}

/** Manual/unit claim lines are allowed for every type except pure timesheet billing. */
export function allowsManualClaimLines(type: string): boolean {
  return getContractTypeMeta(type).billing !== "TIMESHEET";
}

export function contractTypesInGroup(group: ContractTypeGroup): ContractTypeValue[] {
  return CONTRACT_TYPE_VALUES.filter((t) => CONTRACT_TYPE_META[t].group === group);
}
