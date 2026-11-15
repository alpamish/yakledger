import { create } from "zustand";
import type {
  Contractor,
  ContractorFormData,
  ContractorFilters,
  ContractorDashboardStats,
  Timesheet,
  TimesheetFormData,
  TimesheetFilters,
  FuelUsage,
  FuelUsageFormData,
  FuelUsageFilters,
  Machinery,
  InlineMachineryEntry,
} from "@/types/contractor";
import { contractorsApi, timesheetsApi, fuelUsageApi, machineryApi } from "@/services/contractor-api";

interface ContractorStore {
  // Contractor state
  contractors: Contractor[];
  selectedContractorIds: Set<string>;
  filters: ContractorFilters;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  sorting: { sortBy: string; sortOrder: "asc" | "desc" };

  // UI state
  isFormOpen: boolean;
  editingContractor: Contractor | null;
  isLoading: boolean;

  // Dashboard
  dashboardStats: ContractorDashboardStats | null;

  // Profile
  selectedContractor: Contractor | null;
  // Tracks which contractor id the profile's timesheet/fuel data was loaded
  // for, so tab data is fetched lazily (and only once) per profile visit.
  // `profileDataLoadingFor` guards against concurrent duplicate loads; the
  // "loaded" flag is only set after both requests resolve.
  profileDataLoadedFor: string | null;
  profileDataLoadingFor: string | null;

  // Contractor list for dropdowns
  contractorList: Pick<Contractor, "id" | "contractorName" | "fatherName" | "contractorType" | "status">[];

  // Machinery list for dropdowns
  machineryList: Pick<Machinery, "id" | "machineryName" | "machineryType" | "plateNumber" | "status">[];

  // Error state
  error: string | null;

  // Sub-store states for profile tabs
  timesheets: Timesheet[];
  timesheetPagination: { page: number; pageSize: number; total: number; totalPages: number };
  fuelUsages: FuelUsage[];
  fuelUsagePagination: { page: number; pageSize: number; total: number; totalPages: number };

  // Contractor actions
  fetchContractors: () => Promise<void>;
  createContractor: (data: ContractorFormData) => Promise<void>;
  updateContractor: (id: string, data: Partial<ContractorFormData>) => Promise<void>;
  deleteContractor: (id: string) => Promise<void>;
  bulkAction: (action: "delete" | "activate" | "suspend") => Promise<void>;

  // Selection actions
  toggleSelectContractor: (id: string) => void;
  selectAllContractors: () => void;
  clearSelection: () => void;

  // Filter actions
  setFilters: (filters: Partial<ContractorFilters>) => void;
  resetFilters: () => void;

  // Pagination actions
  setPage: (page: number) => void;
  setPageSize: (pageSize: number) => void;

  // Sort actions
  setSorting: (sortBy: string, sortOrder: "asc" | "desc") => void;

  // UI actions
  openForm: (contractor?: Contractor) => void;
  closeForm: () => void;

  // Dashboard
  fetchDashboard: () => Promise<void>;

  // Profile
  fetchContractorProfile: (id: string) => Promise<void>;
  ensureProfileData: (id: string) => Promise<void>;
  clearSelectedContractor: () => void;


  // Contractor list for dropdowns
  fetchContractorList: () => Promise<void>;

  // Machinery list for dropdowns
  fetchMachineryList: () => Promise<void>;

  // Clear error
  clearError: () => void;

  // Sub-store actions for profile tabs
  fetchTimesheets: (contractorId: string, params?: TimesheetFilters & { page?: number; pageSize?: number }) => Promise<void>;
  fetchFuelUsages: (contractorId: string, params?: FuelUsageFilters & { page?: number; pageSize?: number }) => Promise<void>;
}

const DEFAULT_FILTERS: ContractorFilters = {};
const DEFAULT_PAGINATION = { page: 1, pageSize: 10, total: 0, totalPages: 0 };
const DEFAULT_SORTING = { sortBy: "createdAt", sortOrder: "desc" as const };

export const useContractorStore = create<ContractorStore>((set, get) => ({
  // ─── Contractor state ───────────────────────────────────────────
  contractors: [],
  selectedContractorIds: new Set<string>(),
  filters: { ...DEFAULT_FILTERS },
  pagination: { ...DEFAULT_PAGINATION },
  sorting: { ...DEFAULT_SORTING },

  // ─── UI state ──────────────────────────────────────────────────
  isFormOpen: false,
  editingContractor: null,
  isLoading: false,

  // ─── Dashboard ─────────────────────────────────────────────────
  dashboardStats: null,

  // ─── Profile ───────────────────────────────────────────────────
  selectedContractor: null,
  profileDataLoadedFor: null,
  profileDataLoadingFor: null,

  // ─── Contractor list for dropdowns ──────────────────────────────
  contractorList: [],

  // ─── Machinery list for dropdowns ───────────────────────────────
  machineryList: [],

  // ─── Error state ───────────────────────────────────────────────
  error: null,

  // ─── Sub-store states for profile tabs ─────────────────────────
  timesheets: [],
  timesheetPagination: { ...DEFAULT_PAGINATION },
  fuelUsages: [],
  fuelUsagePagination: { ...DEFAULT_PAGINATION },

  // ─── Contractor actions ────────────────────────────────────────

  fetchContractors: async () => {
    set({ isLoading: true, error: null });
    try {
      const { filters, pagination, sorting } = get();
      const response = await contractorsApi.getAll({
        ...filters,
        page: pagination.page,
        pageSize: pagination.pageSize,
        sortBy: sorting.sortBy,
        sortOrder: sorting.sortOrder,
      });
      if (response.data) {
        set({
          contractors: response.data.data,
          pagination: {
            page: response.data.page,
            pageSize: response.data.pageSize,
            total: response.data.total,
            totalPages: response.data.totalPages,
          },
          isLoading: false,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to fetch contractors";
      set({ isLoading: false, error: message });
    }
  },

  createContractor: async (data: ContractorFormData) => {
    set({ isLoading: true, error: null });
    try {
      await contractorsApi.create(data);
      set({ isLoading: false, isFormOpen: false, editingContractor: null });
      await Promise.all([get().fetchContractors(), get().fetchContractorList()]);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to create contractor";
      set({ isLoading: false, error: message });
      throw err;
    }
  },

  updateContractor: async (id: string, data: Partial<ContractorFormData>) => {
    set({ isLoading: true, error: null });
    try {
      const response = await contractorsApi.update(id, data);
      const updated = response.data;
      // Patch the affected rows in place instead of refetching the whole list
      // after every edit. Server-side filters/sorts are re-applied on the next
      // natural fetch (filter change, pagination, live refresh).
      set((state) => ({
        isLoading: false,
        isFormOpen: false,
        editingContractor: null,
        contractors: updated
          ? state.contractors.map((c) => (c.id === id ? { ...c, ...updated } : c))
          : state.contractors,
        selectedContractor:
          state.selectedContractor?.id === id && updated
            ? { ...state.selectedContractor, ...updated }
            : state.selectedContractor,
      }));
      void get().fetchContractorList();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to update contractor";
      set({ isLoading: false, error: message });
      throw err;
    }
  },

  deleteContractor: async (id: string) => {
    set({ isLoading: true, error: null });
    try {
      await contractorsApi.delete(id);
      const newSelected = new Set(get().selectedContractorIds);
      newSelected.delete(id);
      // Remove the row in place and adjust the local total — no full refetch.
      set((state) => ({
        isLoading: false,
        selectedContractorIds: newSelected,
        contractors: state.contractors.filter((c) => c.id !== id),
        pagination: {
          ...state.pagination,
          total: Math.max(0, state.pagination.total - 1),
        },
        selectedContractor: state.selectedContractor?.id === id ? null : state.selectedContractor,
      }));
      // If the current page emptied out, step back a page and refetch.
      if (get().contractors.length === 0 && get().pagination.page > 1) {
        set({ pagination: { ...get().pagination, page: get().pagination.page - 1 } });
        await get().fetchContractors();
      }
      void get().fetchContractorList();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to delete contractor";
      set({ isLoading: false, error: message });
    }
  },

  bulkAction: async (action: "delete" | "activate" | "suspend") => {
    const { selectedContractorIds } = get();
    if (selectedContractorIds.size === 0) return;

    set({ isLoading: true, error: null });
    try {
      await contractorsApi.bulkAction(Array.from(selectedContractorIds), action);
      set({ isLoading: false, selectedContractorIds: new Set<string>() });
      await Promise.all([get().fetchContractors(), get().fetchContractorList()]);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to perform bulk action";
      set({ isLoading: false, error: message });
    }
  },

  // ─── Selection actions ─────────────────────────────────────────

  toggleSelectContractor: (id: string) => {
    const newSelected = new Set(get().selectedContractorIds);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    set({ selectedContractorIds: newSelected });
  },

  selectAllContractors: () => {
    const allIds = get().contractors.map((c) => c.id);
    set({ selectedContractorIds: new Set(allIds) });
  },

  clearSelection: () => {
    set({ selectedContractorIds: new Set<string>() });
  },

  // ─── Filter actions ────────────────────────────────────────────

  setFilters: (filters: Partial<ContractorFilters>) => {
    set({
      filters: { ...get().filters, ...filters },
      pagination: { ...get().pagination, page: 1 },
    });
  },

  resetFilters: () => {
    set({
      filters: { ...DEFAULT_FILTERS },
      pagination: { ...DEFAULT_PAGINATION },
    });
  },

  // ─── Pagination actions ────────────────────────────────────────

  setPage: (page: number) => {
    set({ pagination: { ...get().pagination, page } });
  },

  setPageSize: (pageSize: number) => {
    set({ pagination: { ...get().pagination, pageSize, page: 1 } });
  },

  // ─── Sort actions ──────────────────────────────────────────────

  setSorting: (sortBy: string, sortOrder: "asc" | "desc") => {
    set({
      sorting: { sortBy, sortOrder },
      pagination: { ...get().pagination, page: 1 },
    });
  },

  // ─── UI actions ────────────────────────────────────────────────

  openForm: (contractor?: Contractor) => {
    set({ isFormOpen: true, editingContractor: contractor ?? null });
  },

  closeForm: () => {
    set({ isFormOpen: false, editingContractor: null });
  },

  // ─── Dashboard ─────────────────────────────────────────────────

  fetchDashboard: async () => {
    set({ isLoading: true, error: null });
    try {
      const response = await contractorsApi.getDashboard();
      if (response.data) {
        set({ dashboardStats: response.data, isLoading: false });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to fetch contractor dashboard";
      set({ isLoading: false, error: message });
    }
  },

  // ─── Profile ───────────────────────────────────────────────────

  // Fetch only the contractor itself — this is the fast path for opening a
  // profile. Timesheet/fuel tab data loads lazily via `ensureProfileData`.
  fetchContractorProfile: async (id: string) => {
    const previous = get().selectedContractor;
    if (previous && previous.id !== id) {
      // Switching contractors: drop the stale tab data immediately so no
      // other contractor's timesheets/fuel can be shown while loading.
      set({
        selectedContractor: null,
        profileDataLoadedFor: null,
        profileDataLoadingFor: null,
        timesheets: [],
        timesheetPagination: { ...DEFAULT_PAGINATION },
        fuelUsages: [],
        fuelUsagePagination: { ...DEFAULT_PAGINATION },
      });
    }
    set({ isLoading: true, error: null });
    try {
      const response = await contractorsApi.getById(id);
      if (response.data) {
        set({ selectedContractor: response.data, isLoading: false });
      } else {
        set({ isLoading: false });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to fetch contractor profile";
      set({ isLoading: false, error: message });
    }
  },

  // Load the profile's timesheet + fuel data once per contractor visit.
  // Both requests run concurrently; a repeated call for the same id (loading
  // or loaded) is a no-op. The "loaded" flag is set only after success so
  // consumers can rely on it to know the data is actually present.
  ensureProfileData: async (id: string) => {
    const state = get();
    if (state.profileDataLoadedFor === id || state.profileDataLoadingFor === id) return;
    set({ profileDataLoadingFor: id });
    try {
      await Promise.all([
        get().fetchTimesheets(id, { pageSize: 100 }),
        get().fetchFuelUsages(id, { pageSize: 100 }),
      ]);
      set({ profileDataLoadedFor: id, profileDataLoadingFor: null });
    } catch (err) {
      // Allow a retry if either request failed.
      set({ profileDataLoadingFor: null });
      const message = err instanceof Error ? err.message : "Failed to fetch contractor profile data";
      set({ error: message });
    }
  },

  clearSelectedContractor: () => {
    set({
      selectedContractor: null,
      profileDataLoadedFor: null,
      profileDataLoadingFor: null,
      timesheets: [],
      timesheetPagination: { ...DEFAULT_PAGINATION },
      fuelUsages: [],
      fuelUsagePagination: { ...DEFAULT_PAGINATION },
    });
  },

  // ─── Contractor list for dropdowns ─────────────────────────────

  fetchContractorList: async () => {
    try {
      const response = await contractorsApi.getList("ACTIVE");
      if (response.data) {
        set({ contractorList: response.data });
      }
    } catch {
      // Silently fail for dropdown list
    }
  },

  // ─── Machinery list for dropdowns ──────────────────────────────

  fetchMachineryList: async () => {
    try {
      const response = await machineryApi.getList("OPERATIONAL");
      if (response.data) {
        set({ machineryList: response.data });
      }
    } catch {
      // Silently fail for dropdown list
    }
  },

  // ─── Clear error ───────────────────────────────────────────────

  clearError: () => {
    set({ error: null });
  },

  // ─── Sub-store actions for profile tabs ────────────────────────

  fetchTimesheets: async (contractorId: string, params?: TimesheetFilters & { page?: number; pageSize?: number }) => {
    try {
      const response = await timesheetsApi.getAll({
        contractorId,
        ...params,
      });
      if (response.data) {
        set({
          timesheets: response.data.data,
          timesheetPagination: {
            page: response.data.page,
            pageSize: response.data.pageSize,
            total: response.data.total,
            totalPages: response.data.totalPages,
          },
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to fetch timesheets";
      set({ error: message });
    }
  },

  fetchFuelUsages: async (contractorId: string, params?: FuelUsageFilters & { page?: number; pageSize?: number }) => {
    try {
      const response = await fuelUsageApi.getAll({
        contractorId,
        ...params,
      });
      if (response.data) {
        set({
          fuelUsages: response.data.data,
          fuelUsagePagination: {
            page: response.data.page,
            pageSize: response.data.pageSize,
            total: response.data.total,
            totalPages: response.data.totalPages,
          },
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to fetch fuel usages";
      set({ error: message });
    }
  },
}));
