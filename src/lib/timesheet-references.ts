import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { buildAccessScope, withScope } from "@/lib/access-control";
import type { AuthUser } from "@/lib/permissions";

type DbClient = typeof db | Prisma.TransactionClient;

export class TimesheetReferenceError extends Error {
  status: number;

  constructor(message: string, status = 404) {
    super(message);
    this.name = "TimesheetReferenceError";
    this.status = status;
  }
}

export interface TimesheetReferenceScopes {
  contractor: Record<string, unknown>;
  machinery: Record<string, unknown>;
  machineryRate: Record<string, unknown>;
  contract: Record<string, unknown>;
}

export async function buildTimesheetReferenceScopes(
  user: AuthUser
): Promise<TimesheetReferenceScopes> {
  const [contractor, machinery, machineryRate, contract] = await Promise.all([
    buildAccessScope(user, "contractor"),
    buildAccessScope(user, "machinery"),
    buildAccessScope(user, "machineryRate"),
    buildAccessScope(user, "contract"),
  ]);
  return { contractor, machinery, machineryRate, contract };
}

const MACHINERY_SELECT = {
  id: true,
  assignedContractorId: true,
  hourlyRate: true,
  dailyRate: true,
  monthlyRate: true,
  workHoursPerDay: true,
  contractDaysPerMonth: true,
} as const;

const CONTRACT_SELECT = {
  id: true,
  contractorId: true,
  status: true,
  startDate: true,
  endDate: true,
} as const;

type MachineryReference = Prisma.MachineryGetPayload<{ select: typeof MACHINERY_SELECT }>;
type ContractReference = Prisma.ContractorContractGetPayload<{ select: typeof CONTRACT_SELECT }>;

export interface ValidatedTimesheetReferences {
  contractor: { id: string };
  machinery: MachineryReference | null;
  machineryRate: { id: string; machineryId: string } | null;
  contract: ContractReference | null;
}

export interface TimesheetReferenceInput {
  contractorId: string;
  machineryId?: string | null;
  contractId?: string | null;
  machineryRateId?: string | null;
}

/**
 * Request-scoped resolver for timesheet parent/child references. Every lookup
 * applies the caller's record access scope, and all relationships must agree
 * with the selected contractor. Reuse one resolver inside a transaction so a
 * bulk request validates every row before any write.
 */
export function createTimesheetReferenceResolver(
  client: DbClient,
  scopes: TimesheetReferenceScopes
) {
  const contractors = new Map<string, Promise<{ id: string } | null>>();
  const machinery = new Map<string, Promise<MachineryReference | null>>();
  const machineryRates = new Map<string, Promise<{ id: string; machineryId: string } | null>>();
  const contracts = new Map<string, Promise<ContractReference | null>>();
  const activeContracts = new Map<string, Promise<ContractReference[]>>();

  function getContractor(id: string) {
    let query = contractors.get(id);
    if (!query) {
      query = client.contractor.findFirst({
        where: withScope({ id }, scopes.contractor),
        select: { id: true },
      });
      contractors.set(id, query);
    }
    return query;
  }

  function getMachinery(id: string) {
    let query = machinery.get(id);
    if (!query) {
      query = client.machinery.findFirst({
        where: withScope({ id }, scopes.machinery),
        select: MACHINERY_SELECT,
      });
      machinery.set(id, query);
    }
    return query;
  }

  function getMachineryRate(id: string) {
    let query = machineryRates.get(id);
    if (!query) {
      query = client.machineryRate.findFirst({
        where: withScope({ id }, scopes.machineryRate),
        select: { id: true, machineryId: true },
      });
      machineryRates.set(id, query);
    }
    return query;
  }

  function getContract(id: string) {
    let query = contracts.get(id);
    if (!query) {
      query = client.contractorContract.findFirst({
        where: withScope({ id }, scopes.contract),
        select: CONTRACT_SELECT,
      });
      contracts.set(id, query);
    }
    return query;
  }

  function getActiveContracts(contractorId: string) {
    let query = activeContracts.get(contractorId);
    if (!query) {
      query = client.contractorContract.findMany({
        where: withScope({ contractorId, status: "ACTIVE" as const }, scopes.contract),
        select: CONTRACT_SELECT,
        orderBy: { startDate: "desc" },
      });
      activeContracts.set(contractorId, query);
    }
    return query;
  }

  async function validate(input: TimesheetReferenceInput): Promise<ValidatedTimesheetReferences> {
    const contractor = await getContractor(input.contractorId);
    if (!contractor) {
      throw new TimesheetReferenceError("Contractor not found", 404);
    }

    let machineryRow: MachineryReference | null = null;
    if (input.machineryId) {
      machineryRow = await getMachinery(input.machineryId);
      if (!machineryRow) {
        throw new TimesheetReferenceError("Machinery not found", 404);
      }
      if (machineryRow.assignedContractorId !== input.contractorId) {
        throw new TimesheetReferenceError("Machinery is not assigned to this contractor", 400);
      }
    }

    let machineryRate: { id: string; machineryId: string } | null = null;
    if (input.machineryRateId) {
      machineryRate = await getMachineryRate(input.machineryRateId);
      if (!machineryRate) {
        throw new TimesheetReferenceError("Machinery rate not found", 404);
      }
      if (!input.machineryId || machineryRate.machineryId !== input.machineryId) {
        throw new TimesheetReferenceError("Machinery rate does not belong to this machinery", 400);
      }
    }

    let contract: ContractReference | null = null;
    if (input.contractId) {
      contract = await getContract(input.contractId);
      if (!contract) {
        throw new TimesheetReferenceError("Contract not found", 404);
      }
      if (contract.contractorId !== input.contractorId) {
        throw new TimesheetReferenceError("Contract does not belong to this contractor", 400);
      }
    }

    return { contractor, machinery: machineryRow, machineryRate, contract };
  }

  async function findActiveContract(
    contractorId: string,
    at: Date
  ): Promise<{ id: string } | null> {
    const contractsForContractor = await getActiveContracts(contractorId);
    const match = contractsForContractor
      .filter(
        (contract) =>
          contract.startDate <= at && (!contract.endDate || contract.endDate >= at)
      )
      .sort((a, b) => b.startDate.getTime() - a.startDate.getTime())[0];
    return match ? { id: match.id } : null;
  }

  async function findValidExistingContract(
    contractId: string | null,
    contractorId: string,
    at: Date
  ): Promise<{ id: string } | null> {
    if (!contractId) return null;
    const contract = await getContract(contractId);
    if (
      !contract ||
      contract.contractorId !== contractorId ||
      contract.status !== "ACTIVE" ||
      contract.startDate > at ||
      (contract.endDate !== null && contract.endDate < at)
    ) {
      return null;
    }
    return { id: contract.id };
  }

  return { validate, findActiveContract, findValidExistingContract };
}
