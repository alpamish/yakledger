import { db } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { buildAccessScope, withScope } from "@/lib/access-control";
import type { AuthUser } from "@/lib/permissions";

const recordModels: Record<string, { model: string; ownerField: string }> = {
  expense: { model: "expense", ownerField: "createdBy" },
  employee: { model: "employee", ownerField: "createdBy" },
  contractor: { model: "contractor", ownerField: "createdBy" },
  timesheet: { model: "timesheet", ownerField: "createdBy" },
  fuelUsage: { model: "fuelUsage", ownerField: "createdBy" },
  machinery: { model: "machinery", ownerField: "createdBy" },
  machineryRate: { model: "machineryRate", ownerField: "createdBy" },
  attendance: { model: "attendance", ownerField: "createdBy" },
  cashTransaction: { model: "cashTransaction", ownerField: "createdBy" },
  transfer: { model: "transfer", ownerField: "createdBy" },
  asset: { model: "asset", ownerField: "createdBy" },
  fuelTransaction: { model: "fuelTransaction", ownerField: "createdBy" },
  maintenance: { model: "maintenanceRecord", ownerField: "createdBy" },
  assetLog: { model: "assetLog", ownerField: "createdBy" },
  contract: { model: "contractorContract", ownerField: "createdBy" },
};

export type RecordAccessActor = AuthUser;
type RecordAccessClient = typeof db | Prisma.TransactionClient;

export async function findScopedRecord(
  entity: string,
  entityId: string,
  user: RecordAccessActor,
  client: RecordAccessClient = db
): Promise<{ id: string; createdBy: string } | null> {
  const map = recordModels[entity];
  if (!map) return null;
  const model = (client as typeof db)[map.model as keyof typeof db] as unknown as {
    findFirst: (args: {
      where: Record<string, unknown>;
      select: Record<string, boolean>;
    }) => Promise<Record<string, unknown> | null>;
  };
  const scope = await buildAccessScope(user, entity, client);
  const record = await model.findFirst({
    where: withScope({ id: entityId }, scope),
    select: { id: true, [map.ownerField]: true },
  });
  if (!record) return null;
  return { id: String(record.id), createdBy: String(record[map.ownerField] ?? "") };
}

export function canShareOrRevokeRecord(
  user: RecordAccessActor,
  record: { createdBy: string }
): boolean {
  // Sharing authority is deliberately narrower than edit access: only the
  // owner or an administrator may change who else can access a record.
  return user.role === "ADMIN" || record.createdBy === user.id;
}

export async function canManageAccessForRecord(
  entity: string,
  entityId: string,
  user: RecordAccessActor
): Promise<boolean> {
  const record = await findScopedRecord(entity, entityId, user);
  return Boolean(record && canShareOrRevokeRecord(user, record));
}
