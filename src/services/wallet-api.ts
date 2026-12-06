import { ApiError } from "./api";
import type { ApiResponse } from "@/types/expense";
import { toMinor, fromMinor } from "@/lib/money";

/**
 * Wallet client API proxied through the Next.js BFF to the Rust API.
 *
 * Auth is cookie-based: the browser sends the HttpOnly `yl_at` cookie to the
 * same-origin BFF route, which forwards it to the Rust API. No Bearer token is
 * attached here (Rust ignores it for cookie-authenticated endpoints).
 *
 * Field/unit reconciliation between the legacy frontend contract and Rust:
 *   frontend major units  -> Rust amount_minor (i64 minor units)
 *   frontend note         -> Rust description
 *   fromWalletId/toWalletId -> from_wallet_id/to_wallet_id
 * Responses are wrapped in { success, data } so UI callers stay unchanged.
 */
const API_BASE = "/api/bff";

async function request<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...((options.headers as Record<string, string>) ?? {}),
  };
  const res = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      data?.error || data?.message || `Request failed (${res.status})`,
      res.status
    );
  }
  return data as T;
}

/** Wrap a bare Rust response in the legacy { success, data } shape. */
function ok<T>(data: T): ApiResponse<T> {
  return { success: true, data };
}

export interface WalletInput {
  name: string;
  type?: string;
  currency?: string;
  initialBalance?: number;
  employeeIds?: string[];
  userIds?: string[];
}

export const walletApi = {
  list: (): Promise<ApiResponse<any[]>> =>
    request<any[]>("/wallets").then(ok),
  listForEmployee: (employeeId: string): Promise<ApiResponse<any[]>> =>
    request<any[]>(`/wallets?employeeId=${encodeURIComponent(employeeId)}`).then(
      ok
    ),
  get: (id: string): Promise<ApiResponse<any>> =>
    request(`/wallets/${id}`).then(ok),
  transactions: (params?: {
    walletId?: string;
    type?: string;
    from?: string;
    to?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  }): Promise<ApiResponse<any>> => {
    const qs = new URLSearchParams();
    if (params) {
      if (params.walletId) qs.set("walletId", params.walletId);
      if (params.type) qs.set("type", params.type);
      if (params.from) qs.set("from", params.from);
      if (params.to) qs.set("to", params.to);
      if (params.search) qs.set("search", params.search);
      if (params.page) qs.set("page", String(params.page));
      if (params.pageSize) qs.set("pageSize", String(params.pageSize));
    }
    const q = qs.toString();
    return request(`/wallets/transactions${q ? `?${q}` : ""}`).then(ok);
  },
  create: (body: WalletInput): Promise<ApiResponse<any>> =>
    request("/wallets", {
      method: "POST",
      body: JSON.stringify(body),
    }).then(ok),
  update: (id: string, body: Partial<WalletInput> & { isActive?: boolean }): Promise<ApiResponse<any>> =>
    request(`/wallets/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }).then(ok),
  deactivate: (id: string): Promise<ApiResponse<any>> =>
    request(`/wallets/${id}`, { method: "DELETE" }).then(ok),
  fund: (id: string, amount: number, note?: string): Promise<ApiResponse<any>> =>
    request(`/wallets/${id}/fund`, {
      method: "POST",
      body: JSON.stringify({ amount_minor: toMinor(amount), description: note }),
    }).then(ok),
  adjust: (id: string, amount: number, note?: string): Promise<ApiResponse<any>> =>
    request(`/wallets/${id}/adjust`, {
      method: "POST",
      body: JSON.stringify({ amount_minor: toMinor(amount), description: note }),
    }).then(ok),
  transfer: (
    fromWalletId: string,
    toWalletId: string,
    amount: number,
    note?: string
  ): Promise<ApiResponse<any>> =>
    request("/wallets/transfer", {
      method: "POST",
      body: JSON.stringify({
        from_wallet_id: fromWalletId,
        to_wallet_id: toWalletId,
        amount_minor: toMinor(amount),
        description: note,
      }),
    }).then(ok),
};