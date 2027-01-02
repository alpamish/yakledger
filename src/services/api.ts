import type {
  AuthResponse,
  ApiResponse,
  DashboardStats,
  Expense,
  ExpenseFilters,
  ExpenseFormData,
  BulkExpenseRecord,
  PaginatedResponse,
  User,
  CashTransaction,
  CashTransactionFormData,
  EmployeeCashAccount,
  EmployeeListItem,
  LedgerEntry,
  Transfer,
  TransferFormData,
} from "@/types/expense";
import type {
  AttendanceRecord,
  AttendanceSummary,
  AttendanceFilters,
  AttendanceBulkEntry,
  AttendanceBulkResult,
  AttendanceDayResponse,
} from "@/types/employee";
import type {
  ApprovalsResponse,
  ApprovalStatus,
  RecordAccessGrant,
} from "@/types/expense";

const API_BASE = "/api";

// ─── In-Memory Cache ─────────────────────────────────────────────────────────

interface CacheEntry {
  data: unknown;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

function getCacheKey(endpoint: string, method: string, sessionToken: string): string {
  // Authorization-sensitive responses must never be shared between sessions.
  // The token is kept only in this in-memory key and is never persisted/logged.
  return `${sessionGeneration}:${method}:${sessionToken}:${endpoint}`;
}

function getCached<T>(endpoint: string, method: string, sessionToken: string): T | null {
  if (method !== "GET") return null;
  const key = getCacheKey(endpoint, method, sessionToken);
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.data as T;
}

function setCache(endpoint: string, method: string, sessionToken: string, data: unknown, ttlMs: number): void {
  if (method !== "GET") return;
  const key = getCacheKey(endpoint, method, sessionToken);
  cache.set(key, { data, expiresAt: Date.now() + ttlMs });
  if (cache.size > 500) {
    const oldest = cache.entries().next().value;
    if (oldest) cache.delete(oldest[0]);
  }
}

function invalidateCache(modulePrefix: string): void {
  for (const key of cache.keys()) {
    if (key.includes(modulePrefix)) {
      cache.delete(key);
    }
  }
}

function computeTTL(endpoint: string): number {
  if (endpoint.includes("/dashboard") || endpoint.includes("/summary") || endpoint.includes("/stats")) {
    return 15_000;
  }
  if (endpoint.includes("/list") || endpoint.includes("/types") || endpoint.includes("/stock")) {
    return 30_000;
  }
  return 10_000;
}

// ─── Token management ────────────────────────────────────────────────────────

function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("auth_token");
}

function setToken(token: string): void {
  if (typeof window === "undefined") return;
  localStorage.setItem("auth_token", token);
}

function clearToken(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem("auth_token");
}

type RefreshFailureReason = "expired" | "unavailable";
type RefreshResult =
  | { ok: true; token: string | null; user_id?: string; company_id?: string }
  | { ok: false; token: null; reason: RefreshFailureReason };

let refreshPromise: Promise<RefreshResult> | null = null;
// Monotonic in-tab generation prevents late 401 responses from rotating a
// refresh cookie that a newer login or refresh has already replaced.
let sessionGeneration = 0;
let sessionExpiredNotified = false;
let sessionExpiredListener: (() => void) | null = null;

/**
 * Register the one place that turns an expired session into logged-out UI
 * state. Services never navigate the document; they only report expiry here.
 */
export function setSessionExpiredListener(listener: () => void): () => void {
  sessionExpiredListener = listener;
  return () => {
    if (sessionExpiredListener === listener) sessionExpiredListener = null;
  };
}

function notifySessionExpired(): void {
  if (sessionExpiredNotified) return;
  sessionExpiredNotified = true;
  sessionExpiredListener?.();
}

function isAuthLifecycleEndpoint(endpoint: string): boolean {
  const path = endpoint.split("?", 1)[0];
  return [
    "/auth/login",
    "/auth/register",
    "/auth/logout",
    "/bff/auth/refresh",
    "/bff/auth/logout",
  ].includes(path);
}

/** Rotate the HttpOnly Rust session; the compatibility JWT remains in an HttpOnly cookie. */
function refreshSession(): Promise<RefreshResult> {
  if (refreshPromise) return refreshPromise;

  const tokenAtStart = getToken();
  const performRefresh = async (): Promise<RefreshResult> => {
    try {
      const response = await fetch(`${API_BASE}/bff/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!response.ok) {
        // Only a rejected refresh credential proves expiry. An upstream error
        // or configuration failure must not sign an otherwise valid user out.
        if (response.status === 401) {
          clearToken();
          return { ok: false, token: null, reason: "expired" };
        }
        return { ok: false, token: null, reason: "unavailable" };
      }

      const body = await response.json().catch(() => ({}));
      const token = typeof body.token === "string" && body.token.length > 0
        ? body.token
        : null;
      if (token) setToken(token);
      else clearToken();

      sessionGeneration += 1;
      sessionExpiredNotified = false;
      return {
        ok: true,
        token,
        ...(typeof body.user_id === "string" ? { user_id: body.user_id } : {}),
        ...(typeof body.company_id === "string" ? { company_id: body.company_id } : {}),
      };
    } catch {
      return { ok: false, token: null, reason: "unavailable" };
    }
  };

  const coordinatedRefresh = async (): Promise<RefreshResult> => {
    if (typeof navigator !== "undefined") {
      type LockManagerLike = {
        request<T>(name: string, callback: () => Promise<T>): Promise<T>;
      };
      const lockManager = (navigator as Navigator & { locks?: LockManagerLike }).locks;
      if (lockManager?.request) {
        return lockManager.request("yakledger-session-refresh", async () => {
          // Another tab may have completed rotation while this tab waited.
          const currentToken = getToken();
          if (currentToken && currentToken !== tokenAtStart) {
            return { ok: true, token: currentToken };
          }
          return performRefresh();
        });
      }
    }
    return performRefresh();
  };

  refreshPromise = coordinatedRefresh().finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
}

// API error class
export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function sessionIsDefinitivelyExpired(
  endpoint: string,
  refresh: RefreshResult,
): Promise<boolean> {
  if (refresh.ok || refresh.reason !== "expired") return false;
  // A rejected refresh on the session check itself proves expiry. For any
  // other endpoint, confirm the access cookie is also rejected so a business
  // 401 (or a missing refresh cookie) cannot log out a live session.
  if (endpoint.split("?", 1)[0] === "/auth/me") return true;
  try {
    const response = await fetch(`${API_BASE}/auth/me`, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    return response.status === 401;
  } catch {
    return false;
  }
}

/**
 * Retry a 401 response once after one shared refresh. Returns the final
 * response and the refresh outcome (null when refresh was intentionally
 * skipped) so callers can distinguish expired sessions from endpoint errors.
 */
async function recoverUnauthorizedOnce(
  response: Response,
  requestGeneration: number,
  allowRefresh: boolean,
  retry: (token: string | null) => Promise<Response>,
): Promise<{ response: Response; refresh: RefreshResult | null }> {
  if (response.status !== 401 || !allowRefresh) {
    return { response, refresh: null };
  }
  const refresh: RefreshResult = sessionGeneration !== requestGeneration
    ? { ok: true, token: getToken() }
    : await refreshSession();
  if (!refresh.ok) return { response, refresh };
  return { response: await retry(refresh.token), refresh };
}

async function handleFinalUnauthorized(
  endpoint: string,
  refresh: RefreshResult | null,
  requestGeneration: number,
): Promise<void> {
  if (!refresh || refresh.ok) return;
  if (!(await sessionIsDefinitivelyExpired(endpoint, refresh))) return;
  // A login or another tab's successful refresh may have replaced the
  // session while this probe was in flight. Never expire the newer session.
  if (sessionGeneration !== requestGeneration) return;
  clearToken();
  notifySessionExpired();
}

// Base request helper
export async function request<T>(
  endpoint: string,
  options: RequestInit = {},
  authOptions: { skipRefresh?: boolean } = {},
): Promise<T> {
  const method = options.method || "GET";
  const token = getToken();

  // Cookie-only sessions have no stable client-visible identity here. Avoid
  // caching their responses rather than risk sharing data across account switches.
  // Attendance, payroll, employee, approval, and project-cost responses are
  // authorization-sensitive; do not retain them across grant/revoke changes.
  const isAuthorizationSensitiveGet =
    method === "GET" &&
    /^\/?(?:api\/)?(?:attendance|approvals|payroll|employees|project-cost)(?:\/|\?|$)/.test(endpoint);
  const isSessionEndpoint = endpoint.split("?", 1)[0] === "/auth/me";
  const skipCache = options.cache === "no-store" || !token || isAuthorizationSensitiveGet || isSessionEndpoint;
  const cached = skipCache ? null : getCached<T>(endpoint, method, token);
  if (cached !== null) return cached;

  const requestSessionGeneration = sessionGeneration;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const send = (authorization: string | null) => fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers: (() => {
      const retryHeaders = { ...headers };
      if (authorization) retryHeaders.Authorization = `Bearer ${authorization}`;
      else delete retryHeaders.Authorization;
      return retryHeaders;
    })(),
    credentials: options.credentials ?? "same-origin",
  });

  let response = await send(token);
  const recovered = await recoverUnauthorizedOnce(
    response,
    requestSessionGeneration,
    !isAuthLifecycleEndpoint(endpoint) && !authOptions.skipRefresh,
    send,
  );
  response = recovered.response;

  if (response.status === 401) {
    await handleFinalUnauthorized(endpoint, recovered.refresh, requestSessionGeneration);
    throw new ApiError("Unauthorized", 401);
  }

  if (!response.ok) {
    let message = `Request failed with status ${response.status}`;
    try {
      const body = await response.json();
      if (body.error || body.message) {
        message = body.error || body.message;
      }
    } catch {
      // response body is not JSON, use default message
    }
    throw new ApiError(message, response.status);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const data = await response.json() as T;

  if (method === "GET" && !skipCache && token && token === getToken()) {
    const ttl = computeTTL(endpoint);
    setCache(endpoint, method, token, data, ttl);
  }

  return data;
}

/** Upload a multipart body through the same refresh and expiry handling. */
export async function upload<T>(endpoint: string, formData: FormData): Promise<T> {
  const requestSessionGeneration = sessionGeneration;
  const send = (authorization: string | null) => fetch(`${API_BASE}${endpoint}`, {
    method: "POST",
    headers: authorization ? { Authorization: `Bearer ${authorization}` } : {},
    body: formData,
    credentials: "same-origin",
  });

  let response = await send(getToken());
  const recovered = await recoverUnauthorizedOnce(
    response,
    requestSessionGeneration,
    !isAuthLifecycleEndpoint(endpoint),
    send,
  );
  response = recovered.response;

  if (response.status === 401) {
    await handleFinalUnauthorized(endpoint, recovered.refresh, requestSessionGeneration);
    throw new ApiError("Unauthorized", 401);
  }
  if (!response.ok) {
    let message = `Request failed with status ${response.status}`;
    try {
      const body = await response.json();
      if (body.error || body.message) message = body.error || body.message;
    } catch {
      // response body is not JSON, use default message
    }
    throw new ApiError(message, response.status);
  }
  return (await response.json()) as T;
}

/** Fetch a binary response through the same refresh and expiry handling. */
export async function requestBlob(endpoint: string): Promise<Blob> {
  const requestSessionGeneration = sessionGeneration;
  const send = (authorization: string | null) => fetch(`${API_BASE}${endpoint}`, {
    headers: authorization ? { Authorization: `Bearer ${authorization}` } : {},
    credentials: "same-origin",
  });

  let response = await send(getToken());
  const recovered = await recoverUnauthorizedOnce(
    response,
    requestSessionGeneration,
    !isAuthLifecycleEndpoint(endpoint),
    send,
  );
  response = recovered.response;

  if (response.status === 401) {
    await handleFinalUnauthorized(endpoint, recovered.refresh, requestSessionGeneration);
    throw new ApiError("Unauthorized", 401);
  }
  if (!response.ok) {
    throw new ApiError("Failed to generate PDF", response.status);
  }
  return response.blob();
}

async function mutate<T>(
  endpoint: string,
  options: RequestInit,
  modulePrefix: string
): Promise<T> {
  const result = await request<T>(endpoint, { ...options });
  invalidateCache(modulePrefix);
  return result;
}

export interface CompanyUserListItem {
  id: string;
  email: string;
  full_name: string;
  role_code: string | null;
  status: string;
  is_super_admin: boolean;
  legacy_user_id: string | null;
  created_at: string;
}

export interface UserPermissionApiItem {
  id?: string;
  code?: string;
  name?: string;
  label: string;
  description?: string | null;
  module: string;
  granted: boolean | null;
  roleGranted?: boolean;
  role_granted?: boolean;
  override_effect?: string | null;
}

export const usersApi = {
  getAll: async (): Promise<CompanyUserListItem[]> =>
    request<CompanyUserListItem[]>("/bff/admin/users"),

  create: async (data: {
    email: string;
    full_name: string;
    password: string;
    role_code: string;
    project_ids?: string[];
    project_role?: string;
  }) => mutate<unknown>(
    "/bff/admin/users",
    { method: "POST", body: JSON.stringify(data) },
    "/bff/admin/users",
  ),

  update: async (
    userId: string,
    data: { full_name?: string; role_code?: string; status?: "ACTIVE" | "DISABLED" },
  ) => mutate<unknown>(
    `/bff/admin/users/${userId}`,
    { method: "PATCH", body: JSON.stringify(data) },
    "/bff/admin/users",
  ),


  getLegacyCandidates: async (): Promise<{
    legacy_users: Array<{ id: string; email: string; name: string; role: string }>;
  }> => request("/bff/admin/identity-mappings"),

  linkLegacyIdentity: async (data: { legacy_user_id: string; rust_user_id: string }) =>
    mutate<unknown>(
      "/bff/admin/identity-mappings",
      { method: "POST", body: JSON.stringify(data) },
      "/bff/admin/users",
    ),

  getPermissions: async (
    userId: string,
    legacyUserId?: string | null,
  ): Promise<UserPermissionApiItem[]> => {
    const endpoint = legacyUserId
      ? `/users/${legacyUserId}/permissions`
      : `/bff/admin/users/${userId}/permissions`;
    const result = await request<unknown>(endpoint);
    if (Array.isArray(result)) return result as UserPermissionApiItem[];
    if (result && typeof result === "object" && "data" in result) {
      const data = (result as { data?: unknown }).data;
      if (Array.isArray(data)) return data as UserPermissionApiItem[];
    }
    return [];
  },

  setPermission: async (
    userId: string,
    permissionCode: string,
    granted: boolean,
    legacyUserId?: string | null,
  ): Promise<void> => {
    const endpoint = legacyUserId
      ? `/users/${legacyUserId}/permissions`
      : `/bff/admin/users/${userId}/permissions`;
    const body = legacyUserId
      ? { permissionName: permissionCode, granted }
      : { permission_code: permissionCode, granted };
    await mutate<unknown>(
      endpoint,
      { method: "PUT", body: JSON.stringify(body) },
      endpoint,
    );
  },

  clearPermission: async (
    userId: string,
    permissionCode: string,
    legacyUserId?: string | null,
  ): Promise<void> => {
    const endpoint = legacyUserId
      ? `/users/${legacyUserId}/permissions`
      : `/bff/admin/users/${userId}/permissions`;
    const body = legacyUserId
      ? { permissionName: permissionCode }
      : { permission_code: permissionCode };
    await mutate<unknown>(
      endpoint,
      { method: "DELETE", body: JSON.stringify(body) },
      endpoint,
    );
  },
};

export interface RustProjectOption {
  id: string;
  code: string;
  name: string;
  currency: string;
  default_cost_center_id: string | null;
}

export interface RustAccountOption {
  id: string;
  code: string;
  name: string;
  root_type: string;
  is_group: boolean;
  is_active: boolean;
}

export interface RustCostCenterOption {
  id: string;
  code: string;
  name: string;
  is_group: boolean;
  status: string;
}

export interface RustManagedCostCenter {
  id: string;
  company_id: string;
  parent_id: string | null;
  code: string;
  name: string;
  is_group: boolean;
  status: "ACTIVE" | "INACTIVE" | "ARCHIVED" | string;
  created_at: string;
  updated_at: string;
  version: number;
}

export const costCentersApi = {
  list: async (): Promise<RustManagedCostCenter[]> =>
    request<RustManagedCostCenter[]>("/bff/cost-centers"),
  create: async (data: {
    code?: string;
    name: string;
    parent_id?: string | null;
    is_group: boolean;
  }): Promise<RustManagedCostCenter> =>
    mutate<RustManagedCostCenter>(
      "/bff/cost-centers",
      { method: "POST", body: JSON.stringify(data) },
      "/bff/cost-centers",
    ),
  update: async (id: string, data: {
    expected_version: number;
    name: string;
    parent_id: string | null;
    is_group: boolean;
    status: "ACTIVE" | "INACTIVE";
  }): Promise<RustManagedCostCenter> =>
    mutate<RustManagedCostCenter>(
      `/bff/cost-centers/${encodeURIComponent(id)}`,
      { method: "PUT", body: JSON.stringify(data) },
      "/bff/cost-centers",
    ),
  archive: async (id: string, expectedVersion: number): Promise<void> =>
    mutate<void>(
      `/bff/cost-centers/${encodeURIComponent(id)}/archive`,
      { method: "POST", body: JSON.stringify({ expected_version: expectedVersion }) },
      "/bff/cost-centers",
    ),
};

export interface RustBudgetWarning {
  budget_id: string;
  currency: string;
  budget_version: number;
  budget_amount_minor: number;
  actual_before_minor: number;
  expense_amount_minor: number;
  projected_total_minor: number;
  over_budget_minor: number;
}

export interface RustProjectExpense {
  id: string;
  expense_no: string;
  expense_date: string;
  expense_account_id: string;
  amount_minor: number;
  currency: string;
  project_id: string | null;
  cost_center_id: string | null;
  description: string;
  status: string;
  budget_warnings?: RustBudgetWarning[];
}

export interface RustBudgetVarianceLine {
  budget_id: string;
  version_no: number;
  period_start: string;
  period_end: string;
  currency: string;
  account_id: string;
  cost_center_id: string | null;
  control_action: string;
  budget_amount_minor: number;
  actual_minor: number;
  remaining_minor: number;
  variance_minor: number;
}

export interface RustProject {
  id: string;
  company_id: string;
  code: string;
  name: string;
  client_id: string | null;
  status: "PLANNED" | "ACTIVE" | "SUSPENDED" | "COMPLETED" | "CLOSED" | "CANCELLED" | string;
  start_date: string | null;
  end_date: string | null;
  manager_id: string | null;
  contract_value_minor: number;
  currency: string;
  default_cost_center_id: string | null;
  description: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface RustProjectMember {
  project_id: string;
  user_id: string;
  full_name: string;
  email: string;
  user_status: string;
  role: "MANAGER" | "ENGINEER" | "FINANCE" | "VIEWER" | string;
  created_at: string;
}

export const projectsApi = {
  list: async (params?: { status?: string; search?: string }): Promise<RustProject[]> => {
    const query = new URLSearchParams();
    if (params?.status) query.set("status", params.status);
    if (params?.search?.trim()) query.set("search", params.search.trim());
    const suffix = query.toString();
    return request<RustProject[]>(`/bff/projects${suffix ? `?${suffix}` : ""}`);
  },
  create: async (data: {
    code?: string;
    name: string;
    status?: string;
    start_date?: string | null;
    end_date?: string | null;
    manager_id?: string | null;
    contract_value_minor?: number;
    currency?: string;
    default_cost_center_id?: string | null;
    description?: string | null;
  }): Promise<RustProject> => mutate<RustProject>(
    "/bff/projects",
    { method: "POST", body: JSON.stringify(data) },
    "/bff/projects",
  ),
  update: async (id: string, data: {
    name?: string;
    status?: string;
    start_date?: string | null;
    end_date?: string | null;
    manager_id?: string | null;
    contract_value_minor?: number;
    default_cost_center_id?: string | null;
    description?: string | null;
  }): Promise<RustProject> => mutate<RustProject>(
    `/bff/projects/${encodeURIComponent(id)}`,
    { method: "PATCH", body: JSON.stringify(data) },
    "/bff/projects",
  ),
  listMembers: async (projectId: string): Promise<RustProjectMember[]> =>
    request<RustProjectMember[]>(`/bff/projects/${encodeURIComponent(projectId)}/members`),
  upsertMember: async (projectId: string, data: { user_id: string; role: RustProjectMember["role"] }): Promise<RustProjectMember> =>
    mutate<RustProjectMember>(
      `/bff/projects/${encodeURIComponent(projectId)}/members`,
      { method: "PUT", body: JSON.stringify(data) },
      `/bff/projects/${encodeURIComponent(projectId)}/members`,
    ),
  removeMember: async (projectId: string, userId: string): Promise<void> =>
    mutate<void>(
      `/bff/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
      { method: "DELETE" },
      `/bff/projects/${encodeURIComponent(projectId)}/members`,
    ),
};

export const projectExpensesApi = {
  listAccounts: async (): Promise<RustAccountOption[]> =>
    request<RustAccountOption[]>("/bff/accounts"),
  listCostCenters: async (): Promise<RustCostCenterOption[]> =>
    request<RustCostCenterOption[]>("/bff/cost-centers"),
  create: async (data: {
    expense_date: string;
    account_id: string;
    amount_minor: number;
    currency: string;
    project_id: string;
    cost_center_id?: string;
    description: string;
  }): Promise<RustProjectExpense> =>
    mutate<RustProjectExpense>(
      "/bff/expenses",
      { method: "POST", body: JSON.stringify(data) },
      "/bff/expenses",
    ),
  budgetVariance: async (projectId: string): Promise<RustBudgetVarianceLine[]> =>
    request<RustBudgetVarianceLine[]>(`/bff/projects/${encodeURIComponent(projectId)}/budget-variance`),
};

// ─── Auth API ────────────────────────────────────────────────────────────────

export const authApi = {
  register: async (data: { email: string; name: string; password: string }): Promise<ApiResponse<AuthResponse>> => {
    const result = await request<ApiResponse<AuthResponse>>("/auth/register", {
      method: "POST",
      body: JSON.stringify(data),
    });
    if (result.data?.token) {
      setToken(result.data.token);
    }
    sessionGeneration += 1;
    sessionExpiredNotified = false;
    return result;
  },

  login: async (data: { email: string; password: string; company_code?: string }): Promise<ApiResponse<AuthResponse>> => {
    const result = await request<ApiResponse<AuthResponse>>("/auth/login", {
      method: "POST",
      body: JSON.stringify(data),
    });
    if (result.data?.token) {
      setToken(result.data.token);
    } else {
      clearToken();
    }
    sessionGeneration += 1;
    sessionExpiredNotified = false;
    return result;
  },

  me: async (
    options: { skipRefresh?: boolean } = {},
  ): Promise<ApiResponse<{ user: User; permissions: Record<string, boolean> }>> => {
    // Session restoration uses the same coordinated refresh path as other API calls.
    return request<ApiResponse<{ user: User; permissions: Record<string, boolean> }>>(
      "/auth/me",
      {},
      options,
    );
  },

  refresh: async (): Promise<{ user_id: string; company_id: string }> => {
    // Session restoration and ordinary API requests must share the same
    // single-flight rotation. A direct route request can race an automatic
    // 401 refresh and invalidate the newly rotated refresh cookie.
    const result = await refreshSession();
    if (!result.ok) {
      if (result.reason === "expired") {
        clearToken();
        notifySessionExpired();
      }
      throw new ApiError("Unauthorized", 401);
    }
    return {
      user_id: result.user_id ?? "",
      company_id: result.company_id ?? "",
    };
  },

  logout: async (): Promise<void> => {
    try {
      await request<void>("/bff/auth/logout", { method: "POST" });
    } finally {
      clearToken();
      sessionGeneration += 1;
    }
  },
};

// ─── Expenses API ────────────────────────────────────────────────────────────

export const expensesApi = {
  getAll: async (
    params?: ExpenseFilters & {
      page?: number;
      pageSize?: number;
      sortBy?: string;
      sortOrder?: string;
    },
    signal?: AbortSignal
  ): Promise<ApiResponse<PaginatedResponse<Expense>>> => {
    const searchParams = new URLSearchParams();
    if (params) {
      if (params.search) searchParams.set("search", params.search);
      if (params.searchField) searchParams.set("searchField", params.searchField);
      if (params.categories?.length) {
        params.categories.forEach((c) => searchParams.append("category", c));
      }
      if (params.paymentMethods?.length) {
        params.paymentMethods.forEach((pm) => searchParams.append("paymentMethod", pm));
      }
      if (params.dateFrom) searchParams.set("dateFrom", params.dateFrom);
      if (params.dateTo) searchParams.set("dateTo", params.dateTo);
      if (params.amountMin !== undefined) searchParams.set("amountMin", String(params.amountMin));
      if (params.amountMax !== undefined) searchParams.set("amountMax", String(params.amountMax));
      if (params.paidBy) searchParams.set("paidBy", params.paidBy);
      if (params.paidTo) searchParams.set("paidTo", params.paidTo);
      if (params.paidById) searchParams.set("paidById", params.paidById);
      if (params.paidToId) searchParams.set("paidToId", params.paidToId);
      if (params.tags) searchParams.set("tags", params.tags);
      if (params.page) searchParams.set("page", String(params.page));
      if (params.pageSize) searchParams.set("pageSize", String(params.pageSize));
      if (params.sortBy) searchParams.set("sortBy", params.sortBy);
      if (params.sortOrder) searchParams.set("sortOrder", params.sortOrder);
    }
    const qs = searchParams.toString();
    const url = `/expenses${qs ? `?${qs}` : ""}`;
    return request<ApiResponse<PaginatedResponse<Expense>>>(url, { signal });
  },

  getById: async (id: string): Promise<ApiResponse<Expense>> => {
    return request<ApiResponse<Expense>>(`/expenses/${id}`);
  },

  create: async (data: ExpenseFormData): Promise<ApiResponse<Expense>> => {
    return mutate<ApiResponse<Expense>>("/expenses", {
      method: "POST",
      body: JSON.stringify(data),
    }, "/expenses");
  },

  update: async (id: string, data: Partial<ExpenseFormData>): Promise<ApiResponse<Expense>> => {
    return mutate<ApiResponse<Expense>>(`/expenses/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }, "/expenses");
  },

  delete: async (id: string): Promise<ApiResponse<void>> => {
    return mutate<ApiResponse<void>>(`/expenses/${id}`, {
      method: "DELETE",
    }, "/expenses");
  },

  bulkDelete: async (ids: string[]): Promise<ApiResponse<void>> => {
    return mutate<ApiResponse<void>>("/expenses/bulk-delete", {
      method: "POST",
      body: JSON.stringify({ ids }),
    }, "/expenses");
  },

  bulkCreate: async (records: BulkExpenseRecord[]): Promise<ApiResponse<{ created: number; records: Expense[] }>> => {
    return mutate<ApiResponse<{ created: number; records: Expense[] }>>("/expenses/bulk", {
      method: "POST",
      body: JSON.stringify({ records }),
    }, "/expenses");
  },

  getDashboard: async (): Promise<ApiResponse<DashboardStats>> => {
    return request<ApiResponse<DashboardStats>>("/expenses/dashboard");
  },

  uploadAttachment: async (file: File): Promise<ApiResponse<{ url: string }>> => {
    const formData = new FormData();
    formData.append("file", file);
    const result = await upload<ApiResponse<{ url: string }>>("/expenses/upload", formData);
    invalidateCache("/expenses");
    return result;
  },
};

// ─── Employees API ────────────────────────────────────────────────────────────

export const employeesApi = {
  list: async (params?: {
    status?: string;
    lite?: boolean;
  }): Promise<ApiResponse<EmployeeListItem[]>> => {
    const searchParams = new URLSearchParams();
    if (params?.status) searchParams.set("status", params.status);
    if (params?.lite) searchParams.set("lite", "1");
    const qs = searchParams.toString();
    return request<ApiResponse<EmployeeListItem[]>>(`/employees/list${qs ? `?${qs}` : ""}`);
  },
};

// ─── Cash Advance / Wallet API ───────────────────────────────────────────────

export const cashAdvanceApi = {
  createTransaction: async (data: CashTransactionFormData): Promise<ApiResponse<CashTransaction>> => {
    return mutate<ApiResponse<CashTransaction>>("/cash-transactions", {
      method: "POST",
      body: JSON.stringify(data),
    }, "/cash-transactions");
  },

  getTransactions: async (params?: { employeeId?: string; type?: string }): Promise<ApiResponse<CashTransaction[]>> => {
    const searchParams = new URLSearchParams();
    if (params?.employeeId) searchParams.set("employeeId", params.employeeId);
    if (params?.type) searchParams.set("type", params.type);
    const qs = searchParams.toString();
    return request<ApiResponse<CashTransaction[]>>(`/cash-transactions${qs ? `?${qs}` : ""}`);
  },

  deleteTransaction: async (id: string): Promise<ApiResponse<void>> => {
    return mutate<ApiResponse<void>>(`/cash-transactions/${id}`, { method: "DELETE" }, "/cash-transactions");
  },

  updateTransaction: async (
    id: string,
    data: {
      amount?: number;
      note?: string | null;
      referenceNumber?: string | null;
      dueDate?: string | null;
      paymentMethod?: string | null;
      walletId?: string | null;
    }
  ): Promise<ApiResponse<CashTransaction>> => {
    return mutate<ApiResponse<CashTransaction>>(
      `/cash-transactions/${id}`,
      { method: "PATCH", body: JSON.stringify(data) },
      "/cash-transactions"
    );
  },

  createTransfer: async (data: TransferFormData): Promise<ApiResponse<Transfer>> => {
    return mutate<ApiResponse<Transfer>>("/employee-wallet/transfer", {
      method: "POST",
      body: JSON.stringify(data),
    }, "/employee-wallet");
  },

  transferToWallet: async (data: {
    employeeId: string;
    walletId: string;
    amount: number;
    note?: string;
    force?: boolean;
  }): Promise<ApiResponse<CashTransaction>> => {
    return mutate<ApiResponse<CashTransaction>>("/employee-wallet/transfer-to-wallet", {
      method: "POST",
      body: JSON.stringify(data),
    }, "/employee-wallet");
  },

  getEmployeeWallets: async (): Promise<ApiResponse<EmployeeCashAccount[]>> => {
    return request<ApiResponse<EmployeeCashAccount[]>>("/employee-wallet");
  },

  getEmployeeWallet: async (
    employeeId: string,
    params?: { dateFrom?: string; dateTo?: string; page?: number; pageSize?: number; type?: string; search?: string }
  ): Promise<ApiResponse<{ account: EmployeeCashAccount | null; ledger: LedgerEntry[]; total?: number; page?: number; pageSize?: number; summary?: { totalAdvances: number; totalExpenseSpend: number; totalReturns: number; transfersIn: number; transfersOut: number } }>> => {
    const searchParams = new URLSearchParams({ employeeId });
    if (params?.dateFrom) searchParams.set("dateFrom", params.dateFrom);
    if (params?.dateTo) searchParams.set("dateTo", params.dateTo);
    if (params?.page) searchParams.set("page", String(params.page));
    if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));
    if (params?.type && params.type !== "ALL") searchParams.set("type", params.type);
    if (params?.search) searchParams.set("search", params.search);
    return request<ApiResponse<{ account: EmployeeCashAccount | null; ledger: LedgerEntry[]; total?: number; page?: number; pageSize?: number }>>(`/employee-wallet?${searchParams.toString()}`);
  },

  getEmployeeLedger: async (
    employeeId: string,
    params?: { dateFrom?: string; dateTo?: string; page?: number; pageSize?: number; type?: string; search?: string }
  ): Promise<ApiResponse<{ ledger: LedgerEntry[]; total: number; page: number; pageSize: number }>> => {
    const searchParams = new URLSearchParams();
    if (params?.dateFrom) searchParams.set("dateFrom", params.dateFrom);
    if (params?.dateTo) searchParams.set("dateTo", params.dateTo);
    if (params?.page) searchParams.set("page", String(params.page));
    if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));
    if (params?.type && params.type !== "ALL") searchParams.set("type", params.type);
    if (params?.search) searchParams.set("search", params.search);
    const query = searchParams.toString();
    return request<ApiResponse<{ ledger: LedgerEntry[]; total: number; page: number; pageSize: number }>>(
      `/employee-wallet/ledger/${employeeId}${query ? `?${query}` : ""}`
    );
  },

  getTransfers: async (): Promise<ApiResponse<Transfer[]>> => {
    return request<ApiResponse<Transfer[]>>("/employee-wallet/transfer");
  },
};

// ─── Attendance API ─────────────────────────────────────────────────────────

export const attendanceApi = {
  getAll: async (params?: AttendanceFilters): Promise<ApiResponse<{ data: AttendanceRecord[]; total: number }>> => {
    const searchParams = new URLSearchParams();
    if (params) {
      if (params.employeeId) searchParams.set("employeeId", params.employeeId);
      if (params.search) searchParams.set("search", params.search);
      if (params.dateFrom) searchParams.set("dateFrom", params.dateFrom);
      if (params.dateTo) searchParams.set("dateTo", params.dateTo);
      if (params.status) searchParams.set("status", params.status);
      if (params.page) searchParams.set("page", String(params.page));
      if (params.pageSize) searchParams.set("pageSize", String(params.pageSize));
    }
    const qs = searchParams.toString();
    return request<ApiResponse<{ data: AttendanceRecord[]; total: number }>>(`/attendance${qs ? `?${qs}` : ""}`);
  },

  create: async (data: {
    employeeId: string;
    date: string;
    status: string;
    notes?: string | null;
    overtimeHours?: number | null;
    checkInTime?: string | null;
    checkOutTime?: string | null;
  }): Promise<ApiResponse<AttendanceRecord>> => {
    return mutate<ApiResponse<AttendanceRecord>>("/attendance", {
      method: "POST",
      body: JSON.stringify(data),
    }, "/attendance");
  },

  getDay: async (date: string): Promise<ApiResponse<AttendanceDayResponse>> => {
    const searchParams = new URLSearchParams({ date });
    return request<ApiResponse<AttendanceDayResponse>>(`/attendance/day?${searchParams.toString()}`);
  },

  update: async (
    id: string,
    data: {
      status?: string;
      notes?: string | null;
      overtimeHours?: number | null;
      checkInTime?: string | null;
      checkOutTime?: string | null;
    }
  ): Promise<ApiResponse<AttendanceRecord>> => {
    return mutate<ApiResponse<AttendanceRecord>>(`/attendance/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }, "/attendance");
  },

  delete: async (id: string): Promise<ApiResponse<void>> => {
    return mutate<ApiResponse<void>>(`/attendance/${id}`, {
      method: "DELETE",
    }, "/attendance");
  },

  getSummary: async (params: { employeeId: string; dateFrom?: string; dateTo?: string }): Promise<ApiResponse<AttendanceSummary>> => {
    const searchParams = new URLSearchParams({ employeeId: params.employeeId });
    if (params.dateFrom) searchParams.set("dateFrom", params.dateFrom);
    if (params.dateTo) searchParams.set("dateTo", params.dateTo);
    return request<ApiResponse<AttendanceSummary>>(`/attendance/summary?${searchParams.toString()}`);
  },

  bulkCreate: async (data: AttendanceBulkEntry[]): Promise<ApiResponse<AttendanceBulkResult>> => {
    return mutate<ApiResponse<AttendanceBulkResult>>("/attendance/bulk", {
      method: "POST",
      body: JSON.stringify({ records: data }),
    }, "/attendance");
  },
};

// ─── Approvals API ─────────────────────────────────────────────────────────

export const approvalsApi = {
  getAll: async (params?: { status?: ApprovalStatus; entity?: string; page?: number; pageSize?: number }): Promise<ApiResponse<ApprovalsResponse>> => {
    const searchParams = new URLSearchParams();
    if (params?.status) searchParams.set("status", params.status);
    if (params?.entity) searchParams.set("entity", params.entity);
    if (params?.page) searchParams.set("page", String(params.page));
    if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));
    const qs = searchParams.toString();
    return request<ApiResponse<ApprovalsResponse>>(`/approvals${qs ? `?${qs}` : ""}`);
  },

  approve: async (entity: string, id: string, note?: string): Promise<ApiResponse<unknown>> => {
    return mutate<ApiResponse<unknown>>(`/approvals/${entity}/${id}`, {
      method: "POST",
      body: JSON.stringify({ action: "approve", note }),
    }, "/approvals");
  },

  approveMany: async (items: { entity: string; id: string }[]): Promise<ApiResponse<{ approved: number; skipped: number; errors: string[] }>> => {
    return mutate<ApiResponse<{ approved: number; skipped: number; errors: string[] }>>(`/approvals/bulk`, {
      method: "POST",
      body: JSON.stringify({ items }),
    }, "/approvals");
  },

  reject: async (entity: string, id: string, note?: string): Promise<ApiResponse<unknown>> => {
    return mutate<ApiResponse<unknown>>(`/approvals/${entity}/${id}`, {
      method: "POST",
      body: JSON.stringify({ action: "reject", note }),
    }, "/approvals");
  },
};

// ─── Record Access API ─────────────────────────────────────────────────────

export const accessApi = {
  getGrants: async (entity: string, entityId: string): Promise<ApiResponse<RecordAccessGrant[]>> => {
    const searchParams = new URLSearchParams({ entity, entityId });
    return request<ApiResponse<RecordAccessGrant[]>>(`/access?${searchParams.toString()}`);
  },

  grant: async (data: { entity: string; entityId: string; userId: string; accessType: "view" | "edit" }): Promise<ApiResponse<RecordAccessGrant>> => {
    return mutate<ApiResponse<RecordAccessGrant>>("/access", {
      method: "POST",
      body: JSON.stringify(data),
    }, "/access");
  },

  revoke: async (id: string): Promise<ApiResponse<void>> => {
    return mutate<ApiResponse<void>>(`/access/${id}`, {
      method: "DELETE",
    }, "/access");
  },
};

export { getToken, setToken, clearToken };
