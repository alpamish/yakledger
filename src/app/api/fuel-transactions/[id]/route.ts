import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope, withScope, APPROVED } from "@/lib/access-control";
import { ensureSufficientStock, InsufficientStockError, lockFuelContainers } from "@/lib/fuel-stock";
import { computeFuelCharge, voidFuelSettlement, syncFuelSettlement, InventoryError } from "@/services/machinery-charge.service";
import { fromMinor, round2 } from "@/lib/money";
import { companyWalletService } from "@/services/company-wallet.service";

async function lockLinkedExpenses(tx: Prisma.TransactionClient, fuelTransactionId: string) {
  const refs = await tx.expense.findMany({
    where: { fuelTransactionId },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  for (const ref of refs) {
    await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Expense" WHERE "id" = ${ref.id} FOR UPDATE
    `;
  }
  return tx.expense.findMany({
    where: { fuelTransactionId },
    orderBy: { id: "asc" },
  });
}

const updateFuelTransactionSchema = z.object({
  type: z.enum(["PURCHASE", "TRANSFER", "ISSUE"]).optional(),
  fuelType: z.string().optional(),
  quantity: z.coerce.number().positive().optional(),
  unitPrice: z.coerce.number().min(0).optional().nullable(),
  totalCost: z.coerce.number().min(0).optional().nullable(),
  supplier: z.string().optional().nullable(),
  assetId: z.string().optional().nullable(),
  containerId: z.string().optional().nullable(),
  destinationContainerId: z.string().optional().nullable(),
  contractorId: z.string().optional().nullable(),
  machineryId: z.string().optional().nullable(),
  issuedToName: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  date: z.string().optional(),
  // Billing override for deductible issues (defaults to issue cost).
  billingUnitPrice: z.coerce.number().min(0).optional().nullable(),
});

const transactionIncludes = {
  asset: { select: { id: true, name: true, category: true } },
  container: { select: { id: true, name: true, fuelLocation: true, isMainContainer: true } },
  destinationContainer: { select: { id: true, name: true, fuelLocation: true } },
  contractor: { select: { id: true, contractorName: true } },
  machinery: { select: { id: true, machineryName: true, plateNumber: true } },
};

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const result = await requirePermission(request, "fuelUsage:view");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const transaction = await db.fuelTransaction.findFirst({
      where: withScope({ id }, await buildAccessScope(user, "fuelTransaction")),
      include: transactionIncludes,
    });
    if (!transaction) return NextResponse.json({ success: false, error: "Fuel transaction not found" }, { status: 404 });
    return NextResponse.json({ success: true, data: transaction });
  } catch (error) {
    console.error("Get fuel transaction error:", error);
    return NextResponse.json({ success: false, error: "Failed to fetch fuel transaction" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const result = await requirePermission(request, "fuelUsage:edit");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const existing = await db.fuelTransaction.findFirst({
      where: withScope({ id }, await buildAccessScope(user, "fuelTransaction")),
      select: {
        id: true,
        type: true,
        fuelType: true,
        quantity: true,
        unitPrice: true,
        totalCost: true,
        assetId: true,
        containerId: true,
        destinationContainerId: true,
        contractorId: true,
        machineryId: true,
        billingUnitPrice: true,
        date: true,
        supplier: true,
        notes: true,
      },
    });
    if (!existing) return NextResponse.json({ success: false, error: "Fuel transaction not found" }, { status: 404 });

    const body = await request.json();
    const parsed = updateFuelTransactionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: parsed.error.issues.map((i) => i.message).join(", ") }, { status: 400 });
    }

    const data = parsed.data;
    const updateData: Record<string, unknown> = {};
    if (data.type !== undefined) updateData.type = data.type;
    if (data.fuelType !== undefined) updateData.fuelType = data.fuelType;
    if (data.quantity !== undefined) updateData.quantity = data.quantity;
    if (data.unitPrice !== undefined) updateData.unitPrice = data.unitPrice ?? null;
    if (data.totalCost !== undefined) updateData.totalCost = data.totalCost ?? null;
    if (data.supplier !== undefined) updateData.supplier = data.supplier ?? null;
    if (data.assetId !== undefined) updateData.assetId = data.assetId ?? null;
    if (data.containerId !== undefined) updateData.containerId = data.containerId ?? null;
    if (data.destinationContainerId !== undefined) updateData.destinationContainerId = data.destinationContainerId ?? null;
    if (data.contractorId !== undefined) updateData.contractorId = data.contractorId ?? null;
    if (data.machineryId !== undefined) updateData.machineryId = data.machineryId ?? null;
    if (data.issuedToName !== undefined) updateData.issuedToName = data.issuedToName ?? null;
    if (data.notes !== undefined) updateData.notes = data.notes ?? null;
    if (data.date !== undefined) updateData.date = new Date(data.date);

    // Recompute totalCost when quantity/unitPrice change and totalCost wasn't explicit.
    if (data.totalCost === undefined && (data.quantity !== undefined || data.unitPrice !== undefined)) {
      const newQuantity = data.quantity ?? existing.quantity;
      const newUnitPrice = data.unitPrice !== undefined ? data.unitPrice : existing.unitPrice;
      if (newUnitPrice != null) updateData.totalCost = newQuantity * newUnitPrice;
    }

    if (data.type === "TRANSFER" || (data.type === undefined && existing.type === "TRANSFER")) {
      const sourceId = data.containerId !== undefined ? data.containerId : existing.containerId;
      const destId = data.destinationContainerId !== undefined ? data.destinationContainerId : existing.destinationContainerId;
      if (!sourceId || !destId) {
        return NextResponse.json({ success: false, error: "Both source and destination containers are required for a transfer" }, { status: 400 });
      }
      if (sourceId === destId) {
        return NextResponse.json({ success: false, error: "Source and destination containers must be different" }, { status: 400 });
      }
    }

    // A settlement may exist for this issue (billable contractor fuel). Editing
    // the billed amount is refused when the settlement is already on a claim.
    const linkedSettlement = await db.supplySettlement.findUnique({
      where: { fuelTransactionId: id },
      select: { id: true, status: true },
    });
    const isBillableIssue = existing.type === "ISSUE" && !!existing.contractorId && !!existing.machineryId;

    // Effective values (an edit only sends a subset).
    const effQuantity = data.quantity ?? existing.quantity;
    const effUnitPrice = data.unitPrice !== undefined ? data.unitPrice ?? 0 : existing.unitPrice ?? 0;
    const effTotalCost =
      updateData.totalCost !== undefined
        ? (updateData.totalCost as number | null) ?? 0
        : existing.totalCost ?? 0;
    // An edit that does not mention the override keeps the stored one.
    const effectiveBillingUnitPrice =
      data.billingUnitPrice !== undefined
        ? data.billingUnitPrice
        : existing.billingUnitPrice ?? null;
    const charge = isBillableIssue
      ? computeFuelCharge(effectiveBillingUnitPrice, null, effUnitPrice, effQuantity, effTotalCost)
      : null;

    const transaction = await db.$transaction(async (tx) => {
      // Validate the post-update balance: the edited row's own previous draw is
      // excluded so we only check against other transactions.
      const effectiveType = data.type ?? existing.type;
      const effectiveFuelType = data.fuelType ?? existing.fuelType;
      const effectiveSourceId = data.containerId !== undefined ? data.containerId : existing.containerId;
      const effectiveQuantity = data.quantity ?? existing.quantity;
      const effectiveAssetId = data.assetId !== undefined ? data.assetId : existing.assetId;
      const effectiveDestinationId = data.destinationContainerId !== undefined ? data.destinationContainerId : existing.destinationContainerId;
      const effectiveContractorId = data.contractorId !== undefined ? data.contractorId : existing.contractorId;
      const effectiveMachineryId = data.machineryId !== undefined ? data.machineryId : existing.machineryId;

      // Serialize all stock-affecting edits with issues, purchases, transfers,
      // and deletes. Lock old and new containers in a deterministic order.
      await lockFuelContainers(tx, [
        existing.containerId, existing.destinationContainerId,
        effectiveSourceId, effectiveDestinationId,
      ]);
      const fresh = await tx.fuelTransaction.findUnique({
        where: { id },
        select: { containerId: true, destinationContainerId: true, type: true, fuelType: true, quantity: true, unitPrice: true, totalCost: true, billingUnitPrice: true, contractorId: true, machineryId: true },
      });
      if (!fresh) throw new InventoryError("Fuel transaction not found", 404);
      if (
        fresh.containerId !== existing.containerId ||
        fresh.destinationContainerId !== existing.destinationContainerId ||
        fresh.type !== existing.type ||
        fresh.fuelType !== existing.fuelType ||
        fresh.quantity !== existing.quantity ||
        fresh.unitPrice !== existing.unitPrice ||
        fresh.totalCost !== existing.totalCost ||
        fresh.billingUnitPrice !== existing.billingUnitPrice ||
        fresh.contractorId !== existing.contractorId ||
        fresh.machineryId !== existing.machineryId
      ) {
        throw new InventoryError("Fuel transaction changed concurrently; reload and retry", 409);
      }

      // Lock the linked expense rows before deciding whether wallet effects
      // apply. A concurrent approval (or edit/delete) must finish first, so
      // the status/amount read here stays valid through the wallet delta.
      const linkedExpenses = await lockLinkedExpenses(tx, id);
      if (linkedExpenses.length > 0) {
        const accountingEntryCount = await tx.accountingEntry.count({
          where: { expenseId: { in: linkedExpenses.map((expense) => expense.id) } },
        });
        if (accountingEntryCount > 0) {
          throw new InventoryError(
            "A fuel purchase with accounting entries cannot be edited; preserve its posted accounting history.",
            409
          );
        }
        if (effectiveType !== "PURCHASE") {
          throw new InventoryError(
            "A fuel purchase with a linked expense cannot change transaction type",
            400
          );
        }
        if (effTotalCost <= 0) {
          throw new InventoryError(
            "Total cost must be positive for a purchase with a linked expense",
            400
          );
        }
      }

      const assetScope = await buildAccessScope(user, "asset");
      for (const resourceId of [effectiveAssetId, effectiveSourceId, effectiveDestinationId]) {
        if (!resourceId) continue;
        const resource = await tx.asset.findFirst({
          where: withScope({ id: resourceId }, assetScope),
          select: { id: true },
        });
        if (!resource) throw new InventoryError("Fuel asset or container not found", 404);
      }

      if (effectiveContractorId) {
        const contractorScope = await buildAccessScope(user, "contractor");
        const contractor = await tx.contractor.findFirst({
          where: withScope({ id: effectiveContractorId }, contractorScope),
          select: { id: true },
        });
        if (!contractor) throw new InventoryError("Contractor not found", 404);
      }

      if (effectiveMachineryId) {
        const machineryScope = await buildAccessScope(user, "machinery");
        const machinery = await tx.machinery.findFirst({
          where: withScope({ id: effectiveMachineryId }, machineryScope),
          select: { id: true, assignedContractorId: true },
        });
        if (!machinery) throw new InventoryError("Machinery not found", 404);
        if (effectiveContractorId && machinery.assignedContractorId !== effectiveContractorId) {
          throw new InventoryError("Machinery does not belong to the selected contractor", 400);
        }
      }

      if ((effectiveType === "ISSUE" || effectiveType === "TRANSFER") && effectiveSourceId) {
        await ensureSufficientStock(tx, effectiveSourceId, effectiveQuantity, effectiveFuelType, id);
      }

      const updated = await tx.fuelTransaction.update({
        where: { id },
        data: updateData,
        include: transactionIncludes,
      });

      // Keep the derived purchase expense(s) and wallet deduction atomically in
      // sync with the edited fuel transaction.
      if (linkedExpenses.length > 0) {
        const effectiveSupplier =
          data.supplier !== undefined ? data.supplier : existing.supplier;
        const effectiveNotes = data.notes !== undefined ? data.notes : existing.notes;
        const effectiveDate =
          data.date !== undefined ? new Date(data.date) : existing.date;
        const newAmount = round2(effTotalCost);
        for (const expense of linkedExpenses) {
          const oldAmount = expense.amount;
          await tx.expense.update({
            where: { id: expense.id },
            data: {
              amount: newAmount,
              paidTo: effectiveSupplier || "Fuel supplier",
              expenseDate: effectiveDate,
              notes: effectiveNotes ?? null,
            },
          });
          if (expense.approvalStatus === APPROVED && expense.walletId) {
            const diff = round2(newAmount - oldAmount);
            try {
              if (diff > 0) {
                await companyWalletService.deductForExpense(
                  tx,
                  expense.walletId,
                  diff,
                  user.id,
                  expense.id,
                  "Fuel purchase expense updated"
                );
              } else if (diff < 0) {
                await companyWalletService.reverseExpenseDeduction(
                  tx,
                  expense.walletId,
                  Math.abs(diff),
                  user.id,
                  expense.id
                );
              }
            } catch (err) {
              throw new InventoryError(
                err instanceof Error ? err.message : "Failed to adjust wallet for the linked fuel expense",
                400
              );
            }
          }
        }
      }

      // Keep a derived FuelUsage in sync when the underlying ISSUE changes.
      if (updated.type === "ISSUE") {
        const usage = await tx.fuelUsage.findFirst({
          where: { fuelTransactionId: id },
          select: { id: true },
        });
        if (usage) {
          await tx.fuelUsage.update({
            where: { id: usage.id },
            data: {
              fuelType: updated.fuelType,
              quantity: updated.quantity,
              unitPrice: updated.unitPrice ?? 0,
              totalCost: updated.totalCost ?? 0,
              date: updated.date,
              contractorId: updated.contractorId ?? existing.contractorId ?? "",
              machineryId: updated.machineryId ?? existing.machineryId ?? null,
            },
          });
        }
      }

      // Keep the charge snapshot on the row in step with the settlement.
      if (linkedSettlement && charge) {
        await tx.fuelTransaction.update({
          where: { id },
          data: {
            billingUnitPrice:
              data.billingUnitPrice != null && data.billingUnitPrice > 0
                ? data.billingUnitPrice
                : effUnitPrice > 0
                  ? effUnitPrice
                  : null,
            billingTotal: fromMinor(charge.chargeMinor),
          },
        });
      }

      // Keep the settlement and audit atomic with the fuel row and usage.
      if (linkedSettlement && charge) {
        await syncFuelSettlement(existing.id, charge.chargeMinor, user.id, tx);
      }
      await tx.auditLog.create({
        data: { action: "UPDATE", entity: "FuelTransaction", entityId: id, details: "Updated fuel transaction", userId: user.id },
      });
      return updated;
    });

    return NextResponse.json({ success: true, data: transaction, message: "Fuel transaction updated successfully" });
  } catch (error) {
    if (error instanceof InsufficientStockError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Update fuel transaction error:", error);
    return NextResponse.json({ success: false, error: "Failed to update fuel transaction" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const result = await requirePermission(request, "fuelUsage:delete");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const existing = await db.fuelTransaction.findFirst({
      where: withScope({ id }, await buildAccessScope(user, "fuelTransaction")),
      select: { id: true, containerId: true, destinationContainerId: true },
    });
    if (!existing) return NextResponse.json({ success: false, error: "Fuel transaction not found" }, { status: 404 });

    await db.$transaction(async (tx) => {
      await lockFuelContainers(tx, [existing.containerId, existing.destinationContainerId]);
      const fresh = await tx.fuelTransaction.findUnique({
        where: { id },
        select: { containerId: true, destinationContainerId: true },
      });
      if (!fresh) throw new InventoryError("Fuel transaction not found", 404);
      if (
        fresh.containerId !== existing.containerId ||
        fresh.destinationContainerId !== existing.destinationContainerId
      ) {
        throw new InventoryError("Fuel transaction changed concurrently; reload and retry", 409);
      }
      // Void the charge settlement if one exists and it is not yet locked on a claim.
      await voidFuelSettlement(id, user.id, tx);

      // Lock and re-read derived purchase expense(s) before deciding on the
      // wallet refund, so a concurrent approval cannot post a deduction that
      // this delete misses.
      const linkedExpenses = await lockLinkedExpenses(tx, id);
      const accountingEntryCount = linkedExpenses.length > 0
        ? await tx.accountingEntry.count({
            where: { expenseId: { in: linkedExpenses.map((expense) => expense.id) } },
          })
        : 0;
      if (accountingEntryCount > 0) {
        throw new InventoryError(
          "A fuel transaction with accounting-linked purchase expenses cannot be deleted; preserve the accounting audit trail.",
          409
        );
      }
      for (const expense of linkedExpenses) {
        if (expense.approvalStatus === APPROVED && expense.walletId) {
          await companyWalletService.reverseExpenseDeduction(
            tx,
            expense.walletId,
            expense.amount,
            user.id,
            expense.id
          );
        }
        await tx.expense.delete({ where: { id: expense.id } });
        await tx.auditLog.create({
          data: {
            action: "DELETE",
            entity: "Expense",
            entityId: expense.id,
            details: `Deleted fuel purchase expense with fuel transaction: ${expense.title} (AFN ${expense.amount})`,
            userId: user.id,
          },
        });
      }

      await tx.fuelUsage.deleteMany({ where: { fuelTransactionId: id } });
      await tx.fuelTransaction.delete({ where: { id } });

      await tx.auditLog.create({
        data: { action: "DELETE", entity: "FuelTransaction", entityId: id, details: `Deleted fuel transaction`, userId: user.id },
      });
    });

    return NextResponse.json({ success: true, message: "Fuel transaction deleted successfully" });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Delete fuel transaction error:", error);
    return NextResponse.json({ success: false, error: "Failed to delete fuel transaction" }, { status: 500 });
  }
}
