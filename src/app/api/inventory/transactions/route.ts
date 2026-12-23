import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { InventoryError } from "@/services/inventory.service";
import {
  postReceipt,
  postIssue,
  postReturn,
  postConsumption,
  postTransfer,
} from "@/services/stock-transaction.service";
import {
  receiptSchema,
  issueSchema,
  returnSchema,
  consumptionSchema,
  transferSchema,
  stockTransactionFilterSchema,
} from "@/lib/validation/stock";
import type { z } from "zod";
import { Prisma, StockTransactionStatus } from "@prisma/client";

const MOVEMENT_KINDS = ["RECEIPT", "ISSUE", "RETURN", "CONSUMPTION", "TRANSFER"] as const;
type MovementKind = (typeof MOVEMENT_KINDS)[number];

/** POST /api/inventory/transactions — the single posting endpoint. */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const kind = String(body?.kind ?? "").toUpperCase() as MovementKind;
    if (!MOVEMENT_KINDS.includes(kind)) {
      return NextResponse.json(
        { success: false, error: `kind must be one of ${MOVEMENT_KINDS.join(", ")}` },
        { status: 400 }
      );
    }
    // Transfers move stock between stores (no loss of custody) — storekeepers
    // may post them; every kind still requires an inventory permission.
    const permissionByKind: Record<MovementKind, string> = {
      RECEIPT: "inventory:receive",
      ISSUE: "inventory:issue",
      RETURN: "inventory:receive",
      CONSUMPTION: "inventory:issue",
      TRANSFER: "inventory:transfer",
    };
    const result = await requirePermission(request, permissionByKind[kind]);
    if ("status" in result) return result;
    const user = result.user;

    const parse = (schema: z.ZodType) => schema.safeParse(body);
    let parsed;
    let posted: unknown;

    switch (kind) {
      case "RECEIPT": {
        parsed = parse(receiptSchema);
        if (!parsed.success) break;
        posted = await postReceipt(parsed.data, user.id);
        break;
      }
      case "ISSUE": {
        parsed = parse(issueSchema);
        if (!parsed.success) break;
        posted = await postIssue(parsed.data, user.id);
        break;
      }
      case "RETURN": {
        parsed = parse(returnSchema);
        if (!parsed.success) break;
        posted = await postReturn(parsed.data, user.id);
        break;
      }
      case "CONSUMPTION": {
        parsed = parse(consumptionSchema);
        if (!parsed.success) break;
        posted = await postConsumption(parsed.data, user.id);
        break;
      }
      case "TRANSFER": {
        parsed = transferSchema.safeParse(body);
        if (!parsed.success) break;
        posted = await postTransfer(parsed.data, user.id);
        break;
      }
    }
    if (parsed && !parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message ?? "Invalid data" },
        { status: 400 }
      );
    }
    return NextResponse.json({ success: true, data: posted, message: "Stock movement posted" }, { status: 201 });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Post stock movement error:", error);
    return NextResponse.json({ success: false, error: "Failed to post stock movement" }, { status: 500 });
  }
}

/** GET /api/inventory/transactions — paginated ledger with filters. */
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:view");
    if ("status" in result) return result;

    const { searchParams } = new URL(request.url);
    const filter = stockTransactionFilterSchema.safeParse(Object.fromEntries(searchParams));
    if (!filter.success) {
      return NextResponse.json(
        { success: false, error: filter.error.issues[0]?.message ?? "Invalid filters" },
        { status: 400 }
      );
    }
    const { itemId, warehouseId, type, status, search, from, to, page, pageSize } = filter.data;

    const where: Prisma.StockTransactionWhereInput = {};
    if (itemId) where.itemId = itemId;
    if (warehouseId) where.warehouseId = warehouseId;
    if (type) where.type = type;
    if (status) where.status = status;
    else where.status = { in: [StockTransactionStatus.POSTED, StockTransactionStatus.REVERSED] }; // Requests (DRAFT/APPROVED/REJECTED) are not ledger movements.
    if (from || to) {
      where.postedAt = {
        ...(from ? { gte: new Date(from.length === 10 ? `${from}T00:00:00` : from) } : {}),
        ...(to ? { lte: new Date(to.length === 10 ? `${to}T23:59:59.999` : to) } : {}),
      };
    }
    if (search) {
      where.OR = [
        { txnNumber: { contains: search } },
        { remarks: { contains: search } },
        { referenceDoc: { contains: search } },
      ];
    }

    const [total, rows] = await Promise.all([
      db.stockTransaction.count({ where }),
      db.stockTransaction.findMany({
        where,
        include: {
          item: { select: { itemCode: true, name: true, baseUom: { select: { code: true } } } },
          warehouse: { select: { code: true, name: true, warehouseType: true } },
          reversalOf: { select: { txnNumber: true } },
        },
        orderBy: [{ postedAt: "desc" }, { txnNumber: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return NextResponse.json({
      success: true,
      data: {
        data: rows,
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
      },
    });
  } catch (error) {
    console.error("List stock transactions error:", error);
    return NextResponse.json({ success: false, error: "Failed to list stock transactions" }, { status: 500 });
  }
}
