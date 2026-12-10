// Employee Management Module - Type Definitions

export const DEPARTMENTS = [
  "ADMINISTRATION",
  "FINANCE",
  "OPERATIONS",
  "ENGINEERING",
  "LOGISTICS",
  "SECURITY",
  "MACHINERY_TEAM",
  "LABOR",
  "KITCHEN",
  "PROCUREMENT",
  "SAFETY",
  "SITE_MANAGEMENT",
  "FLEET",
  "QUALITY_CONTROL",
  "HOUSEKEEPING",
] as const;

export const EMPLOYMENT_TYPES = [
  "FULL_TIME",
  "PART_TIME",
  "CONTRACT",
] as const;

export const EMPLOYEE_STATUSES = [
  "ACTIVE",
  "INACTIVE",
  "TERMINATED",
] as const;

export const GENDERS = ["male", "female", "other"] as const;

export type Department = (typeof DEPARTMENTS)[number];
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];
export type Gender = (typeof GENDERS)[number];

export interface Employee {
  id: string;
  fullName: string;
  fatherName: string;
  gender: string;
  dateOfBirth?: string | null;
  phoneNumber: string;
  email?: string | null;
  address?: string | null;
  nationalId?: string | null;
  jobTitle: string;
  department: Department;
  employmentType: EmploymentType;
  salary: number;
  workHoursPerDay: number;
  overtimeRate: number;
  hireDate: string;
  status: EmployeeStatus;
  quitingDate?: string | null;
  idImageFront?: string | null;
  idImageBack?: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  creator?: {
    id: string;
    email: string;
    name: string;
    role: string;
    avatar?: string | null;
  };
  _count?: {
    expensesPaidBy?: number;
    expensesPaidTo?: number;
  };
  expensesPaidBy?: ExpenseBrief[];
  expensesPaidTo?: ExpenseBrief[];
  totalExpensesPaidBy?: number;
  totalExpensesPaidTo?: number;
  totalSalaryPaid?: number;
  totalRewards?: number;
  // Financial calculation fields
  daysWorked?: number;
  dailySalary?: number;
  earnedSalary?: number;
  totalOvertimeHours?: number;
  overtimePay?: number;
  netBalance?: number;
  // Schedule
  workStartTime?: string | null;
  workEndTime?: string | null;
  breakMinutes?: number | null;
  // Extended HR fields
  employeeNumber?: string | null;
  grandfatherName?: string | null;
  nationality?: string | null;
  employeeCategory?: string | null;
  contractStartDate?: string | null;
  contractEndDate?: string | null;
  probationEndDate?: string | null;
  terminationDate?: string | null;
  terminationReason?: string | null;
  workLocation?: string | null;
  supervisorId?: string | null;
  supervisor?: { fullName: string } | null;
  currency?: string;
  baseSalaryMinor?: number;
}

export interface ExpenseBrief {
  id: string;
  title: string;
  amount: number;
  category: string;
  expenseDate: string;
}

export interface EmployeeFormData {
  fullName: string;
  fatherName: string;
  gender: string;
  dateOfBirth?: string;
  phoneNumber: string;
  email?: string;
  address?: string;
  nationalId?: string;
  jobTitle: string;
  department: Department;
  employmentType: EmploymentType;
  salary: number;
  workHoursPerDay: number;
  overtimeRate: number;
  workStartTime?: string | null;
  workEndTime?: string | null;
  breakMinutes?: number | null;
  hireDate: string;
  status: EmployeeStatus;
  quitingDate?: string;
  idImageFront?: string | null;
  idImageBack?: string | null;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
}

export const SEARCH_FIELDS = [
  "all",
  "fullName",
  "fatherName",
  "phoneNumber",
  "email",
  "nationalId",
  "jobTitle",
] as const;

export type SearchField = (typeof SEARCH_FIELDS)[number];

export const SEARCH_FIELD_LABELS: Record<SearchField, string> = {
  all: "All Fields",
  fullName: "Name",
  fatherName: "Father Name",
  phoneNumber: "Phone",
  email: "Email",
  nationalId: "National ID",
  jobTitle: "Job Title",
};

export interface EmployeeFilters {
  search?: string;
  searchField?: SearchField;
  departments?: Department[];
  statuses?: EmployeeStatus[];
  employmentTypes?: EmploymentType[];
}

export interface EmployeeDashboardStats {
  totalEmployees: number;
  activeEmployees: number;
  inactiveEmployees: number;
  terminatedEmployees: number;
  employeesByDepartment: { department: string; count: number }[];
  recentHires: Employee[];
  totalPayroll: number;
  averageSalary: number;
}

// Label mappings for display
export const DEPARTMENT_LABELS: Record<Department, string> = {
  ADMINISTRATION: "Administration",
  FINANCE: "Finance",
  OPERATIONS: "Operations",
  ENGINEERING: "Engineering",
  LOGISTICS: "Logistics",
  SECURITY: "Security",
  MACHINERY_TEAM: "Machinery Team",
  LABOR: "Labor",
  KITCHEN: "Kitchen",
  PROCUREMENT: "Procurement",
  SAFETY: "Safety",
  SITE_MANAGEMENT: "Site Management",
  FLEET: "Fleet",
  QUALITY_CONTROL: "Quality Control",
  HOUSEKEEPING: "Housekeeping",
};

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  FULL_TIME: "Full-Time",
  PART_TIME: "Part-Time",
  CONTRACT: "Contract",
};

export const EMPLOYEE_STATUS_LABELS: Record<EmployeeStatus, string> = {
  ACTIVE: "Active",
  INACTIVE: "Inactive",
  TERMINATED: "Terminated",
};

export const GENDER_LABELS: Record<Gender, string> = {
  male: "Male",
  female: "Female",
  other: "Other",
};

export const DEPARTMENT_COLORS: Record<Department, string> = {
  ADMINISTRATION: "#3b82f6",
  FINANCE: "#10b981",
  OPERATIONS: "#f59e0b",
  ENGINEERING: "#8b5cf6",
  LOGISTICS: "#ef4444",
  SECURITY: "#6366f1",
  MACHINERY_TEAM: "#f97316",
  LABOR: "#14b8a6",
  KITCHEN: "#f43f5e",
  PROCUREMENT: "#0ea5e9",
  SAFETY: "#eab308",
  SITE_MANAGEMENT: "#84cc16",
  FLEET: "#78716c",
  QUALITY_CONTROL: "#a855f7",
  HOUSEKEEPING: "#d946ef",
};

export const EMPLOYEE_STATUS_COLORS: Record<EmployeeStatus, string> = {
  ACTIVE: "#10b981",
  INACTIVE: "#f59e0b",
  TERMINATED: "#ef4444",
};

export interface EmployeeFinancialSummaryItem {
  id: string;
  fullName: string;
  jobTitle: string;
  department: Department;
  salary: number;
  dailySalary: number;
  daysWorked: number;
  earnedSalary: number;
  totalExpensesPaidBy: number;
  totalExpensesPaidTo: number;
  totalSalaryPaid: number;
  totalRewards: number;
  totalAdvanceReceived: number;
  walletBalance: number;
  totalOvertimeHours: number;
  overtimePay: number;
  netBalance: number;
}

export interface EmployeeFinancialTotals {
  totalSalary: number;
  totalEarnedSalary: number;
  totalExpensesPaidBy: number;
  totalExpensesPaidTo: number;
  totalSalaryPaid: number;
  totalRewards: number;
  totalAdvanceReceived: number;
  totalWalletBalance: number;
  totalOvertimeHours: number;
  totalOvertimePay: number;
  totalNetBalance: number;
  employeeCount: number;
}

export interface EmployeeFinancialSummaryResponse {
  employees: EmployeeFinancialSummaryItem[];
  totals: EmployeeFinancialTotals;
}

// Attendance types
export const ATTENDANCE_STATUSES = [
  "PRESENT",
  "HALF_DAY",
  "SICK",
  "HOLIDAY",
  "OFF_DAY",
  "ABSENT",
  "LEAVE",
] as const;

export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const ATTENDANCE_STATUS_LABELS: Record<AttendanceStatus, string> = {
  PRESENT: "Present",
  ABSENT: "Absent",
  HALF_DAY: "Half Day",
  LEAVE: "Leave",
  HOLIDAY: "Holiday",
  SICK: "Sick",
  OFF_DAY: "Off Day",
};

export const ATTENDANCE_STATUS_COLORS: Record<AttendanceStatus, string> = {
  PRESENT: "#10b981",
  ABSENT: "#ef4444",
  HALF_DAY: "#f59e0b",
  LEAVE: "#3b82f6",
  HOLIDAY: "#8b5cf6",
  SICK: "#f97316",
  OFF_DAY: "#06b6d4",
};

export interface AttendanceRecord {
  id: string;
  employeeId: string;
  date: string;
  status: AttendanceStatus;
  notes: string | null;
  overtimeHours: number;
  checkInTime?: string | null;
  checkOutTime?: string | null;
  workedHours?: number;
  approvalStatus?: import("@/types/expense").ApprovalStatus;
  approvalNote?: string | null;
  createdAt: string;
  employee?: {
    id: string;
    fullName: string;
    jobTitle?: string | null;
    department?: string | null;
  } | null;
}

export interface AttendanceDayEmployee {
  id: string;
  fullName: string;
  jobTitle: string;
  department: string;
  workStartTime?: string | null;
  workEndTime?: string | null;
}

export interface AttendanceDayRow {
  employee: AttendanceDayEmployee;
  record: AttendanceRecord | null;
}

export interface AttendanceDaySummary {
  totalEmployees: number;
  marked: number;
  unmarked: number;
  present: number;
  absent: number;
  halfDay: number;
  leave: number;
  holiday: number;
  sick: number;
  offDay: number;
  totalOvertimeHours: number;
}

export interface AttendanceDayResponse {
  date: string;
  summary: AttendanceDaySummary;
  rows: AttendanceDayRow[];
}

export interface AttendanceBulkResult {
  created: number;
  updated: number;
  duplicates: number;
  total: number;
  affectedPayrollEmployees: number;
}

export interface AttendanceSummary {
  presentDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
  holidayDays: number;
  totalDays: number;
  effectiveDays: number;
  totalOvertimeHours: number;
}

export interface AttendanceFilters {
  employeeId?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  status?: AttendanceStatus;
  page?: number;
  pageSize?: number;
}

export interface AttendanceBulkEntry {
  employeeId: string;
  date: string;
  status: AttendanceStatus;
  notes?: string | null;
  overtimeHours?: number;
  checkInTime?: string | null;
  checkOutTime?: string | null;
}
