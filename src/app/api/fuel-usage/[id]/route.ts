import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission, isAdminUser } from "@/lib/permissions";
import { buildAccessScope, buildListScope, withScope, resolveApprovalStatusOnEdit, APPROVED } from "@/lib/access-control";
import { ensureSufficientStock, InsufficientStockError, lockFuelContainers } from "@/lib/fuel-stock";
import { computeFuelCharge, createFuelSettlement, syncFuelSettlement, voidFuelSettlement, InventoryError } from "@/services/machinery-charge.service";
import { fromMinor } from "@/lib/money";

const FUEL_TYPE_VALUES = [
  "DIESEL", "GASOLINE", "LPG", "CNG", "OTHER",
] as const;

const updateFuelUsageSchema = z.object({
  contractorId: z.string().min(1).optional(),
  machineryId: z.string().min(1).optional(),
  fuelType: z.enum(FUEL_TYPE_VALUES).optional(),
  quantity: z.number().positive().optional(),
  unitPrice: z.number().min(0).optional(),
  totalCost: z.number().min(0).optional(),
  date: z.string().min(1).optional(),
  fuelStation: z.string().optional().nullable(),
  receiptAttachment: z.string().optional().nullable(),
  linkedExpenseId: z.string().optional().nullable(),
  billable: z.boolean().optional(),
  // Optional per-unit charge override for a billable issue (defaults to cost).
  billingUnitPrice: z.number().min(0).optional().nullable(),
  notes: z.string().optional().nullable(),
});

// GET /api/fuel-usage/[id] - Get single fuel usage record
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "fuelUsage:view");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;

    const [usageScope, contractorScope, machineryScope, expenseScope, fuelTransactionScope] = await Promise.all([
      buildListScope(user, "fuelUsage"),
      buildAccessScope(user, "contractor"),
      buildAccessScope(user, "machinery"),
      buildAccessScope(user, "expense"),
      buildAccessScope(user, "fuelTransaction"),
    ]);
    const fuelUsage = await db.fuelUsage.findFirst({
      where: withScope(
        withScope({ id }, usageScope),
        {
          AND: [
            { contractor: { is: withScope({}, contractorScope) } },
            { OR: [{ machineryId: null }, { machinery: { is: withScope({}, machineryScope) } }] },
            { OR: [{ linkedExpenseId: null }, { linkedExpense: { is: withScope({}, expenseScope) } }] },
            { OR: [{ fuelTransactionId: null }, { fuelTransaction: { is: withScope({}, fuelTransactionScope) } }] },
          ],
        }
      ),
      include: {
        contractor: {
          select: { id: true, contractorName: true, contractorType: true },
        },
        machinery: {
          select: { id: true, machineryName: true, machineryType: true, plateNumber: true },
        },
        linkedExpense: {
          select: { id: true, title: true, amount: true, category: true },
        },
        fuelTransaction: {
          select: {
            id: true,
            type: true,
            quantity: true,
            unitPrice: true,
            totalCost: true,
            billingUnitPrice: true,
            billingTotal: true,
            containerId: true,
          },
        },
      },
    });

    if (!fuelUsage) {
      return NextResponse.json(
        { success: false, error: "Fuel usage record not found" },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, data: fuelUsage });
  } catch (error) {
    console.error("Get fuel usage error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch fuel usage record" },
      { status: 500 }
    );
  }
}

// PUT /api/fuel-usage/[id] - Update fuel usage
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "fuelUsage:edit");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const body = await request.json();
    const parsed = updateFuelUsageSchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((issue) => issue.message);
      return NextResponse.json(
        { success: false, error: errors.join(", ") },
        { status: 400 }
      );
    }

    const data = parsed.data;

    // Get existing record including fuelTransactionId
    const existing = await db.fuelUsage.findFirst({
      where: withScope({ id }, await buildAccessScope(user, "fuelUsage")),
      select: {
        quantity: true,
        unitPrice: true,
        fuelTransactionId: true,
        approvalStatus: true,
        billable: true,
        contractorId: true,
        machineryId: true,
      },
    });

    if (!existing) {
      return NextResponse.json(
        { success: false, error: "Fuel usage record not found" },
        { status: 404 }
      );
    }

    if (existing.approvalStatus === APPROVED && !isAdminUser(user)) {
      return NextResponse.json(
        { success: false, error: "Approved fuel usage can only be modified by an admin" },
        { status: 403 }
      );
    }

    // A billable issue may already have a PENDING settlement that must follow
    // any change to the billed amount (APPLIED/POSTED ones are locked → 409).
    const fuelTransactionScope = await buildAccessScope(user, "fuelTransaction");
    const linkedFuelTxn = existing.fuelTransactionId
      ? await db.fuelTransaction.findFirst({
          where: withScope({ id: existing.fuelTransactionId }, fuelTransactionScope),
          select: { billingUnitPrice: true, containerId: true, quantity: true, fuelType: true, type: true },
        })
      : null;
    if (existing.fuelTransactionId && !linkedFuelTxn) {
      throw new InventoryError("Linked fuel transaction not found", 404);
    }
    const linkedSettlement = existing.fuelTransactionId
      ? await db.supplySettlement.findUnique({
          where: { fuelTransactionId: existing.fuelTransactionId },
          select: { id: true, status: true },
        })
      : null;
    const effectiveContractorId = data.contractorId ?? existing.contractorId;
    const effectiveMachineryId = data.machineryId ?? existing.machineryId;
    const parentResourcesChanged =
      effectiveContractorId !== existing.contractorId ||
      effectiveMachineryId !== existing.machineryId;
    if (linkedSettlement && parentResourcesChanged) {
      throw new InventoryError(
        "Cannot change the contractor or machinery while a fuel settlement exists; reverse and recreate the issue instead",
        409
      );
    }
    const effQuantity = data.quantity ?? existing.quantity;
    const effUnitPrice = data.unitPrice ?? existing.unitPrice;
    const effectiveBillingUnitPrice =
      data.billingUnitPrice !== undefined
        ? data.billingUnitPrice
        : linkedFuelTxn?.billingUnitPrice ?? null;
    const effectiveBillable = data.billable ?? existing.billable;
    const canCharge = Boolean(existing.fuelTransactionId && effectiveContractorId && effectiveMachineryId);
    const charge =
      effectiveBillable && canCharge
        ? computeFuelCharge(
            effectiveBillingUnitPrice,
            null,
            effUnitPrice,
            effQuantity,
            effQuantity * effUnitPrice
          )
        : null;

    // Build update object for FuelUsage
    const updateData: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      // billingUnitPrice belongs to the linked fuel transaction, not FuelUsage.
      if (key === "billingUnitPrice") continue;
      if (value !== undefined) {
        if (key === "date" && value) {
          updateData[key] = new Date(value as string);
        } else {
          updateData[key] = value;
        }
      }
    }

    // Recalculate totalCost if quantity or unitPrice changed and totalCost not explicitly set
    if ((data.quantity !== undefined || data.unitPrice !== undefined) && data.totalCost === undefined) {
      const quantity = data.quantity ?? existing.quantity;
      const unitPrice = data.unitPrice ?? existing.unitPrice;
      updateData.totalCost = quantity * unitPrice;
    }

    // Use transaction to update both FuelUsage and linked FuelTransaction
    const fuelUsage = await db.$transaction(async (tx) => {
      const approvalStatus = resolveApprovalStatusOnEdit(user, existing.approvalStatus);

      const contractor = await tx.contractor.findFirst({
        where: withScope(
          { id: effectiveContractorId },
          await buildAccessScope(user, "contractor")
        ),
        select: { id: true },
      });
      if (!contractor) throw new InventoryError("Contractor not found", 404);

      if (effectiveMachineryId) {
        const machinery = await tx.machinery.findFirst({
          where: withScope(
            { id: effectiveMachineryId },
            await buildAccessScope(user, "machinery")
          ),
          select: { id: true, assignedContractorId: true },
        });
        if (!machinery) throw new InventoryError("Machinery not found", 404);
        if (machinery.assignedContractorId !== effectiveContractorId) {
          throw new InventoryError("Machinery does not belong to the selected contractor", 400);
        }
      }

      if (data.linkedExpenseId) {
        const expense = await tx.expense.findFirst({
          where: withScope(
            { id: data.linkedExpenseId },
            await buildAccessScope(user, "expense")
          ),
          select: { id: true },
        });
        if (!expense) throw new InventoryError("Linked expense not found", 404);
      }

      if (existing.fuelTransactionId) {
        const linkedTransaction = await tx.fuelTransaction.findFirst({
          where: withScope(
            { id: existing.fuelTransactionId },
            await buildAccessScope(user, "fuelTransaction")
          ),
          select: { containerId: true, quantity: true, fuelType: true, type: true },
        });
        if (!linkedTransaction) throw new InventoryError("Linked fuel transaction not found", 404);
        await lockFuelContainers(tx, [linkedTransaction.containerId]);
        const freshTransaction = await tx.fuelTransaction.findUnique({
          where: { id: existing.fuelTransactionId },
          select: { containerId: true, quantity: true, fuelType: true, type: true },
        });
        if (
          !freshTransaction ||
          freshTransaction.containerId !== linkedTransaction.containerId ||
          freshTransaction.quantity !== linkedTransaction.quantity ||
          freshTransaction.fuelType !== linkedTransaction.fuelType ||
          freshTransaction.type !== linkedTransaction.type ||
          linkedTransaction.containerId !== linkedFuelTxn?.containerId ||
          linkedTransaction.quantity !== linkedFuelTxn?.quantity ||
          linkedTransaction.fuelType !== linkedFuelTxn?.fuelType ||
          linkedTransaction.type !== linkedFuelTxn?.type
        ) {
          throw new InventoryError("Fuel transaction changed concurrently; reload and retry", 409);
        }
        if (linkedTransaction.containerId) {
          const container = await tx.asset.findFirst({
            where: withScope(
              { id: linkedTransaction.containerId },
              await buildAccessScope(user, "asset")
            ),
            select: { id: true },
          });
          if (!container) throw new InventoryError("Fuel container not found", 404);
        }
      }

      const fuelUsage = await tx.fuelUsage.update({
        where: { id },
        data: {
          ...updateData,
          approvalStatus,
          approvedById: approvalStatus === APPROVED ? user.id : null,
          approvedAt: approvalStatus === APPROVED ? new Date() : null,
        },
        include: {
          contractor: {
            select: { id: true, contractorName: true, contractorType: true },
          },
          machinery: {
            select: { id: true, machineryName: true, machineryType: true, plateNumber: true },
          },
          linkedExpense: {
            select: { id: true, title: true, amount: true, category: true },
          },
        },
      });

      // If linked to a FuelTransaction, update it too
      if (existing.fuelTransactionId) {
        const txn = await tx.fuelTransaction.findUnique({
          where: { id: existing.fuelTransactionId },
          select: { type: true, containerId: true, unitPrice: true, fuelType: true },
        });

        // Never over-draw the source container when the quantity/fuelType changes.
        if (
          txn &&
          txn.type === "ISSUE" &&
          txn.containerId &&
          (data.quantity !== undefined || data.fuelType !== undefined)
        ) {
          await ensureSufficientStock(
            tx,
            txn.containerId,
            data.quantity ?? existing.quantity,
            data.fuelType ?? txn.fuelType,
            existing.fuelTransactionId
          );
        }

        const txnUpdateData: Record<string, unknown> = {};
        if (data.quantity !== undefined) txnUpdateData.quantity = data.quantity;
        if (data.fuelType !== undefined) txnUpdateData.fuelType = data.fuelType;
        if (data.date !== undefined) txnUpdateData.date = new Date(data.date);
        if (data.contractorId !== undefined) txnUpdateData.contractorId = data.contractorId;
        if (data.machineryId !== undefined) txnUpdateData.machineryId = data.machineryId ?? null;

        // Recalculate transaction totalCost if quantity changed
        if (data.quantity !== undefined) {
          if (txn) {
            txnUpdateData.totalCost = txn.unitPrice ? txn.unitPrice * data.quantity : 0;
          }
        }

        if ((effectiveBillable && canCharge && charge) || (!effectiveBillable && linkedSettlement)) {
          txnUpdateData.billingUnitPrice =
            effectiveBillable && data.billingUnitPrice != null && data.billingUnitPrice > 0
              ? data.billingUnitPrice
              : effectiveBillable && effUnitPrice > 0
                ? effUnitPrice
                : null;
          txnUpdateData.billingTotal = effectiveBillable && charge ? fromMinor(charge.chargeMinor) : null;
        }

        if (Object.keys(txnUpdateData).length > 0) {
          await tx.fuelTransaction.update({
            where: { id: existing.fuelTransactionId },
            data: txnUpdateData,
          });
        }

        // Keep the settlement in lockstep with the usage's billed state.
        if (effectiveBillable && canCharge && charge) {
          if (linkedSettlement) {
            await syncFuelSettlement(existing.fuelTransactionId, charge.chargeMinor, user.id, tx);
          } else {
            await createFuelSettlement(
              {
                fuelTransactionId: existing.fuelTransactionId,
                machineryId: effectiveMachineryId!,
                contractorId: effectiveContractorId,
                chargeMinor: charge.chargeMinor,
                userId: user.id,
              },
              tx
            );
          }
        } else if (!effectiveBillable && linkedSettlement) {
          await voidFuelSettlement(existing.fuelTransactionId, user.id, tx);
        }
      }

      await tx.auditLog.create({
        data: {
          action: "UPDATE",
          entity: "FuelUsage",
          entityId: fuelUsage.id,
          details: `Updated fuel usage record${existing.fuelTransactionId ? ' (and linked stock transaction)' : ''}`,
          userId: user.id,
        },
      });
      return fuelUsage;
    });

    return NextResponse.json({
      success: true,
      data: fuelUsage,
      message: "Fuel usage record updated successfully",
    });
  } catch (error) {
    if (error instanceof InsufficientStockError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Update fuel usage error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to update fuel usage record" },
      { status: 500 }
    );
  }
}

// DELETE /api/fuel-usage/[id] - Delete fuel usage
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "fuelUsage:delete");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;

    // Get fuel usage info before deletion for audit log and linked transaction
    const fuelUsage = await db.fuelUsage.findFirst({
      where: withScope({ id }, await buildAccessScope(user, "fuelUsage")),
      select: {
        fuelType: true, quantity: true, totalCost: true, fuelTransactionId: true, approvalStatus: true,
        fuelTransaction: { select: { containerId: true } },
      },
    });

    if (!fuelUsage) {
      return NextResponse.json(
        { success: false, error: "Fuel usage record not found" },
        { status: 404 }
      );
    }

    if (fuelUsage.approvalStatus === APPROVED && !isAdminUser(user)) {
      return NextResponse.json(
        { success: false, error: "Approved fuel usage can only be deleted by an admin" },
        { status: 403 }
      );
    }

    // Delete the usage and its stock movement under the same container lock.
    await db.$transaction(async (tx) => {
      if (fuelUsage.fuelTransactionId) {
        await lockFuelContainers(tx, [fuelUsage.fuelTransaction?.containerId]);
        const fresh = await tx.fuelUsage.findUnique({
          where: { id },
          select: {
            fuelType: true, quantity: true, totalCost: true, fuelTransactionId: true, approvalStatus: true,
            fuelTransaction: { select: { containerId: true } },
          },
        });
        if (!fresh) throw new InventoryError("Fuel usage record not found", 404);
        if (fresh.approvalStatus === APPROVED && !isAdminUser(user)) {
          throw new InventoryError("Approved fuel usage can only be deleted by an admin", 403);
        }
        if (
          fresh.fuelTransactionId !== fuelUsage.fuelTransactionId ||
          fresh.fuelTransaction?.containerId !== fuelUsage.fuelTransaction?.containerId
        ) {
          throw new InventoryError("Fuel usage changed concurrently; reload and retry", 409);
        }
        // Remove/void the billed charge before the source row (FK is Restrict).
        await voidFuelSettlement(fuelUsage.fuelTransactionId, user.id, tx);
        await tx.fuelTransaction.delete({
          where: { id: fuelUsage.fuelTransactionId },
        });
      }
      await tx.fuelUsage.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          action: "DELETE", entity: "FuelUsage", entityId: id,
          details: `Deleted fuel usage record: ${fuelUsage.quantity} ${fuelUsage.fuelType} (AFN ${fuelUsage.totalCost})${fuelUsage.fuelTransactionId ? " and linked stock transaction" : ""}`,
          userId: user.id,
        },
      });
    });

    return NextResponse.json({
      success: true,
      message: "Fuel usage record deleted successfully",
    });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Delete fuel usage error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to delete fuel usage record" },
      { status: 500 }
    );
  }
}
