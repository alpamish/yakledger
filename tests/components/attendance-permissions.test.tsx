// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AttendancePanel } from "@/components/attendance/attendance-panel";
import { EmployeePage } from "@/components/employee/employee-page";

const access = vi.hoisted(() => ({
  permissions: new Set<string>(),
  canViewModules: new Set<string>(),
  canCreateModules: new Set<string>(),
  canEditModules: new Set<string>(),
  canDeleteModules: new Set<string>(),
}));

vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) =>
      permission === "reports:generatePdf" ? false : access.permissions.has(permission),
    canView: (module: string) => access.canViewModules.has(module),
    canCreate: (module: string) => access.canCreateModules.has(module),
    canEdit: (module: string) => access.canEditModules.has(module),
    canDelete: (module: string) => access.canDeleteModules.has(module),
  }),
}));

vi.mock("@/hooks/use-employee-store", () => ({
  useEmployeeStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      selectedEmployee: null,
      pagination: { total: 0 },
      filters: {},
      selectedEmployeeIds: new Set<string>(),
      openForm: vi.fn(),
      deleteEmployee: vi.fn(),
      bulkAction: vi.fn(),
      fetchEmployeeProfile: vi.fn(),
      clearSelectedEmployee: vi.fn(),
    }),
}));

vi.mock("@/services/api", () => ({
  ApiError: class ApiError extends Error {},
  attendanceApi: {
    getAll: vi.fn().mockResolvedValue({ success: true, data: { data: [] } }),
  },
  employeesApi: {
    list: vi.fn().mockResolvedValue({ success: true, data: [] }),
  },
}));

vi.mock("@/services/employee-api", () => ({
  employeesApi: {
    getAll: vi.fn().mockResolvedValue({ success: true, data: { data: [] } }),
  },
}));

vi.mock("@/services/settings-api", () => ({
  settingsApi: { get: vi.fn().mockResolvedValue({ success: true, data: {} }) },
}));

vi.mock("@/components/attendance/attendance-roster", () => ({
  AttendanceRoster: (props: { canManage: boolean }) => (
    <div data-testid="attendance-roster" data-can-manage={String(props.canManage)} />
  ),
}));
vi.mock("@/components/attendance/attendance-calendar", () => ({
  AttendanceCalendar: () => <div data-testid="attendance-calendar" />,
}));
vi.mock("@/components/attendance/attendance-day-editor", () => ({
  AttendanceDayEditor: (props: { canManage: boolean; canDelete: boolean }) => (
    <div
      data-testid="attendance-day-editor"
      data-can-manage={String(props.canManage)}
      data-can-delete={String(props.canDelete)}
    />
  ),
}));
vi.mock("@/components/attendance/attendance-records-tab", () => ({
  AttendanceRecordsTab: (props: { canManage: boolean; canDelete: boolean }) => (
    <div
      data-testid="attendance-records-tab"
      data-can-manage={String(props.canManage)}
      data-can-delete={String(props.canDelete)}
    />
  ),
}));

vi.mock("@/components/employee/employee-dashboard", () => ({
  EmployeeDashboard: () => <div data-testid="employee-dashboard" />,
}));
vi.mock("@/components/employee/employee-table", () => ({
  EmployeeTable: () => <div data-testid="employee-table" />,
}));
vi.mock("@/components/employee/employee-form", () => ({
  EmployeeForm: () => null,
}));
vi.mock("@/components/employee/employee-profile-view", () => ({
  EmployeeProfileView: () => <div data-testid="employee-profile" />,
}));
vi.mock("@/components/employee/employee-financial-summary", () => ({
  EmployeeFinancialSummary: () => null,
}));
vi.mock("@/components/employee/employee-statement", () => ({
  EmployeeStatementDialog: () => null,
}));
vi.mock("@/components/common/confirm-dialog", () => ({
  ConfirmDialog: () => null,
}));
vi.mock("@react-pdf/renderer", () => ({
  pdf: vi.fn(),
}));

vi.mock("@/components/ui/tabs", () => ({
  Tabs: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  TabsList: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  TabsTrigger: ({ children }: React.PropsWithChildren) => <button type="button">{children}</button>,
  TabsContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock("@/components/ui/card", () => ({
  Card: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  CardContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));
vi.mock("@/components/ui/skeleton", () => ({
  Skeleton: () => <div />,
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/components/ui/command", () => ({
  Command: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  CommandEmpty: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  CommandGroup: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  CommandInput: () => <input />,
  CommandItem: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  CommandList: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock("@/components/ui/popover", () => ({
  Popover: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  PopoverContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  PopoverTrigger: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock("lucide-react", () => ({
  CalendarDays: () => null,
  Check: () => null,
  ChevronRight: () => null,
  ChevronsUpDown: () => null,
  ClipboardCheck: () => null,
  Download: () => null,
  LayoutDashboard: () => null,
  List: () => null,
  Loader2: () => null,
  Plus: () => null,
  UserRound: () => null,
  Users: () => null,
}));

describe("Attendance UI permission gates", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    access.permissions.clear();
    access.canViewModules.clear();
    access.canCreateModules.clear();
    access.canEditModules.clear();
    access.canDeleteModules.clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render(element: React.ReactElement) {
    await act(async () => {
      root.render(element);
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  function rosterManageFlag() {
    return container
      .querySelector('[data-testid="attendance-roster"]')
      ?.getAttribute("data-can-manage");
  }

  it("does not grant attendance write controls from employee create/delete permissions", async () => {
    access.permissions.add("employees:create");
    access.permissions.add("employees:delete");
    await render(<AttendancePanel />);
    expect(rosterManageFlag()).toBe("false");
  });

  it("grants attendance write controls to scoped attendance managers", async () => {
    access.permissions.add("employees:attendance:manage");
    await render(<AttendancePanel />);
    expect(rosterManageFlag()).toBe("true");
  });

  it("grants attendance write controls to company-wide attendance managers", async () => {
    access.permissions.add("employees:attendance:manage_all");
    await render(<AttendancePanel />);
    expect(rosterManageFlag()).toBe("true");
  });

  it("lets attendance-only users reach the attendance view", async () => {
    access.permissions.add("employees:attendance:view");
    await render(<EmployeePage />);
    expect(container.querySelector('[data-testid="employee-dashboard"]')).toBeNull();
    expect(container.querySelector('[data-testid="attendance-roster"]')).not.toBeNull();
    const buttons = [...container.querySelectorAll("button")].map((button) =>
      button.textContent?.trim()
    );
    expect(buttons).toContain("Attendance");
    expect(buttons).not.toContain("Overview");
  });

  it("lets company-wide attendance viewers see the attendance tab", async () => {
    access.canViewModules.add("employees");
    access.permissions.add("employees:attendance:view_all");
    await render(<EmployeePage />);
    const buttons = [...container.querySelectorAll("button")].map((button) =>
      button.textContent?.trim()
    );
    expect(buttons).toContain("Attendance");
  });

  it("hides the attendance view when the user cannot read attendance", async () => {
    access.canViewModules.add("employees");
    await render(<EmployeePage />);
    const buttons = [...container.querySelectorAll("button")].map((button) =>
      button.textContent?.trim()
    );
    expect(buttons).not.toContain("Attendance");
  });
});
