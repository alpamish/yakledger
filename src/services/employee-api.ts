import type {
  ApiResponse,
  PaginatedResponse,
} from "@/types/expense";
import type {
  Employee,
  EmployeeFormData,
  EmployeeFilters,
  EmployeeDashboardStats,
  EmployeeFinancialSummaryResponse,
} from "@/types/employee";
import type { EmployeeStatement } from "@/types/statement";
import { getToken, ApiError } from "./api";

const API_BASE = "/api";

// Base request helper (reuse pattern from main api.ts)
async function request<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getToken();

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const response = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers,
  });

  if (response.status === 401) {
    if (token && typeof window !== "undefined") {
      window.location.href = "/";
    }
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
      // ignore
    }
    throw new ApiError(message, response.status);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const data = await response.json();
  return data as T;
}

// ─── Employees API ────────────────────────────────────────────────────────

export const employeesApi = {
  getAll: async (
    params?: EmployeeFilters & {
      page?: number;
      pageSize?: number;
      sortBy?: string;
      sortOrder?: string;
    }
  ): Promise<ApiResponse<PaginatedResponse<Employee>>> => {
    const searchParams = new URLSearchParams();

    if (params) {
      if (params.search) searchParams.set("search", params.search);
      if (params.searchField) searchParams.set("searchField", params.searchField);
      if (params.departments?.length) {
        searchParams.set("departments", params.departments.join(","));
      }
      if (params.statuses?.length) {
        searchParams.set("statuses", params.statuses.join(","));
      }
      if (params.employmentTypes?.length) {
        searchParams.set("employmentTypes", params.employmentTypes.join(","));
      }
      if (params.page) searchParams.set("page", String(params.page));
      if (params.pageSize) searchParams.set("pageSize", String(params.pageSize));
      if (params.sortBy) searchParams.set("sortBy", params.sortBy);
      if (params.sortOrder) searchParams.set("sortOrder", params.sortOrder);
    }

    const qs = searchParams.toString();
    const endpoint = `/employees${qs ? `?${qs}` : ""}`;

    return request<ApiResponse<PaginatedResponse<Employee>>>(endpoint);
  },

  getById: async (id: string): Promise<ApiResponse<Employee>> => {
    return request<ApiResponse<Employee>>(`/employees/${id}`);
  },

  create: async (data: EmployeeFormData): Promise<ApiResponse<Employee>> => {
    return request<ApiResponse<Employee>>("/employees", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  update: async (
    id: string,
    data: Partial<EmployeeFormData>
  ): Promise<ApiResponse<Employee>> => {
    return request<ApiResponse<Employee>>(`/employees/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },

  delete: async (id: string): Promise<ApiResponse<void>> => {
    return request<ApiResponse<void>>(`/employees/${id}`, {
      method: "DELETE",
    });
  },

  bulkAction: async (
    ids: string[],
    action: "delete" | "activate" | "deactivate"
  ): Promise<ApiResponse<{ affected: number }>> => {
    return request<ApiResponse<{ affected: number }>>("/employees/bulk-action", {
      method: "POST",
      body: JSON.stringify({ ids, action }),
    });
  },

  getDashboard: async (): Promise<ApiResponse<EmployeeDashboardStats>> => {
    return request<ApiResponse<EmployeeDashboardStats>>("/employees/dashboard");
  },

  getList: async (
    status?: string
  ): Promise<ApiResponse<Employee[]>> => {
    const qs = status ? `?status=${status}` : "";
    return request<ApiResponse<Employee[]>>(
      `/employees/list${qs}`
    );
  },

  financialSummary: async (
    ids: string[]
  ): Promise<ApiResponse<EmployeeFinancialSummaryResponse>> => {
    return request<ApiResponse<EmployeeFinancialSummaryResponse>>(
      "/employees/financial-summary",
      {
        method: "POST",
        body: JSON.stringify({ ids }),
      }
    );
  },

  // ─── HR sub-resources ───────────────────────────────────────────────────
  getSalaryHistory: async (
    id: string
  ): Promise<ApiResponse<{ history: any[]; current: any }>> =>
    request(`/employees/${id}/salary-history`),

  createSalaryChange: async (
    id: string,
    data: { amount: number; effectiveFrom: string; reason?: string; notes?: string; currency?: string }
  ): Promise<ApiResponse<any>> =>
    request(`/employees/${id}/salary-history`, {
      method: "POST",
      body: JSON.stringify(data),
    }),

  getContracts: async (id: string): Promise<ApiResponse<any[]>> =>
    request(`/employees/${id}/contracts`),

  createContract: async (id: string, data: any): Promise<ApiResponse<any>> =>
    request(`/employees/${id}/contracts`, {
      method: "POST",
      body: JSON.stringify(data),
    }),

  getDocuments: async (id: string): Promise<ApiResponse<any[]>> =>
    request(`/employees/${id}/documents`),

  createDocument: async (id: string, data: any): Promise<ApiResponse<any>> =>
    request(`/employees/${id}/documents`, {
      method: "POST",
      body: JSON.stringify(data),
    }),

  getLeaves: async (id: string): Promise<ApiResponse<any[]>> =>
    request(`/employees/${id}/leave`),

  createLeave: async (id: string, data: any): Promise<ApiResponse<any>> =>
    request(`/employees/${id}/leave`, {
      method: "POST",
      body: JSON.stringify(data),
    }),

  approveLeave: async (
    id: string,
    leaveId: string,
    status: "APPROVED" | "REJECTED",
    note?: string
  ): Promise<ApiResponse<any>> =>
    request(`/employees/${id}/leave/${leaveId}`, {
      method: "PATCH",
      body: JSON.stringify({ status, approvalNote: note }),
    }),

  getAssignments: async (id: string): Promise<ApiResponse<any[]>> =>
    request(`/employees/${id}/assignments`),

  createAssignment: async (id: string, data: any): Promise<ApiResponse<any>> =>
    request(`/employees/${id}/assignments`, {
      method: "POST",
      body: JSON.stringify(data),
    }),

  getPayroll: async (id: string): Promise<ApiResponse<any[]>> =>
    request(`/employees/${id}/payroll`),

  getFinancialSummary: async (id: string): Promise<ApiResponse<any>> =>
    request(`/employees/${id}/financial-summary`),

  getStatement: async (
    id: string,
    params?: { from?: string; to?: string }
  ): Promise<ApiResponse<EmployeeStatement>> => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request(`/employees/${id}/statement${suffix}`);
  },

  getAlerts: async (): Promise<ApiResponse<any>> => request(`/employees/alerts`),

  getAuditEvents: async (id: string): Promise<ApiResponse<any[]>> =>
    request(`/employees/${id}/audit`),

  getLeaveTypes: async (): Promise<ApiResponse<any[]>> => request(`/leave-types`),
};
