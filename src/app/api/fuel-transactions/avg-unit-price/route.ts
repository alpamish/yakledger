import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { FuelType, FuelTransactionType } from "@prisma/client";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope, withScope } from "@/lib/access-control";

export async function GET(request: NextRequest) {
  const result = await requirePermission(request, "fuelUsage:view");
  if ("status" in result) return result;
  const user = result.user;
  try {
    const { searchParams } = new URL(request.url);
    const fuelType = searchParams.get("fuelType");

    if (!fuelType) {
      return NextResponse.json(
        { success: false, error: "fuelType query parameter is required" },
        { status: 400 }
      );
    }

    if (!Object.values(FuelType).includes(fuelType as FuelType)) {\n      return NextResponse.json({ success: false, error: "Invalid fuel type" }, { status: 400 });\n    }\n\n    const aggregation = await db.fuelTransaction.aggregate({
      where: withScope(
        { type: FuelTransactionType.PURCHASE, fuelType: fuelType as FuelType },
        await buildAccessScope(user, "fuelTransaction")
      ),
      _sum: { quantity: true, totalCost: true },
    });

    const totalQty = aggregation._sum?.quantity || 0;
    const totalCost = aggregation._sum?.totalCost || 0;
    const avgUnitPrice = totalQty > 0 ? totalCost / totalQty : 0;

    return NextResponse.json({
      success: true,
      data: { fuelType, avgUnitPrice },
    });
  } catch (error) {
    console.error("Error fetching average unit price:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch average unit price" },
      { status: 500 }
    );
  }
}
