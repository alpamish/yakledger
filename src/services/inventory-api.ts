/**
 * Types + client API wrapper for the inventory master-data module.
 * Mirrors src/lib/inventory-constants.ts and the /api/inventory/* routes.
 */
import type { ApiResponse, PaginatedResponse } from "@/types/expense";
import type {
  InventoryNature,
  InventoryTrackingMethod,
  InventoryAccountingTreatment,
  InventoryUseArea,
  WarehouseTypeValue,
} from "@/lib/inventory-constants";
import { getToken, ApiError, request as canonicalRequest } from "./api";

export type InventoryItemNature = InventoryNature;
export type InventoryItemTrackingMethod = InventoryTrackingMethod;
export type InventoryItemAccountingTreatment = InventoryAccountingTreatment;

export interface UnitOfMeasure {
  id: string;
  code: string;
  name: string;
  precision: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export interface InventoryCategory {
  id: string;
  code: string;
  name: string;
  parentId?: string | null;
  parent?: { id: string; name: string; code: string } | null;
  defaultNature?: InventoryNature | null;
  defaultTrackingMethod?: InventoryTrackingMethod | null;
  defaultAccountingTreatment?: InventoryAccountingTreatment | null;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  _count?: { items: number; children: number };
}

export interface Warehouse {
  id: string;
  code: string;
  name: string;
  warehouseType: WarehouseTypeValue;
  location?: string | null;
  projectName?: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export interface InventoryItem {
  id: string;
  itemCode: string;
  name: string;
  description?: string | null;
  categoryId: string;
  category: Pick<InventoryCategory, "id" | "code" | "name" | "defaultNature"> & { parentId?: string | null; parent?: { name: string } | null };
  nature: InventoryNature;
  trackingMethod: InventoryTrackingMethod;
  accountingTreatment: InventoryAccountingTreatment;
  baseUomId: string;
  baseUom: Pick<UnitOfMeasure, "id" | "code" | "name" | "precision">;
  useArea?: InventoryUseArea | null;
  brand?: string | null;
  partNumber?: string | null;
  oilSpec?: string | null;
  filterType?: string | null;
  reorderLevel?: number | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  // New billing fields.
  isBillable: boolean;
  purchasePriceMinor: number | null;
  salePriceMinor: number | null;
  defaultSettlementMethod: string;
}

export interface InventoryItemFormData {
  name: string;
  description?: string | null;
  categoryId: string;
  nature: InventoryNature;
  trackingMethod: InventoryTrackingMethod;
  accountingTreatment: InventoryAccountingTreatment;
  baseUomId: string;
  useArea?: InventoryUseArea | null;
  brand?: string | null;
  partNumber?: string | null;
  oilSpec?: string | null;
  filterType?: string | null;
  reorderLevel?: number | null;
  isActive: boolean;
  // Billing / sale pricing (integer minor units, 1 AFN = 100).
  isBillable?: boolean;
  purchasePriceMinor?: number | null;
  salePriceMinor?: number | null;
  defaultSettlementMethod?: "DEDUCT_FROM_CONTRACTOR" | "FREE_COMPANY_SUPPLIED" | string;
}

export interface InventoryCategoryFormData {
  name: string;
  parentId?: string | null;
  defaultNature?: InventoryNature | null;
  defaultTrackingMethod?: InventoryTrackingMethod | null;
  defaultAccountingTreatment?: InventoryAccountingTreatment | null;
  sortOrder?: number;
  isActive: boolean;
}

export interface WarehouseFormData {
  name: string;
  warehouseType: WarehouseTypeValue;
  location?: string | null;
  projectName?: string | null;
  isActive: boolean;
}

/** Machinery a spare part / consumable is compatible with (item detail view). */
export interface MachineryCompatibility {
  id: string;
  itemId: string;
  machineryId: string | null;
  machinery?: { id: string; machineryName: string; machineryType: string } | null;
  machineryModel?: string | null;
  notes?: string | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}

export interface InventoryItemFilters {
  search?: string;
  categoryId?: string;
  nature?: InventoryNature;
  useArea?: InventoryUseArea;
  isActive?: boolean;
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortOrder?: string;
}

interface RequestOptions extends RequestInit {
  params?: Record<string, string | number | boolean | undefined>;
}

async function request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
  let url = `${API_BASE}${endpoint}`;
  if (options.params) {
    const searchParams = new URLSearchParams();
    for (const [key, value] of Object.entries(options.params)) {
      if (value !== undefined && value !== "") searchParams.set(key, String(value));
    }
    const qs = searchParams.toString();
    if (qs) url += `?${qs}`;
  }

  const token = getToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const response = await fetch(url, { ...options, headers });

  if (response.status === 401) {
    if (token && typeof window !== "undefined") window.location.href = "/";
    throw new ApiError("Unauthorized", 401);
  }
  if (!response.ok) {
    let message = `Request failed with status ${response.status}`;
    try {
      const body = await response.json();
      if (body.error || body.message) message = body.error || body.message;
    } catch {}
    throw new ApiError(message, response.status);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

const API_BASE = "/api";

export const inventoryItemsApi = {
  getAll: (params?: InventoryItemFilters) =>
    request<ApiResponse<PaginatedResponse<InventoryItem>>>("/inventory/items", {
      params: params
        ? {
            search: params.search,
            categoryId: params.categoryId,
            nature: params.nature,
            useArea: params.useArea,
            isActive: params.isActive,
            page: params.page,
            pageSize: params.pageSize,
            sortBy: params.sortBy,
            sortOrder: params.sortOrder,
          }
        : {},
    }),
  getById: (id: string) => request<ApiResponse<InventoryItem & { compatibilities?: MachineryCompatibility[] }>>(`/inventory/items/${id}`),
  create: (data: InventoryItemFormData) =>
    request<ApiResponse<InventoryItem>>("/inventory/items", { method: "POST", body: JSON.stringify(data) }),
  update: (id: string, data: Partial<InventoryItemFormData>) =>
    request<ApiResponse<InventoryItem>>(`/inventory/items/${id}`, { method: "PUT", body: JSON.stringify(data) }),
};

export const inventoryCategoriesApi = {
  getAll: (params?: { includeInactive?: boolean }) =>
    request<ApiResponse<InventoryCategory[]>>("/inventory/categories", { params }),
  create: (data: InventoryCategoryFormData) =>
    request<ApiResponse<InventoryCategory>>("/inventory/categories", { method: "POST", body: JSON.stringify(data) }),
  update: (id: string, data: Partial<InventoryCategoryFormData>) =>
    request<ApiResponse<InventoryCategory>>(`/inventory/categories/${id}`, { method: "PUT", body: JSON.stringify(data) }),
};

export const warehousesApi = {
  getAll: (params?: { includeInactive?: boolean }) =>
    request<ApiResponse<Warehouse[]>>("/inventory/warehouses", { params }),
  create: (data: WarehouseFormData) =>
    request<ApiResponse<Warehouse>>("/inventory/warehouses", { method: "POST", body: JSON.stringify(data) }),
  update: (id: string, data: Partial<WarehouseFormData>) =>
    request<ApiResponse<Warehouse>>(`/inventory/warehouses/${id}`, { method: "PUT", body: JSON.stringify(data) }),
};

export const unitsApi = {
  getAll: (params?: { includeInactive?: boolean }) =>
    request<ApiResponse<UnitOfMeasure[]>>("/inventory/units", { params }),
  create: (data: { code?: string; name: string; precision?: number; isActive?: boolean }) =>
    request<ApiResponse<UnitOfMeasure>>("/inventory/units", { method: "POST", body: JSON.stringify(data) }),
  update: (id: string, data: { name?: string; precision?: number; isActive?: boolean }) =>
    request<ApiResponse<UnitOfMeasure>>(`/inventory/units/${id}`, { method: "PUT", body: JSON.stringify(data) }),
};

// ── Stock ledger (Phase 2) ───────────────────────────────────────────────────

export type StockTransactionTypeValue =
  | "RECEIPT"
  | "ISSUE"
  | "TRANSFER_OUT"
  | "TRANSFER_IN"
  | "RETURN"
  | "ADJUSTMENT"
  | "CONSUMPTION"
  | "REVERSAL";

export type StockTransactionStatusValue = "DRAFT" | "APPROVED" | "REJECTED" | "POSTED" | "REVERSED";
export type StockMovementKind = "RECEIPT" | "ISSUE" | "RETURN" | "CONSUMPTION" | "TRANSFER";

/** Serialized dates are ISO strings; minor-unit costs are plain numbers. */
export interface StockTransaction {
  id: string;
  txnNumber: string;
  type: StockTransactionTypeValue;
  status: StockTransactionStatusValue;
  itemId: string;
  item: { itemCode: string; name: string; baseUom?: { code: string } | null } & Record<string, unknown>;
  warehouseId: string;
  warehouse: { code: string; name: string; warehouseType: WarehouseTypeValue };
  quantity: number;
  direction: 1 | -1;
  unitCostMinor?: number | null;
  totalCostMinor?: number | null;
  remarks?: string | null;
  referenceDoc?: string | null;
  machineryId?: string | null;
  projectId?: string | null;
  transferGroupId?: string | null;
  reversalOfId?: string | null;
  reversalOf?: { txnNumber: string } | null;
  approvedPostingId?: string | null;
  approvedPosting?: { id: string; txnNumber: string; postedAt: string } | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  rejectedBy?: string | null;
  rejectedAt?: string | null;
  rejectionReason?: string | null;
  postedAt: string;
  createdBy: string;
}

export interface InventoryBalance {
  id: string;
  itemId: string;
  item: { itemCode: string; name: string; nature: string; baseUom?: { code: string } | null };
  warehouseId: string;
  warehouse: { code: string; name: string; warehouseType: WarehouseTypeValue };
  quantity: number;
  avgUnitCostMinor: number;
  lastMovementAt?: string | null;
  updatedAt: string;
}

export interface StockCardEntry {
  txnNumber: string;
  type: StockTransactionTypeValue;
  status: StockTransactionStatusValue;
  postedAt: string;
  warehouseCode: string;
  warehouseName: string;
  inQuantity: number;
  outQuantity: number;
  runningQuantity: number;
  unitCostMinor: number | null;
  totalCostMinor: number | null;
  remarks: string | null;
  referenceDoc: string | null;
  transferGroupId: string | null;
  reversalOfTxnNumber: string | null;
}

export interface StockTransactionFilters {
  itemId?: string;
  warehouseId?: string;
  type?: StockTransactionTypeValue;
  status?: StockTransactionStatusValue;
  search?: string;
  /** ISO date (YYYY-MM-DD) range on postedAt. */
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface PostMovementPayload {
  itemId: string;
  warehouseId: string;
  quantity: number;
  /** Inbound cost in minor units (receipts only). */
  unitCostMinor?: number;
  remarks?: string | null;
  referenceDoc?: string | null;
  machineryId?: string | null;
  projectId?: string | null;
  idempotencyKey?: string | null;
}

export interface PostTransferPayload {
  itemId: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  quantity: number;
  remarks?: string | null;
  referenceDoc?: string | null;
  idempotencyKey?: string | null;
}

export interface PostAdjustmentPayload {
  itemId: string;
  warehouseId: string;
  quantity: number;
  direction: 1 | -1;
  remarks?: string | null;
  referenceDoc?: string | null;
  machineryId?: string | null;
  idempotencyKey?: string | null;
}

const movementEndpoint: Record<StockMovementKind, string> = {
  RECEIPT: "RECEIPT",
  ISSUE: "ISSUE",
  RETURN: "RETURN",
  CONSUMPTION: "CONSUMPTION",
  TRANSFER: "TRANSFER",
};

export const stockApi = {
  /** Ledger list (paginated). */
  getTransactions: (params?: StockTransactionFilters) =>
    request<ApiResponse<PaginatedResponse<StockTransaction>>>("/inventory/transactions", {
      params: params
        ? {
            itemId: params.itemId,
            warehouseId: params.warehouseId,
            type: params.type,
            status: params.status,
            search: params.search,
            from: params.from,
            to: params.to,
            page: params.page,
            pageSize: params.pageSize,
          }
        : {},
    }),
  /**
   * Post a movement. TRANSFER takes from/to warehouses on the same payload;
   * other kinds take itemId/warehouseId (unitCostMinor only for RECEIPT).
   */
  post: (kind: StockMovementKind, data: PostMovementPayload | PostTransferPayload | PostAdjustmentPayload) =>
    request<ApiResponse<StockTransaction | { out: StockTransaction; back: StockTransaction }>>(
      "/inventory/transactions",
      { method: "POST", body: JSON.stringify({ kind: movementEndpoint[kind], ...data }) }
    ),
  /** Reverse a POSTED movement (requires inventory:approve). */
  reverse: (id: string, reason: string) =>
    request<ApiResponse<{ original: StockTransaction; reversal: StockTransaction }>>(
      `/inventory/transactions/${id}/actions`,
      { method: "POST", body: JSON.stringify({ action: "REVERSE", reason }) }
    ),
  /** Apply a pending DRAFT adjustment (requires inventory:approve). */
  approveAdjustment: (id: string) =>
    request<ApiResponse<StockTransaction>>(`/inventory/transactions/${id}/actions`, {
      method: "POST",
      body: JSON.stringify({ action: "APPROVE_ADJUSTMENT" }),
    }),
  /** Reject a pending adjustment with a mandatory audit reason. */
  rejectAdjustment: (id: string, reason: string) =>
    request<ApiResponse<StockTransaction>>(`/inventory/transactions/${id}/actions`, {
      method: "POST",
      body: JSON.stringify({ action: "REJECT_ADJUSTMENT", reason }),
    }),
  /** Request a stock adjustment (DRAFT until approved by inventory:approve). */
  requestAdjustment: (data: PostAdjustmentPayload) =>
    request<ApiResponse<StockTransaction>>("/inventory/adjustments", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  /** Pending/adjustment drafts (pending=1 → awaiting approval). */
  getAdjustments: (pendingOnly: boolean) =>
    request<ApiResponse<StockTransaction[]>>("/inventory/adjustments", {
      params: { pending: pendingOnly ? 1 : undefined },
    }),
  /** Item+warehouse balances. */
  getBalances: (params?: { itemId?: string; warehouseId?: string }) =>
    request<ApiResponse<InventoryBalance[]>>("/inventory/stock", { params: params ?? {} }),
  /** Stock card for a single item (optionally scoped to one warehouse). */
  getStockCard: (itemId: string, warehouseId?: string) =>
    request<ApiResponse<{ item: InventoryItem & Record<string, unknown>; warehouseId: string | null; card: StockCardEntry[] }>>(
      "/inventory/stock",
      { params: { stockCardItemId: itemId, cardWarehouseId: warehouseId } }
    ),
  /** Reconcile balances from ledger (requires inventory:approve). */
  reconcile: (params?: { itemId?: string; warehouseId?: string }) =>
    request<ApiResponse<InventoryBalance[]>>("/inventory/stock", {
      method: "POST",
      body: JSON.stringify(params ?? {}),
    }),
};

// ── Machinery supplies (Phase 3) ─────────────────────────────────────────────

export type MachinerySupplyTypeValue = "OIL" | "FILTER" | "SPARE_PART" | "OTHER";
export type MachinerySupplyPurposeValue = "TOPUP" | "SCHEDULED_REPLACEMENT" | "REPAIR" | "OTHER";
export type SupplySettlementMethodValue = "DEDUCT_FROM_CONTRACTOR" | "FREE_COMPANY_SUPPLIED";
export type SupplySettlementStatusValue = "NOT_APPLICABLE" | "PENDING" | "APPLIED" | "POSTED" | "REVERSED";
export type MachinerySupplyStatusValue = "ACTIVE" | "REVERSED";

/** Inventory valuation summary (cost basis; settlement-driven recoverability). */
export interface InventoryValuationTotals {
  stockValueMinor: number;
  itemCount: number;
  /** Charges still to be deducted (PENDING + APPLIED). */
  recoverableMinor: number;
  /** Charges already deducted on approved claims (POSTED). */
  recoveredMinor: number;
  /** Cost of free (company-supplied) issues — never recoverable. */
  companyBorneMinor: number;
  /** Total charge of every deductible supply issue. */
  billedMinor: number;
  /** Cost backing those charges (margin = billed − billedCost). */
  billedCostMinor: number;
  marginMinor: number;
}

export interface InventoryValuationWarehouse {
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  warehouseType: string;
  valueMinor: number;
  itemCount: number;
}

export interface InventoryValuationCategory {
  categoryId: string;
  categoryCode: string;
  categoryName: string;
  valueMinor: number;
  itemCount: number;
}

export interface InventoryValuationItem {
  itemId: string;
  itemCode: string;
  itemName: string;
  categoryId: string;
  categoryName: string;
  useArea: string | null;
  nature: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  quantity: number;
  avgUnitCostMinor: number;
  valueMinor: number;
  purchasePriceMinor: number | null;
  salePriceMinor: number | null;
}

export interface InventoryValuation {
  totals: InventoryValuationTotals;
  byWarehouse: InventoryValuationWarehouse[];
  byCategory: InventoryValuationCategory[];
  items: InventoryValuationItem[];
}

export interface MachinerySupply {
  id: string;
  supplyNumber: string;
  machineryId: string | null;
  machinery?: {
    machineryName: string;
    machineryType: string;
    ownershipType: string;
    assignedContractor?: { id: string; contractorName: string } | null;
  } | null;
  contractorId?: string | null;
  contractor?: { id: string; contractorName: string } | null;
  itemId: string;
  warehouseId: string;
  quantity: number;
  unitCostMinor: number;
  totalCostMinor: number;
  billingUnitPriceMinor?: number | null;
  billingAmountMinor?: number | null;
  supplyType: MachinerySupplyTypeValue;
  purpose: MachinerySupplyPurposeValue;
  settlementMethod: SupplySettlementMethodValue;
  settlementStatus: SupplySettlementStatusValue;
  issueDate: string;
  projectId?: string | null;
  workOrderRef?: string | null;
  notes?: string | null;
  status: MachinerySupplyStatusValue;
  createdAt: string;
}

export interface MachinerySupplyListResponse {
  data: MachinerySupply[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  aggregates: Array<{
    settlementMethod: SupplySettlementMethodValue;
    /** Company cost of the issues in this bucket (minor units). */
    totalCostMinor: number;
    /** Sale-price charge of the same issues (minor units). */
    billedMinor: number;
    count: number;
  }>;
}

export interface MachinerySupplyIssuePayload {
  itemId: string;
  warehouseId: string;
  // Recipient: exactly one of machineryId (issue to a machine) or contractorId
  // (direct sale/issue to a contractor).
  machineryId?: string | null;
  contractorId?: string | null;
  quantity: number;
  supplyType: MachinerySupplyTypeValue;
  purpose: MachinerySupplyPurposeValue;
  settlementMethod: SupplySettlementMethodValue;
  issueDate?: string | null;
  projectId?: string | null;
  workOrderRef?: string | null;
  notes?: string | null;
  /** Retry-safe key: the same key returns the already-created supply. */
  idempotencyKey?: string | null;
}

export interface MachinerySupplyFilters {
  machineryId?: string;
  contractorId?: string;
  supplyType?: MachinerySupplyTypeValue;
  settlementStatus?: SupplySettlementStatusValue;
  status?: MachinerySupplyStatusValue;
  search?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface InstallationRecord {
  id: string;
  machinerySupplyId: string;
  machineryId: string;
  machinery: { machineryName: string; machineryType: string };
  itemId: string;
  quantity: number;
  installDate: string;
  meterReading: number;
  meterType: "HOURS" | "KM";
  expectedIntervalValue?: number | null;
  expectedIntervalUnit?: "HOURS" | "KM" | "DAYS" | null;
  nextDueMeter?: number | null;
  nextDueDate?: string | null;
  technician?: string | null;
  workOrderRef?: string | null;
  notes?: string | null;
  supply?: { supplyNumber: string; supplyType: MachinerySupplyTypeValue; unitCostMinor: number; settlementStatus: SupplySettlementStatusValue };
}

/**
 * A machinery charge settlement. Widened for fuel: exactly one of
 * `machinerySupplyId` / `fuelTransactionId` is set, discriminated by `sourceType`.
 * The pending-settlement endpoint returns a flattened, source-agnostic `label`.
 */
export interface SupplySettlement {
  id: string;
  sourceType?: "SUPPLY" | "FUEL";
  machinerySupplyId?: string | null;
  fuelTransactionId?: string | null;
  machineryId?: string | null;
  contractorId: string;
  amountMinor: number;
  /** Charge snapshot at issue time (supplies) — falls back to company cost. */
  billingAmountMinor?: number | null;
  /** Human-readable one-line description, e.g. "Machinery supply SUP-00001: …". */
  label?: string;
  claimId?: string | null;
  status: SupplySettlementStatusValue;
  appliedAt?: string | null;
  postedAt?: string | null;
  createdAt: string;
  supply?: {
    id?: string;
    supplyNumber: string;
    quantity: number;
    itemId: string;
    issueDate: string;
    machineryId?: string | null;
    machinery?: { machineryName: string; machineryType: string } | null;
    contractor?: { contractorName: string } | null;
  };
}

export interface SupplyConsumptionRow {
  machineryId: string;
  machineryName: string;
  machineryType: string | null;
  totalCostMinor: number;
  totalQuantity: number;
  suppliesCount: number;
}

export const machinerySuppliesApi = {
  /** Supply ledger (paginated + aggregates). */
  getAll: (params?: MachinerySupplyFilters) =>
    request<ApiResponse<MachinerySupplyListResponse>>("/machinery-supplies", {
      params: params
        ? {
            machineryId: params.machineryId,
            contractorId: params.contractorId,
            supplyType: params.supplyType,
            settlementStatus: params.settlementStatus,
            status: params.status,
            search: params.search,
            from: params.from,
            to: params.to,
            page: params.page,
            pageSize: params.pageSize,
          }
        : {},
    }),
  getById: (id: string) =>
    request<ApiResponse<MachinerySupply & { settlements: SupplySettlement[]; installations: InstallationRecord[] }>>(
      `/machinery-supplies/${id}`
    ),
  /** Issue stock to a machine (requires machinerySupplies:create). */
  issue: (data: MachinerySupplyIssuePayload) =>
    request<ApiResponse<MachinerySupply>>("/machinery-supplies", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  /** Reverse a supply — stock returns to the store (machinerySupplies:approve). */
  reverse: (id: string, reason: string) =>
    request<ApiResponse<Record<string, unknown>>>(`/machinery-supplies/${id}/actions`, {
      method: "POST",
      body: JSON.stringify({ action: "REVERSE", reason }),
    }),
  /** Record the installation of a supply (machinerySupplies:create). */
  install: (id: string, data: Omit<InstallationRecord, "id" | "machinerySupplyId" | "machineryId" | "machinery" | "itemId" | "quantity">) =>
    request<ApiResponse<InstallationRecord>>(`/machinery-supplies/${id}/actions`, {
      method: "POST",
      body: JSON.stringify({ action: "INSTALL", ...data }),
    }),
  getInstallations: (params?: { machineryId?: string; dueBefore?: string }) =>
    request<ApiResponse<InstallationRecord[]>>("/machinery-supplies/installations", { params: params ?? {} }),
  /** Pending supply settlements (optionally by contractor) for claim pickers. */
  getPendingSettlements: (contractorId?: string) =>
    request<ApiResponse<SupplySettlement[]>>("/machinery-supplies/settlements", {
      params: { contractorId: contractorId || undefined },
    }),
  getConsumptionReport: (params?: { machineryId?: string; from?: string; to?: string }) =>
    request<ApiResponse<SupplyConsumptionRow[]>>("/machinery-supplies/reports/consumption", {
      params: params ?? {},
    }),
  /** Apply a pending settlement as a MATERIALS deduction on a draft claim. */
  applyToClaim: (claimId: string, settlementId: string) =>
    request<ApiResponse<Record<string, unknown>>>(`/contractor-claims/${claimId}/supply-settlements`, {
      method: "POST",
      body: JSON.stringify({ settlementId }),
    }),
  /** Detach an applied settlement from its draft claim. */
  removeFromClaim: (claimId: string, settlementId: string) =>
    request<ApiResponse<Record<string, unknown>>>(`/contractor-claims/${claimId}/supply-settlements`, {
      method: "DELETE",
      params: { settlementId },
    }),
};

/**
 * Inventory valuation (cost basis) with the recoverable / company-borne split
 * derived from machinery charge settlements. Fuel is excluded by design.
 */
export const inventoryValuationApi = {
  get: (params?: {
    warehouseId?: string;
    categoryId?: string;
    useArea?: string;
    asOf?: string;
  }) =>
    request<ApiResponse<InventoryValuation>>("/inventory/valuation", {
      params: params ?? {},
    }),
};

// ── Stock-health alerts (Overview screen) ────────────────────────────────────

export interface LowStockRow {
  itemId: string;
  itemCode: string;
  itemName: string;
  nature: string;
  useArea: string | null;
  uomCode: string | null;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  quantity: number;
  reorderLevel: number;
  shortfall: number;
  avgUnitCostMinor: number;
  lastMovementAt: string | null;
}

export interface DeadStockRow {
  itemId: string;
  itemCode: string;
  itemName: string;
  uomCode: string | null;
  warehouseId: string;
  warehouseCode: string;
  quantity: number;
  valueMinor: number;
  lastMovementAt: string;
  daysIdle: number;
}

export interface StockAlerts {
  summary: {
    stockValueMinor: number;
    itemsBelowReorder: number;
    pendingAdjustments: number;
    movementsThisMonth: number;
    totalItems: number;
    deadStockValueMinor: number;
  };
  lowStock: LowStockRow[];
  deadStock: DeadStockRow[];
}

export const inventoryAlertsApi = {
  get: () => request<ApiResponse<StockAlerts>>("/inventory/alerts"),
};


/** Canonical Rust inventory records exposed through the authenticated BFF. */
export interface CanonicalInventoryItem {
  id: string;
  company_id: string;
  code: string;
  name: string;
  category: string;
  unit: string;
  inventory_role: string;
  reorder_level: string | null;
  is_active: boolean;
  notes: string | null;
}

export interface CanonicalWarehouse {
  id: string;
  company_id: string;
  code: string;
  name: string;
  project_id: string | null;
  cost_center_id: string | null;
  is_active: boolean;
}

export interface CanonicalStockMove {
  id: string;
  company_id: string;
  move_no: string;
  move_date: string;
  item_id: string;
  warehouse_id: string;
  movement_type: string;
  quantity: string;
  unit_cost: string | null;
  value_minor: number;
  project_id: string | null;
  cost_center_id: string | null;
  journal_id: string | null;
  source_type: string;
  source_id: string;
  description: string;
  created_at: string;
}

export interface CreateOpeningStockPayload {
  opening_date: string;
  item_id: string;
  warehouse_id: string;
  quantity: string;
  unit_cost: string;
  project_id?: string | null;
  cost_center_id?: string | null;
  description?: string | null;
}

/**
 * Inventory lifecycle operations owned by the canonical Rust API.
 * Do not route these through the legacy Prisma inventory services: doing so
 * would create a second stock ledger and break stock-to-GL reconciliation.
 */
export const canonicalInventoryApi = {
  getItems: () =>
    canonicalRequest<CanonicalInventoryItem[]>("/bff/inventory/items", {
      params: { active: true, limit: 500 },
      cache: "no-store",
    } as RequestInit & { params?: Record<string, string | number | boolean | undefined> }),
  getWarehouses: () =>
    canonicalRequest<CanonicalWarehouse[]>("/bff/inventory/warehouses", {
      params: { active: true },
      cache: "no-store",
    } as RequestInit & { params?: Record<string, string | number | boolean | undefined> }),
  createOpeningStock: (payload: CreateOpeningStockPayload) =>
    canonicalRequest<CanonicalStockMove>("/bff/inventory/opening-balances", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  reverseMovement: (id: string, reversalDate: string, reason: string) =>
    canonicalRequest<CanonicalStockMove>(`/bff/inventory/moves/${encodeURIComponent(id)}/reverse`, {
      method: "POST",
      body: JSON.stringify({ reversal_date: reversalDate, reason }),
    }),
};
