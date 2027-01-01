-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Category" AS ENUM ('FUEL', 'SALARY', 'MAINTENANCE', 'REPAIR', 'TRANSPORTATION', 'MACHINERY', 'MACHINERY_TRANSPORTATION', 'FOOD', 'MATERIALS', 'EQUIPMENT_RENTAL', 'OFFICE_EXPENSE', 'REWARD', 'BONUS', 'MEDICATION', 'LOG', 'RENT', 'UTILITIES', 'TRAVEL', 'MISCELLANEOUS');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'BANK_TRANSFER', 'CHECK', 'CREDIT_CARD', 'DEBIT_CARD', 'MOBILE_PAYMENT', 'COMPANY_WALLET', 'OTHER');

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'MANAGER', 'USER', 'WATCHER', 'TIMESHEET_USER', 'EXPENSE_USER', 'DATA_ENTRY');

-- CreateEnum
CREATE TYPE "Department" AS ENUM ('ADMINISTRATION', 'FINANCE', 'OPERATIONS', 'ENGINEERING', 'LOGISTICS', 'SECURITY', 'MACHINERY_TEAM', 'LABOR', 'KITCHEN', 'PROCUREMENT', 'SAFETY', 'SITE_MANAGEMENT', 'FLEET', 'QUALITY_CONTROL', 'HOUSEKEEPING');

-- CreateEnum
CREATE TYPE "EmploymentType" AS ENUM ('FULL_TIME', 'PART_TIME', 'CONTRACT');

-- CreateEnum
CREATE TYPE "EmployeeStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'TERMINATED');

-- CreateEnum
CREATE TYPE "ContractorType" AS ENUM ('MACHINERY_CONTRACTOR', 'TRANSPORTATION_CONTRACTOR', 'LABOR_CONTRACTOR', 'MATERIAL_SUPPLIER', 'ELECTRICAL_CONTRACTOR', 'PLUMBING_CONTRACTOR', 'SUBCONTRACTOR', 'CONSULTANT', 'STRUCTURAL_CONTRACTOR', 'OTHER');

-- CreateEnum
CREATE TYPE "ContractorStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'SUSPENDED', 'BLACKLISTED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ContractorDocumentType" AS ENUM ('NATIONAL_ID', 'BUSINESS_LICENSE', 'TAX_CERTIFICATE', 'INSURANCE', 'OTHER');

-- CreateEnum
CREATE TYPE "ContractStatus" AS ENUM ('DRAFT', 'ACTIVE', 'SUSPENDED', 'COMPLETED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "ContractType" AS ENUM ('MACHINERY_HIRE', 'TRANSPORTATION', 'LABOR', 'MATERIAL_SUPPLY', 'MIXED', 'BUILDING', 'ROAD_CONSTRUCTION', 'CIVIL_ENGINEERING', 'GROUND', 'CONCRETE_WORKS', 'STEEL_FIXING', 'SPECIALIZED_WORKS', 'OFFICE_LEASE', 'HOUSE_LEASE', 'LAND_LEASE', 'CAR_LEASE', 'VEHICLE_LEASE', 'VEHICLE_HIRE', 'SERVICES');

-- CreateEnum
CREATE TYPE "ContractRateType" AS ENUM ('HOURLY', 'DAILY', 'MONTHLY', 'UNIT');

-- CreateEnum
CREATE TYPE "ContractVariationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PaymentCycle" AS ENUM ('ONE_TIME', 'MONTHLY', 'ANNUAL');

-- CreateEnum
CREATE TYPE "ClaimStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'VERIFIED', 'FINANCE_REVIEW', 'APPROVED', 'POSTED', 'PARTIALLY_PAID', 'PAID', 'REJECTED', 'VOID');

-- CreateEnum
CREATE TYPE "ClaimLineSourceType" AS ENUM ('TIMESHEET', 'MANUAL', 'VARIATION');

-- CreateEnum
CREATE TYPE "ClaimDeductionType" AS ENUM ('FUEL', 'PENALTY', 'MATERIALS', 'ACCOMMODATION', 'FOOD', 'TRANSPORT', 'TAX', 'OTHER');

-- CreateEnum
CREATE TYPE "AdvanceStatus" AS ENUM ('OUTSTANDING', 'PARTIALLY_RECOVERED', 'RECOVERED', 'WRITTEN_OFF', 'REVERSED');

-- CreateEnum
CREATE TYPE "PaymentMethodType" AS ENUM ('CASH', 'BANK_TRANSFER', 'CHEQUE');

-- CreateEnum
CREATE TYPE "ContractorPaymentStatus" AS ENUM ('PENDING', 'COMPLETED', 'BOUNCED', 'REVERSED');

-- CreateEnum
CREATE TYPE "ContractorLedgerEntryType" AS ENUM ('CLAIM_POSTED', 'CLAIM_REVERSAL', 'RETENTION_HELD', 'RETENTION_RELEASED', 'ADVANCE_DISBURSED', 'ADVANCE_RECOVERY', 'PAYMENT', 'PAYMENT_REVERSAL', 'WRITE_OFF', 'ADVANCE_REVERSAL');

-- CreateEnum
CREATE TYPE "AttendanceStatus" AS ENUM ('PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE', 'HOLIDAY', 'SICK', 'OFF_DAY');

-- CreateEnum
CREATE TYPE "CashTransactionType" AS ENUM ('ADVANCE', 'RETURN', 'ADJUSTMENT', 'SALARY_PAYMENT', 'REIMBURSEMENT', 'LOAN', 'LOAN_REPAYMENT', 'DEBIT');

-- CreateEnum
CREATE TYPE "FuelType" AS ENUM ('DIESEL', 'GASOLINE', 'LPG', 'CNG', 'OTHER');

-- CreateEnum
CREATE TYPE "MachineryStatus" AS ENUM ('ARCHIVED', 'OPERATIONAL', 'UNDER_MAINTENANCE', 'OUT_OF_SERVICE');

-- CreateEnum
CREATE TYPE "MachineryOwnershipType" AS ENUM ('COMPANY', 'CONTRACTOR_OWNED', 'RENTED', 'LEASED');

-- CreateEnum
CREATE TYPE "AssetCategory" AS ENUM ('VEHICLE', 'FUEL', 'FURNITURE', 'LAPTOP', 'ELECTRONICS', 'MACHINERY', 'OFFICE_EQUIPMENT', 'OTHER');

-- CreateEnum
CREATE TYPE "AssetStatus" AS ENUM ('ACTIVE', 'IN_USE', 'UNDER_REPAIR', 'SOLD', 'LOST');

-- CreateEnum
CREATE TYPE "FuelTransactionType" AS ENUM ('PURCHASE', 'TRANSFER', 'ISSUE');

-- CreateEnum
CREATE TYPE "MaintenanceType" AS ENUM ('ROUTINE', 'REPAIR', 'INSPECTION', 'TIRE_REPLACEMENT', 'OIL_CHANGE', 'BATTERY', 'OTHER');

-- CreateEnum
CREATE TYPE "InventoryNature" AS ENUM ('CONSUMABLE', 'SPARE_PART', 'REUSABLE_TOOL', 'DURABLE_ASSET', 'ISSUED_ITEM');

-- CreateEnum
CREATE TYPE "InventoryTrackingMethod" AS ENUM ('QUANTITY', 'BATCH', 'SERIALIZED', 'INDIVIDUAL', 'METER_BASED');

-- CreateEnum
CREATE TYPE "InventoryAccountingTreatment" AS ENUM ('INVENTORY', 'EXPENSE_ON_PURCHASE', 'FIXED_ASSET', 'POLICY_CONTROLLED');

-- CreateEnum
CREATE TYPE "InventoryUseArea" AS ENUM ('MACHINERY', 'KITCHEN', 'CONSTRUCTION', 'OFFICE', 'SAFETY', 'FUEL', 'GENERAL');

-- CreateEnum
CREATE TYPE "WarehouseType" AS ENUM ('MAIN', 'SITE', 'KITCHEN', 'ACCOMMODATION', 'FUEL');

-- CreateEnum
CREATE TYPE "StockTransactionType" AS ENUM ('RECEIPT', 'ISSUE', 'TRANSFER_OUT', 'TRANSFER_IN', 'RETURN', 'ADJUSTMENT', 'CONSUMPTION', 'REVERSAL');

-- CreateEnum
CREATE TYPE "StockTransactionStatus" AS ENUM ('DRAFT', 'APPROVED', 'REJECTED', 'POSTED', 'REVERSED');

-- CreateEnum
CREATE TYPE "SupplyType" AS ENUM ('OIL', 'FILTER', 'SPARE_PART', 'OTHER');

-- CreateEnum
CREATE TYPE "SupplyPurpose" AS ENUM ('TOPUP', 'SCHEDULED_REPLACEMENT', 'REPAIR', 'OTHER');

-- CreateEnum
CREATE TYPE "SupplySettlementMethod" AS ENUM ('DEDUCT_FROM_CONTRACTOR', 'FREE_COMPANY_SUPPLIED');

-- CreateEnum
CREATE TYPE "SupplySettlementState" AS ENUM ('NOT_APPLICABLE', 'PENDING', 'APPLIED', 'POSTED', 'REVERSED');

-- CreateEnum
CREATE TYPE "SupplyStatusEnum" AS ENUM ('ACTIVE', 'REVERSED');

-- CreateEnum
CREATE TYPE "MeterTypeEnum" AS ENUM ('HOURS', 'KM');

-- CreateEnum
CREATE TYPE "IntervalUnitEnum" AS ENUM ('HOURS', 'KM', 'DAYS');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "role" "Role" NOT NULL DEFAULT 'USER',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "authVersion" INTEGER NOT NULL DEFAULT 0,
    "avatar" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecordAccess" (
    "id" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accessType" TEXT NOT NULL DEFAULT 'view',
    "grantedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecordAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Permission" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT,
    "module" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Permission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RolePermission" (
    "id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "permissionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserPermission" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "permissionId" TEXT NOT NULL,
    "granted" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserPermission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Employee" (
    "id" TEXT NOT NULL,
    "employeeNumber" TEXT,
    "fullName" TEXT NOT NULL,
    "fatherName" TEXT NOT NULL,
    "grandfatherName" TEXT,
    "gender" TEXT NOT NULL DEFAULT 'male',
    "dateOfBirth" TIMESTAMP(3),
    "nationality" TEXT,
    "phoneNumber" TEXT NOT NULL,
    "email" TEXT,
    "address" TEXT,
    "nationalId" TEXT,
    "jobTitle" TEXT NOT NULL,
    "department" "Department" NOT NULL,
    "employmentType" "EmploymentType" NOT NULL DEFAULT 'FULL_TIME',
    "salary" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "baseSalaryMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'AFN',
    "workHoursPerDay" INTEGER NOT NULL DEFAULT 9,
    "overtimeRate" DOUBLE PRECISION NOT NULL DEFAULT 1.25,
    "workStartTime" TEXT NOT NULL DEFAULT '07:00',
    "workEndTime" TEXT NOT NULL DEFAULT '18:00',
    "breakMinutes" INTEGER NOT NULL DEFAULT 60,
    "hireDate" TIMESTAMP(3) NOT NULL,
    "status" "EmployeeStatus" NOT NULL DEFAULT 'ACTIVE',
    "employeeCategory" TEXT,
    "contractStartDate" TIMESTAMP(3),
    "contractEndDate" TIMESTAMP(3),
    "probationEndDate" TIMESTAMP(3),
    "terminationDate" TIMESTAMP(3),
    "terminationReason" TEXT,
    "workLocation" TEXT,
    "supervisorId" TEXT,
    "quitingDate" TIMESTAMP(3),
    "idImageFront" TEXT,
    "idImageBack" TEXT,
    "emergencyContactName" TEXT,
    "emergencyContactPhone" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Employee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalaryHistory" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'AFN',
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "reason" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SalaryHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeContract" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "contractNumber" TEXT NOT NULL,
    "contractType" TEXT NOT NULL DEFAULT 'FIXED_TERM',
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3),
    "salaryMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'AFN',
    "position" TEXT,
    "department" TEXT,
    "project" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "fileUrl" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeContract_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeePositionHistory" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "position" TEXT NOT NULL,
    "department" TEXT,
    "project" TEXT,
    "supervisorId" TEXT,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "reason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployeePositionHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeDocument" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "documentNumber" TEXT,
    "issueDate" TIMESTAMP(3),
    "expiryDate" TIMESTAMP(3),
    "fileUrl" TEXT,
    "notes" TEXT,
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeLeaveType" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isPaid" BOOLEAN NOT NULL DEFAULT true,
    "defaultDays" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployeeLeaveType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeLeave" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "leaveTypeId" TEXT,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "days" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "reason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalNote" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeLeave_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeProjectAssignment" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "project" TEXT NOT NULL,
    "position" TEXT,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3),
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployeeProjectAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserProjectAccess" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "project" TEXT NOT NULL,
    "accessLevel" TEXT NOT NULL DEFAULT 'READ',
    "grantedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserProjectAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payroll" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'AFN',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "type" TEXT NOT NULL DEFAULT 'STANDARD',
    "daysPerMonth" INTEGER NOT NULL DEFAULT 31,
    "totalPaidMinor" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT,
    "walletId" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "revertedById" TEXT,
    "revertedAt" TIMESTAMP(3),
    "reversalReason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Payroll_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollLineProjectAllocation" (
    "id" TEXT NOT NULL,
    "payrollId" TEXT NOT NULL,
    "project" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "enteredValue" DOUBLE PRECISION NOT NULL,
    "percentage" DOUBLE PRECISION NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollLineProjectAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollPayment" (
    "id" TEXT NOT NULL,
    "payrollId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'AFN',
    "paymentMethod" "PaymentMethod" NOT NULL,
    "walletId" TEXT,
    "reference" TEXT,
    "evidenceUrl" TEXT,
    "note" TEXT,
    "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollAdjustment" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "payrollId" TEXT,
    "kind" TEXT NOT NULL,
    "direction" TEXT NOT NULL DEFAULT 'DEDUCTION',
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'AFN',
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountingEntry" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'AFN',
    "description" TEXT,
    "payrollId" TEXT,
    "cashTransactionId" TEXT,
    "walletId" TEXT,
    "expenseId" TEXT,
    "reversalOfId" TEXT,
    "postedById" TEXT,
    "postedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountingEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollLine" (
    "id" TEXT NOT NULL,
    "payrollId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "baseSalaryMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'AFN',
    "attendanceDays" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "extraDays" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "extraDaysPayMinor" INTEGER NOT NULL DEFAULT 0,
    "workDays" INTEGER NOT NULL DEFAULT 0,
    "overtimeHours" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "overtimePayMinor" INTEGER NOT NULL DEFAULT 0,
    "allowancesMinor" INTEGER NOT NULL DEFAULT 0,
    "bonusesMinor" INTEGER NOT NULL DEFAULT 0,
    "deductionsMinor" INTEGER NOT NULL DEFAULT 0,
    "grossPayMinor" INTEGER NOT NULL DEFAULT 0,
    "expensesPaidMinor" INTEGER NOT NULL DEFAULT 0,
    "deductExpenses" BOOLEAN NOT NULL DEFAULT true,
    "amountAlreadyReceivedMinor" INTEGER NOT NULL DEFAULT 0,
    "previousDebtMinor" INTEGER NOT NULL DEFAULT 0,
    "adjustmentsDeductedMinor" INTEGER NOT NULL DEFAULT 0,
    "adjustmentsEarnedMinor" INTEGER NOT NULL DEFAULT 0,
    "previousAdjustmentsDeductedMinor" INTEGER NOT NULL DEFAULT 0,
    "previousAdjustmentsEarnedMinor" INTEGER NOT NULL DEFAULT 0,
    "advancesDeductedMinor" INTEGER NOT NULL DEFAULT 0,
    "loanDeductionMinor" INTEGER NOT NULL DEFAULT 0,
    "loanDeductionOverridden" BOOLEAN NOT NULL DEFAULT false,
    "netPayableMinor" INTEGER NOT NULL DEFAULT 0,
    "remainingEmployeeDebtMinor" INTEGER NOT NULL DEFAULT 0,
    "paymentStatus" TEXT NOT NULL DEFAULT 'UNPAID',
    "paymentMethod" TEXT,
    "netPayMinor" INTEGER NOT NULL DEFAULT 0,
    "salarySnapshotDate" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollAdvanceAllocation" (
    "id" TEXT NOT NULL,
    "payrollId" TEXT NOT NULL,
    "cashTransactionId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollAdvanceAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollLoanAllocation" (
    "id" TEXT NOT NULL,
    "payrollId" TEXT NOT NULL,
    "loanId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollLoanAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Loan" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "principalMinor" INTEGER NOT NULL,
    "balanceMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'AFN',
    "issueDate" TIMESTAMP(3) NOT NULL,
    "dueDate" TIMESTAMP(3),
    "monthlyInstallmentMinor" INTEGER,
    "autoDeduct" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "note" TEXT,
    "createdById" TEXT,
    "approvalStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Loan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollAuditLog" (
    "id" TEXT NOT NULL,
    "payrollId" TEXT,
    "employeeId" TEXT,
    "action" TEXT NOT NULL,
    "summary" TEXT,
    "oldValues" TEXT,
    "newValues" TEXT,
    "reason" TEXT,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeAuditEvent" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "field" TEXT,
    "previousValue" TEXT,
    "newValue" TEXT,
    "effectiveDate" TIMESTAMP(3),
    "reason" TEXT,
    "performedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployeeAuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Attendance" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "status" "AttendanceStatus" NOT NULL,
    "notes" TEXT,
    "overtimeHours" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "checkInTime" TIMESTAMP(3),
    "checkOutTime" TIMESTAMP(3),
    "workedHours" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvalStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalNote" TEXT,

    CONSTRAINT "Attendance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Expense" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "category" "Category" NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "paymentMethod" "PaymentMethod" NOT NULL,
    "paidTo" TEXT NOT NULL,
    "paidBy" TEXT NOT NULL,
    "expenseDate" TIMESTAMP(3) NOT NULL,
    "attachment" TEXT,
    "tags" TEXT,
    "notes" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'AFN',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "paidById" TEXT,
    "paidToId" TEXT,
    "paidToContractorId" TEXT,
    "paidByContractorId" TEXT,
    "payrollId" TEXT,
    "walletId" TEXT,
    "deductFromWallet" BOOLEAN NOT NULL DEFAULT true,
    "assetId" TEXT,
    "fuelTransactionId" TEXT,
    "reimbursedAt" TIMESTAMP(3),
    "reimbursedById" TEXT,
    "reimbursementMethod" "PaymentMethod",
    "reimbursementTransactionId" TEXT,
    "approvalStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalNote" TEXT,

    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Contractor" (
    "id" TEXT NOT NULL,
    "contractorNumber" TEXT,
    "contractorName" TEXT NOT NULL,
    "fatherName" TEXT NOT NULL,
    "companyName" TEXT,
    "phoneNumber" TEXT NOT NULL,
    "alternativePhone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "nationalId" TEXT,
    "contractorType" "ContractorType" NOT NULL,
    "status" "ContractorStatus" NOT NULL DEFAULT 'ACTIVE',
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "idImageFront" TEXT,
    "idImageBack" TEXT,
    "suspendedAt" TIMESTAMP(3),
    "suspendedReason" TEXT,
    "blacklistedAt" TIMESTAMP(3),
    "blacklistedReason" TEXT,
    "statusChangedById" TEXT,

    CONSTRAINT "Contractor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractorContract" (
    "id" TEXT NOT NULL,
    "contractNumber" TEXT NOT NULL,
    "contractorId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "projectName" TEXT,
    "contractType" "ContractType" NOT NULL DEFAULT 'MACHINERY_HIRE',
    "value" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3),
    "paymentTerms" TEXT,
    "paymentCycle" "PaymentCycle" NOT NULL DEFAULT 'ONE_TIME',
    "cycleAmount" DOUBLE PRECISION,
    "retentionPercent" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "advanceAllowed" BOOLEAN NOT NULL DEFAULT true,
    "workHoursPerDay" INTEGER NOT NULL DEFAULT 9,
    "contractDaysPerMonth" INTEGER NOT NULL DEFAULT 28,
    "overtimeRatePercent" DOUBLE PRECISION,
    "penaltyTerms" TEXT,
    "companyProvidesFuel" BOOLEAN NOT NULL DEFAULT false,
    "contractorProvidesOperator" BOOLEAN NOT NULL DEFAULT true,
    "companyHandlesMaintenance" BOOLEAN NOT NULL DEFAULT false,
    "downtimeChargeable" BOOLEAN NOT NULL DEFAULT true,
    "status" "ContractStatus" NOT NULL DEFAULT 'DRAFT',
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContractorContract_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractRate" (
    "id" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "rateType" "ContractRateType" NOT NULL,
    "unitLabel" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContractRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractVariation" (
    "id" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "variationNumber" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "valueChange" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rateLabel" TEXT,
    "newAmount" DOUBLE PRECISION,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "status" "ContractVariationStatus" NOT NULL DEFAULT 'PENDING',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContractVariation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractScheduleItem" (
    "id" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "periodLabel" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "claimId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContractScheduleItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractorClaim" (
    "id" TEXT NOT NULL,
    "claimNumber" TEXT NOT NULL,
    "contractorId" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "grossAmount" DOUBLE PRECISION NOT NULL,
    "retentionPercent" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "retentionAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "deductionsTotal" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "advanceRecoveryTotal" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "netAmount" DOUBLE PRECISION NOT NULL,
    "paidAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "status" "ClaimStatus" NOT NULL DEFAULT 'DRAFT',
    "approvalStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalNote" TEXT,
    "postedAt" TIMESTAMP(3),
    "submittedById" TEXT,
    "verifiedById" TEXT,
    "financeReviewedById" TEXT,
    "voidedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContractorClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractorClaimLine" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "sourceType" "ClaimLineSourceType" NOT NULL DEFAULT 'TIMESHEET',
    "timesheetId" TEXT,
    "description" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unitLabel" TEXT,
    "rateLabel" TEXT,
    "rateAmount" DOUBLE PRECISION NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "ContractorClaimLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractorDeduction" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "type" "ClaimDeductionType" NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "appliedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "supplySettlementId" TEXT,

    CONSTRAINT "ContractorDeduction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetentionRelease" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "releasedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RetentionRelease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractorAdvance" (
    "id" TEXT NOT NULL,
    "advanceNumber" TEXT NOT NULL,
    "contractorId" TEXT NOT NULL,
    "contractId" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "recoveredAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "recoveryPercent" DOUBLE PRECISION,
    "status" "AdvanceStatus" NOT NULL DEFAULT 'OUTSTANDING',
    "walletId" TEXT,
    "expenseId" TEXT,
    "writtenOffAt" TIMESTAMP(3),
    "reversedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContractorAdvance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdvanceRecovery" (
    "id" TEXT NOT NULL,
    "advanceId" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdvanceRecovery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractorPayment" (
    "id" TEXT NOT NULL,
    "paymentNumber" TEXT NOT NULL,
    "contractorId" TEXT NOT NULL,
    "contractId" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "paymentDate" TIMESTAMP(3) NOT NULL,
    "method" "PaymentMethodType" NOT NULL DEFAULT 'CASH',
    "walletId" TEXT,
    "authorizedById" TEXT,
    "expenseId" TEXT,
    "paymentAuthorizationId" TEXT,
    "authorizationSnapshot" JSONB,
    "status" "ContractorPaymentStatus" NOT NULL DEFAULT 'COMPLETED',
    "idempotencyKey" TEXT,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContractorPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentAllocation" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractorContact" (
    "id" TEXT NOT NULL,
    "contractorId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" TEXT,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContractorContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractorBankAccount" (
    "id" TEXT NOT NULL,
    "contractorId" TEXT NOT NULL,
    "accountName" TEXT NOT NULL,
    "accountNumber" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "branch" TEXT,
    "isVerified" BOOLEAN NOT NULL DEFAULT false,
    "verifiedById" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContractorBankAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractorDocument" (
    "id" TEXT NOT NULL,
    "contractorId" TEXT NOT NULL,
    "docType" "ContractorDocumentType" NOT NULL,
    "title" TEXT NOT NULL,
    "documentNumber" TEXT,
    "issueDate" TIMESTAMP(3),
    "expiryDate" TIMESTAMP(3),
    "fileUrl" TEXT,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContractorDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentAuthorization" (
    "id" TEXT NOT NULL,
    "authorizationNumber" TEXT NOT NULL,
    "contractorId" TEXT NOT NULL,
    "receiverName" TEXT NOT NULL,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "maxAmount" DOUBLE PRECISION,
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentAuthorization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractorLedgerEntry" (
    "id" TEXT NOT NULL,
    "contractorId" TEXT NOT NULL,
    "contractId" TEXT,
    "claimId" TEXT,
    "paymentId" TEXT,
    "advanceId" TEXT,
    "retentionReleaseId" TEXT,
    "type" "ContractorLedgerEntryType" NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "balanceAfter" DOUBLE PRECISION NOT NULL,
    "reference" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContractorLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Sequence" (
    "name" TEXT NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "Sequence_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "Timesheet" (
    "id" TEXT NOT NULL,
    "contractorId" TEXT NOT NULL,
    "machineryId" TEXT,
    "machineryRateId" TEXT,
    "contractId" TEXT,
    "contractRateId" TEXT,
    "rateLabel" TEXT,
    "rateAmount" DOUBLE PRECISION,
    "operatorName" TEXT,
    "workSite" TEXT,
    "date" TIMESTAMP(3) NOT NULL,
    "startTime" TEXT,
    "lunchStart" TEXT,
    "lunchEnd" TEXT,
    "endTime" TEXT,
    "totalHours" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "overtimeHours" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedById" TEXT,
    "approvalNote" TEXT,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Timesheet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FuelUsage" (
    "id" TEXT NOT NULL,
    "contractorId" TEXT NOT NULL,
    "machineryId" TEXT,
    "fuelType" "FuelType" NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unitPrice" DOUBLE PRECISION NOT NULL,
    "totalCost" DOUBLE PRECISION NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "fuelStation" TEXT,
    "receiptAttachment" TEXT,
    "linkedExpenseId" TEXT,
    "fuelTransactionId" TEXT,
    "billable" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "approvalStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalNote" TEXT,

    CONSTRAINT "FuelUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Machinery" (
    "id" TEXT NOT NULL,
    "machineryName" TEXT NOT NULL,
    "machineryType" TEXT NOT NULL,
    "plateNumber" TEXT,
    "model" TEXT,
    "driverName" TEXT,
    "driverFatherName" TEXT,
    "driverPhoneNumber" TEXT,
    "driverNationalId" TEXT,
    "driverIdImageFront" TEXT,
    "driverIdImageBack" TEXT,
    "status" "MachineryStatus" NOT NULL DEFAULT 'OPERATIONAL',
    "assignedContractorId" TEXT NOT NULL,
    "fuelType" "FuelType" NOT NULL DEFAULT 'DIESEL',
    "hourlyConsumptionRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "hourlyRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "dailyRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "monthlyRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "contractDaysPerMonth" INTEGER NOT NULL DEFAULT 28,
    "workHoursPerDay" INTEGER NOT NULL DEFAULT 9,
    "contractStartDate" TIMESTAMP(3),
    "contractEndDate" TIMESTAMP(3),
    "ownershipType" "MachineryOwnershipType" NOT NULL DEFAULT 'COMPANY',
    "rentalRate" DOUBLE PRECISION,
    "rentalRateType" TEXT,
    "rentalStartDate" TIMESTAMP(3),
    "rentalEndDate" TIMESTAMP(3),
    "meterJumpThreshold" DOUBLE PRECISION,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Machinery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MachineryRate" (
    "id" TEXT NOT NULL,
    "machineryId" TEXT NOT NULL,
    "rateName" TEXT NOT NULL,
    "monthlyRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "dailyRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "hourlyRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "contractDaysPerMonth" INTEGER NOT NULL DEFAULT 28,
    "workHoursPerDay" INTEGER NOT NULL DEFAULT 9,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MachineryRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MachineryAssignment" (
    "id" TEXT NOT NULL,
    "machineryId" TEXT NOT NULL,
    "contractorId" TEXT NOT NULL,
    "contractId" TEXT,
    "projectName" TEXT,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3),
    "transferredBy" TEXT NOT NULL,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MachineryAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MachineryDailyLog" (
    "id" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "machineryId" TEXT NOT NULL,
    "contractId" TEXT,
    "openingMeter" DOUBLE PRECISION NOT NULL,
    "closingMeter" DOUBLE PRECISION NOT NULL,
    "normalHours" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "overtimeHours" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "idleHours" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "breakdownHours" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "weather" TEXT,
    "delayReason" TEXT,
    "operator" TEXT,
    "flagged" BOOLEAN NOT NULL DEFAULT false,
    "flagReason" TEXT,
    "loggedBy" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MachineryDailyLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DowntimeRecord" (
    "id" TEXT NOT NULL,
    "machineryId" TEXT NOT NULL,
    "start" TIMESTAMP(3) NOT NULL,
    "end" TIMESTAMP(3),
    "reason" TEXT NOT NULL,
    "chargeable" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "loggedBy" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DowntimeRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeCashAccount" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "currentBalance" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeCashAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CashTransaction" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "type" "CashTransactionType" NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "note" TEXT,
    "referenceNumber" TEXT,
    "dueDate" TIMESTAMP(3),
    "paymentMethod" "PaymentMethod",
    "paidAt" TIMESTAMP(3),
    "editedById" TEXT,
    "editedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "approvalStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalNote" TEXT,
    "payrollId" TEXT,
    "walletId" TEXT,
    "loanId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CashTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Wallet" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'CASH',
    "currency" TEXT NOT NULL DEFAULT 'AFN',
    "balance" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Wallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletEmployee" (
    "id" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalletEmployee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletUser" (
    "id" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalletUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletTransaction" (
    "id" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "note" TEXT,
    "payrollId" TEXT,
    "expenseId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalletTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Transfer" (
    "id" TEXT NOT NULL,
    "fromEmployeeId" TEXT NOT NULL,
    "toEmployeeId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "note" TEXT,
    "referenceNumber" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvalStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalNote" TEXT,

    CONSTRAINT "Transfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "companyName" TEXT NOT NULL DEFAULT 'YakhshiLedger',
    "companyLogo" TEXT,
    "address" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "website" TEXT,
    "taxId" TEXT,
    "allowSignup" BOOLEAN NOT NULL DEFAULT false,
    "lastSyncTimestamp" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT,
    "details" TEXT,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" "AssetCategory" NOT NULL,
    "purchaseDate" TIMESTAMP(3) NOT NULL,
    "purchasePrice" DOUBLE PRECISION NOT NULL,
    "currentValue" DOUBLE PRECISION NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "serialNumber" TEXT,
    "plateNumber" TEXT,
    "assignedToId" TEXT,
    "status" "AssetStatus" NOT NULL DEFAULT 'ACTIVE',
    "notes" TEXT,
    "images" TEXT,
    "fuelType" "FuelType",
    "fuelCapacity" DOUBLE PRECISION,
    "fuelLocation" TEXT,
    "isMainContainer" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FuelTransaction" (
    "id" TEXT NOT NULL,
    "type" "FuelTransactionType" NOT NULL,
    "fuelType" "FuelType" NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unitPrice" DOUBLE PRECISION,
    "totalCost" DOUBLE PRECISION,
    "supplier" TEXT,
    "assetId" TEXT,
    "containerId" TEXT,
    "destinationContainerId" TEXT,
    "contractorId" TEXT,
    "machineryId" TEXT,
    "issuedToName" TEXT,
    "billingUnitPrice" DOUBLE PRECISION,
    "billingTotal" DOUBLE PRECISION,
    "notes" TEXT,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FuelTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MaintenanceRecord" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "serviceDate" TIMESTAMP(3) NOT NULL,
    "serviceType" "MaintenanceType" NOT NULL,
    "cost" DOUBLE PRECISION NOT NULL,
    "description" TEXT,
    "vendor" TEXT,
    "nextServiceDate" TIMESTAMP(3),
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MaintenanceRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetLog" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "startTime" TEXT,
    "endTime" TEXT,
    "operatorId" TEXT,
    "startOdometer" DOUBLE PRECISION,
    "endOdometer" DOUBLE PRECISION,
    "distanceTraveled" DOUBLE PRECISION,
    "engineHoursStart" DOUBLE PRECISION,
    "engineHoursEnd" DOUBLE PRECISION,
    "engineHoursUsed" DOUBLE PRECISION,
    "fuelConsumed" DOUBLE PRECISION,
    "workSite" TEXT,
    "project" TEXT,
    "conditions" TEXT,
    "issues" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "approvalNote" TEXT,
    "remarks" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssetLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnitOfMeasure" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "precision" INTEGER NOT NULL DEFAULT 3,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "UnitOfMeasure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryCategory" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parentId" TEXT,
    "defaultNature" "InventoryNature",
    "defaultTrackingMethod" "InventoryTrackingMethod",
    "defaultAccountingTreatment" "InventoryAccountingTreatment",
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "InventoryCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Warehouse" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "warehouseType" "WarehouseType" NOT NULL DEFAULT 'MAIN',
    "location" TEXT,
    "projectName" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "Warehouse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryItem" (
    "id" TEXT NOT NULL,
    "itemCode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "categoryId" TEXT NOT NULL,
    "nature" "InventoryNature" NOT NULL,
    "trackingMethod" "InventoryTrackingMethod" NOT NULL,
    "accountingTreatment" "InventoryAccountingTreatment" NOT NULL,
    "baseUomId" TEXT NOT NULL,
    "useArea" "InventoryUseArea",
    "brand" TEXT,
    "partNumber" TEXT,
    "oilSpec" TEXT,
    "filterType" TEXT,
    "reorderLevel" DOUBLE PRECISION,
    "isBillable" BOOLEAN NOT NULL DEFAULT false,
    "purchasePriceMinor" INTEGER,
    "salePriceMinor" INTEGER,
    "defaultSettlementMethod" TEXT NOT NULL DEFAULT 'FREE_COMPANY_SUPPLIED',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "InventoryItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MachineryCompatibility" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "machineryId" TEXT,
    "machineryModel" TEXT,
    "notes" TEXT,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "MachineryCompatibility_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockTransaction" (
    "id" TEXT NOT NULL,
    "txnNumber" TEXT NOT NULL,
    "type" "StockTransactionType" NOT NULL,
    "status" "StockTransactionStatus" NOT NULL DEFAULT 'POSTED',
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "direction" INTEGER NOT NULL,
    "unitCostMinor" INTEGER,
    "totalCostMinor" INTEGER,
    "remarks" TEXT,
    "referenceDoc" TEXT,
    "machineryId" TEXT,
    "projectId" TEXT,
    "idempotencyKey" TEXT,
    "transferGroupId" TEXT,
    "reversalOfId" TEXT,
    "approvedPostingId" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectedBy" TEXT,
    "rejectedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "postedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "StockTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryBalance" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "avgUnitCostMinor" INTEGER NOT NULL DEFAULT 0,
    "lastMovementAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "InventoryBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MachinerySupply" (
    "id" TEXT NOT NULL,
    "supplyNumber" TEXT NOT NULL,
    "stockTransactionId" TEXT NOT NULL,
    "machineryId" TEXT,
    "contractorId" TEXT,
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unitCostMinor" INTEGER NOT NULL,
    "totalCostMinor" INTEGER NOT NULL,
    "billingUnitPriceMinor" INTEGER,
    "billingAmountMinor" INTEGER,
    "supplyType" "SupplyType" NOT NULL,
    "purpose" "SupplyPurpose" NOT NULL DEFAULT 'TOPUP',
    "settlementMethod" "SupplySettlementMethod" NOT NULL,
    "settlementStatus" "SupplySettlementState" NOT NULL DEFAULT 'NOT_APPLICABLE',
    "issueDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "projectId" TEXT,
    "workOrderRef" TEXT,
    "notes" TEXT,
    "status" "SupplyStatusEnum" NOT NULL DEFAULT 'ACTIVE',
    "reversalOfId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "MachinerySupply_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplySettlement" (
    "id" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL DEFAULT 'SUPPLY',
    "machinerySupplyId" TEXT,
    "fuelTransactionId" TEXT,
    "machineryId" TEXT,
    "contractorId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "claimId" TEXT,
    "status" "SupplySettlementState" NOT NULL DEFAULT 'PENDING',
    "appliedAt" TIMESTAMP(3),
    "postedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "SupplySettlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InstallationRecord" (
    "id" TEXT NOT NULL,
    "machinerySupplyId" TEXT NOT NULL,
    "machineryId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "installDate" TIMESTAMP(3) NOT NULL,
    "meterReading" DOUBLE PRECISION NOT NULL,
    "meterType" "MeterTypeEnum" NOT NULL DEFAULT 'HOURS',
    "expectedIntervalValue" DOUBLE PRECISION,
    "expectedIntervalUnit" "IntervalUnitEnum",
    "nextDueMeter" DOUBLE PRECISION,
    "nextDueDate" TIMESTAMP(3),
    "technician" TEXT,
    "workOrderRef" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "InstallationRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "RecordAccess_entity_entityId_idx" ON "RecordAccess"("entity", "entityId");

-- CreateIndex
CREATE INDEX "RecordAccess_userId_idx" ON "RecordAccess"("userId");

-- CreateIndex
CREATE INDEX "RecordAccess_entity_userId_idx" ON "RecordAccess"("entity", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "RecordAccess_entity_entityId_userId_key" ON "RecordAccess"("entity", "entityId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Permission_name_key" ON "Permission"("name");

-- CreateIndex
CREATE UNIQUE INDEX "RolePermission_role_permissionId_key" ON "RolePermission"("role", "permissionId");

-- CreateIndex
CREATE UNIQUE INDEX "UserPermission_userId_permissionId_key" ON "UserPermission"("userId", "permissionId");

-- CreateIndex
CREATE UNIQUE INDEX "Employee_employeeNumber_key" ON "Employee"("employeeNumber");

-- CreateIndex
CREATE INDEX "Employee_phoneNumber_idx" ON "Employee"("phoneNumber");

-- CreateIndex
CREATE INDEX "Employee_email_idx" ON "Employee"("email");

-- CreateIndex
CREATE INDEX "Employee_nationalId_idx" ON "Employee"("nationalId");

-- CreateIndex
CREATE INDEX "Employee_department_idx" ON "Employee"("department");

-- CreateIndex
CREATE INDEX "Employee_status_idx" ON "Employee"("status");

-- CreateIndex
CREATE INDEX "Employee_employeeNumber_idx" ON "Employee"("employeeNumber");

-- CreateIndex
CREATE INDEX "Employee_supervisorId_idx" ON "Employee"("supervisorId");

-- CreateIndex
CREATE INDEX "Employee_createdBy_idx" ON "Employee"("createdBy");

-- CreateIndex
CREATE INDEX "SalaryHistory_employeeId_effectiveFrom_idx" ON "SalaryHistory"("employeeId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "SalaryHistory_employeeId_effectiveFrom_key" ON "SalaryHistory"("employeeId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeContract_contractNumber_key" ON "EmployeeContract"("contractNumber");

-- CreateIndex
CREATE INDEX "EmployeeContract_employeeId_startDate_idx" ON "EmployeeContract"("employeeId", "startDate");

-- CreateIndex
CREATE INDEX "EmployeeContract_contractNumber_idx" ON "EmployeeContract"("contractNumber");

-- CreateIndex
CREATE INDEX "EmployeeContract_status_idx" ON "EmployeeContract"("status");

-- CreateIndex
CREATE INDEX "EmployeePositionHistory_employeeId_effectiveFrom_idx" ON "EmployeePositionHistory"("employeeId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "EmployeeDocument_employeeId_idx" ON "EmployeeDocument"("employeeId");

-- CreateIndex
CREATE INDEX "EmployeeDocument_documentType_idx" ON "EmployeeDocument"("documentType");

-- CreateIndex
CREATE INDEX "EmployeeDocument_expiryDate_idx" ON "EmployeeDocument"("expiryDate");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeLeaveType_name_key" ON "EmployeeLeaveType"("name");

-- CreateIndex
CREATE INDEX "EmployeeLeaveType_isActive_idx" ON "EmployeeLeaveType"("isActive");

-- CreateIndex
CREATE INDEX "EmployeeLeave_employeeId_startDate_idx" ON "EmployeeLeave"("employeeId", "startDate");

-- CreateIndex
CREATE INDEX "EmployeeLeave_status_idx" ON "EmployeeLeave"("status");

-- CreateIndex
CREATE INDEX "EmployeeLeave_leaveTypeId_idx" ON "EmployeeLeave"("leaveTypeId");

-- CreateIndex
CREATE INDEX "EmployeeProjectAssignment_employeeId_startDate_idx" ON "EmployeeProjectAssignment"("employeeId", "startDate");

-- CreateIndex
CREATE INDEX "EmployeeProjectAssignment_project_idx" ON "EmployeeProjectAssignment"("project");

-- CreateIndex
CREATE INDEX "UserProjectAccess_project_idx" ON "UserProjectAccess"("project");

-- CreateIndex
CREATE UNIQUE INDEX "UserProjectAccess_userId_project_key" ON "UserProjectAccess"("userId", "project");

-- CreateIndex
CREATE INDEX "Payroll_employeeId_periodStart_idx" ON "Payroll"("employeeId", "periodStart");

-- CreateIndex
CREATE INDEX "Payroll_status_idx" ON "Payroll"("status");

-- CreateIndex
CREATE INDEX "Payroll_walletId_idx" ON "Payroll"("walletId");

-- CreateIndex
CREATE UNIQUE INDEX "Payroll_employeeId_periodStart_periodEnd_key" ON "Payroll"("employeeId", "periodStart", "periodEnd");

-- CreateIndex
CREATE INDEX "PayrollLineProjectAllocation_payrollId_idx" ON "PayrollLineProjectAllocation"("payrollId");

-- CreateIndex
CREATE INDEX "PayrollPayment_payrollId_idx" ON "PayrollPayment"("payrollId");

-- CreateIndex
CREATE INDEX "PayrollPayment_paidAt_idx" ON "PayrollPayment"("paidAt");

-- CreateIndex
CREATE INDEX "PayrollPayment_walletId_idx" ON "PayrollPayment"("walletId");

-- CreateIndex
CREATE INDEX "PayrollAdjustment_employeeId_createdAt_idx" ON "PayrollAdjustment"("employeeId", "createdAt");

-- CreateIndex
CREATE INDEX "PayrollAdjustment_payrollId_idx" ON "PayrollAdjustment"("payrollId");

-- CreateIndex
CREATE INDEX "PayrollAdjustment_kind_idx" ON "PayrollAdjustment"("kind");

-- CreateIndex
CREATE INDEX "AccountingEntry_type_idx" ON "AccountingEntry"("type");

-- CreateIndex
CREATE INDEX "AccountingEntry_payrollId_idx" ON "AccountingEntry"("payrollId");

-- CreateIndex
CREATE INDEX "AccountingEntry_cashTransactionId_idx" ON "AccountingEntry"("cashTransactionId");

-- CreateIndex
CREATE INDEX "AccountingEntry_walletId_idx" ON "AccountingEntry"("walletId");

-- CreateIndex
CREATE INDEX "AccountingEntry_postedAt_idx" ON "AccountingEntry"("postedAt");

-- CreateIndex
CREATE INDEX "PayrollLine_payrollId_idx" ON "PayrollLine"("payrollId");

-- CreateIndex
CREATE INDEX "PayrollLine_employeeId_idx" ON "PayrollLine"("employeeId");

-- CreateIndex
CREATE INDEX "PayrollAdvanceAllocation_payrollId_idx" ON "PayrollAdvanceAllocation"("payrollId");

-- CreateIndex
CREATE INDEX "PayrollAdvanceAllocation_cashTransactionId_idx" ON "PayrollAdvanceAllocation"("cashTransactionId");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollAdvanceAllocation_payrollId_cashTransactionId_key" ON "PayrollAdvanceAllocation"("payrollId", "cashTransactionId");

-- CreateIndex
CREATE INDEX "PayrollLoanAllocation_payrollId_idx" ON "PayrollLoanAllocation"("payrollId");

-- CreateIndex
CREATE INDEX "PayrollLoanAllocation_loanId_idx" ON "PayrollLoanAllocation"("loanId");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollLoanAllocation_payrollId_loanId_key" ON "PayrollLoanAllocation"("payrollId", "loanId");

-- CreateIndex
CREATE INDEX "Loan_employeeId_idx" ON "Loan"("employeeId");

-- CreateIndex
CREATE INDEX "Loan_status_idx" ON "Loan"("status");

-- CreateIndex
CREATE INDEX "Loan_approvalStatus_idx" ON "Loan"("approvalStatus");

-- CreateIndex
CREATE INDEX "PayrollAuditLog_payrollId_createdAt_idx" ON "PayrollAuditLog"("payrollId", "createdAt");

-- CreateIndex
CREATE INDEX "PayrollAuditLog_employeeId_createdAt_idx" ON "PayrollAuditLog"("employeeId", "createdAt");

-- CreateIndex
CREATE INDEX "PayrollAuditLog_userId_idx" ON "PayrollAuditLog"("userId");

-- CreateIndex
CREATE INDEX "EmployeeAuditEvent_employeeId_createdAt_idx" ON "EmployeeAuditEvent"("employeeId", "createdAt");

-- CreateIndex
CREATE INDEX "EmployeeAuditEvent_action_idx" ON "EmployeeAuditEvent"("action");

-- CreateIndex
CREATE INDEX "Attendance_employeeId_idx" ON "Attendance"("employeeId");

-- CreateIndex
CREATE INDEX "Attendance_date_idx" ON "Attendance"("date");

-- CreateIndex
CREATE INDEX "Attendance_status_idx" ON "Attendance"("status");

-- CreateIndex
CREATE INDEX "Attendance_createdBy_idx" ON "Attendance"("createdBy");

-- CreateIndex
CREATE INDEX "Attendance_approvalStatus_idx" ON "Attendance"("approvalStatus");

-- CreateIndex
CREATE INDEX "Attendance_approvalStatus_createdAt_idx" ON "Attendance"("approvalStatus", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Attendance_employeeId_date_key" ON "Attendance"("employeeId", "date");

-- CreateIndex
CREATE INDEX "Expense_expenseDate_idx" ON "Expense"("expenseDate");

-- CreateIndex
CREATE INDEX "Expense_category_idx" ON "Expense"("category");

-- CreateIndex
CREATE INDEX "Expense_createdBy_idx" ON "Expense"("createdBy");

-- CreateIndex
CREATE INDEX "Expense_paidById_idx" ON "Expense"("paidById");

-- CreateIndex
CREATE INDEX "Expense_paidToId_idx" ON "Expense"("paidToId");

-- CreateIndex
CREATE INDEX "Expense_paidToContractorId_idx" ON "Expense"("paidToContractorId");

-- CreateIndex
CREATE INDEX "Expense_paidByContractorId_idx" ON "Expense"("paidByContractorId");

-- CreateIndex
CREATE INDEX "Expense_paymentMethod_idx" ON "Expense"("paymentMethod");

-- CreateIndex
CREATE INDEX "Expense_amount_idx" ON "Expense"("amount");

-- CreateIndex
CREATE INDEX "Expense_title_idx" ON "Expense"("title");

-- CreateIndex
CREATE INDEX "Expense_paidBy_idx" ON "Expense"("paidBy");

-- CreateIndex
CREATE INDEX "Expense_paidTo_idx" ON "Expense"("paidTo");

-- CreateIndex
CREATE INDEX "Expense_category_expenseDate_idx" ON "Expense"("category", "expenseDate");

-- CreateIndex
CREATE INDEX "Expense_approvalStatus_idx" ON "Expense"("approvalStatus");

-- CreateIndex
CREATE INDEX "Expense_approvalStatus_createdAt_idx" ON "Expense"("approvalStatus", "createdAt");

-- CreateIndex
CREATE INDEX "Expense_approvalStatus_expenseDate_idx" ON "Expense"("approvalStatus", "expenseDate");

-- CreateIndex
CREATE INDEX "Expense_approvalStatus_category_idx" ON "Expense"("approvalStatus", "category");

-- CreateIndex
CREATE INDEX "Expense_paidToId_expenseDate_idx" ON "Expense"("paidToId", "expenseDate");

-- CreateIndex
CREATE INDEX "Expense_approvalStatus_paidToContractorId_expenseDate_idx" ON "Expense"("approvalStatus", "paidToContractorId", "expenseDate");

-- CreateIndex
CREATE INDEX "Expense_approvalStatus_createdBy_expenseDate_idx" ON "Expense"("approvalStatus", "createdBy", "expenseDate");

-- CreateIndex
CREATE INDEX "Expense_payrollId_idx" ON "Expense"("payrollId");

-- CreateIndex
CREATE INDEX "Expense_walletId_idx" ON "Expense"("walletId");

-- CreateIndex
CREATE INDEX "Expense_assetId_idx" ON "Expense"("assetId");

-- CreateIndex
CREATE INDEX "Expense_fuelTransactionId_idx" ON "Expense"("fuelTransactionId");

-- CreateIndex
CREATE INDEX "Expense_paidById_reimbursedAt_idx" ON "Expense"("paidById", "reimbursedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Contractor_contractorNumber_key" ON "Contractor"("contractorNumber");

-- CreateIndex
CREATE INDEX "Contractor_phoneNumber_idx" ON "Contractor"("phoneNumber");

-- CreateIndex
CREATE INDEX "Contractor_nationalId_idx" ON "Contractor"("nationalId");

-- CreateIndex
CREATE INDEX "Contractor_status_idx" ON "Contractor"("status");

-- CreateIndex
CREATE INDEX "Contractor_createdBy_idx" ON "Contractor"("createdBy");

-- CreateIndex
CREATE UNIQUE INDEX "ContractorContract_contractNumber_key" ON "ContractorContract"("contractNumber");

-- CreateIndex
CREATE INDEX "ContractorContract_contractorId_idx" ON "ContractorContract"("contractorId");

-- CreateIndex
CREATE INDEX "ContractorContract_status_idx" ON "ContractorContract"("status");

-- CreateIndex
CREATE INDEX "ContractorContract_projectName_idx" ON "ContractorContract"("projectName");

-- CreateIndex
CREATE INDEX "ContractRate_contractId_label_idx" ON "ContractRate"("contractId", "label");

-- CreateIndex
CREATE INDEX "ContractRate_contractId_isDefault_idx" ON "ContractRate"("contractId", "isDefault");

-- CreateIndex
CREATE INDEX "ContractVariation_contractId_status_idx" ON "ContractVariation"("contractId", "status");

-- CreateIndex
CREATE INDEX "ContractScheduleItem_contractId_dueDate_idx" ON "ContractScheduleItem"("contractId", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "ContractScheduleItem_contractId_periodLabel_key" ON "ContractScheduleItem"("contractId", "periodLabel");

-- CreateIndex
CREATE UNIQUE INDEX "ContractorClaim_claimNumber_key" ON "ContractorClaim"("claimNumber");

-- CreateIndex
CREATE INDEX "ContractorClaim_contractorId_idx" ON "ContractorClaim"("contractorId");

-- CreateIndex
CREATE INDEX "ContractorClaim_contractId_idx" ON "ContractorClaim"("contractId");

-- CreateIndex
CREATE INDEX "ContractorClaim_status_idx" ON "ContractorClaim"("status");

-- CreateIndex
CREATE INDEX "ContractorClaim_contractorId_status_periodEnd_idx" ON "ContractorClaim"("contractorId", "status", "periodEnd");

-- CreateIndex
CREATE INDEX "ContractorClaim_approvalStatus_createdBy_idx" ON "ContractorClaim"("approvalStatus", "createdBy");

-- CreateIndex
CREATE INDEX "ContractorClaimLine_claimId_idx" ON "ContractorClaimLine"("claimId");

-- CreateIndex
CREATE INDEX "ContractorClaimLine_timesheetId_idx" ON "ContractorClaimLine"("timesheetId");

-- CreateIndex
CREATE UNIQUE INDEX "ContractorDeduction_supplySettlementId_key" ON "ContractorDeduction"("supplySettlementId");

-- CreateIndex
CREATE INDEX "ContractorDeduction_claimId_idx" ON "ContractorDeduction"("claimId");

-- CreateIndex
CREATE INDEX "RetentionRelease_claimId_idx" ON "RetentionRelease"("claimId");

-- CreateIndex
CREATE UNIQUE INDEX "ContractorAdvance_advanceNumber_key" ON "ContractorAdvance"("advanceNumber");

-- CreateIndex
CREATE INDEX "ContractorAdvance_contractorId_idx" ON "ContractorAdvance"("contractorId");

-- CreateIndex
CREATE INDEX "ContractorAdvance_status_idx" ON "ContractorAdvance"("status");

-- CreateIndex
CREATE INDEX "AdvanceRecovery_advanceId_idx" ON "AdvanceRecovery"("advanceId");

-- CreateIndex
CREATE INDEX "AdvanceRecovery_claimId_idx" ON "AdvanceRecovery"("claimId");

-- CreateIndex
CREATE UNIQUE INDEX "ContractorPayment_paymentNumber_key" ON "ContractorPayment"("paymentNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ContractorPayment_idempotencyKey_key" ON "ContractorPayment"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ContractorPayment_contractorId_idx" ON "ContractorPayment"("contractorId");

-- CreateIndex
CREATE INDEX "ContractorPayment_status_idx" ON "ContractorPayment"("status");

-- CreateIndex
CREATE INDEX "PaymentAllocation_paymentId_idx" ON "PaymentAllocation"("paymentId");

-- CreateIndex
CREATE INDEX "PaymentAllocation_claimId_idx" ON "PaymentAllocation"("claimId");

-- CreateIndex
CREATE INDEX "ContractorContact_contractorId_idx" ON "ContractorContact"("contractorId");

-- CreateIndex
CREATE INDEX "ContractorContact_phone_idx" ON "ContractorContact"("phone");

-- CreateIndex
CREATE INDEX "ContractorBankAccount_contractorId_idx" ON "ContractorBankAccount"("contractorId");

-- CreateIndex
CREATE INDEX "ContractorBankAccount_accountNumber_idx" ON "ContractorBankAccount"("accountNumber");

-- CreateIndex
CREATE INDEX "ContractorDocument_contractorId_idx" ON "ContractorDocument"("contractorId");

-- CreateIndex
CREATE INDEX "ContractorDocument_docType_idx" ON "ContractorDocument"("docType");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAuthorization_authorizationNumber_key" ON "PaymentAuthorization"("authorizationNumber");

-- CreateIndex
CREATE INDEX "PaymentAuthorization_contractorId_idx" ON "PaymentAuthorization"("contractorId");

-- CreateIndex
CREATE INDEX "PaymentAuthorization_validFrom_validTo_idx" ON "PaymentAuthorization"("validFrom", "validTo");

-- CreateIndex
CREATE INDEX "ContractorLedgerEntry_contractorId_occurredAt_idx" ON "ContractorLedgerEntry"("contractorId", "occurredAt");

-- CreateIndex
CREATE INDEX "ContractorLedgerEntry_claimId_idx" ON "ContractorLedgerEntry"("claimId");

-- CreateIndex
CREATE INDEX "ContractorLedgerEntry_paymentId_idx" ON "ContractorLedgerEntry"("paymentId");

-- CreateIndex
CREATE INDEX "ContractorLedgerEntry_advanceId_idx" ON "ContractorLedgerEntry"("advanceId");

-- CreateIndex
CREATE INDEX "Timesheet_contractorId_date_idx" ON "Timesheet"("contractorId", "date");

-- CreateIndex
CREATE INDEX "Timesheet_machineryId_idx" ON "Timesheet"("machineryId");

-- CreateIndex
CREATE INDEX "Timesheet_machineryId_date_idx" ON "Timesheet"("machineryId", "date");

-- CreateIndex
CREATE INDEX "Timesheet_contractId_idx" ON "Timesheet"("contractId");

-- CreateIndex
CREATE INDEX "Timesheet_approvedBy_idx" ON "Timesheet"("approvedBy");

-- CreateIndex
CREATE INDEX "Timesheet_createdBy_idx" ON "Timesheet"("createdBy");

-- CreateIndex
CREATE INDEX "Timesheet_approvalStatus_idx" ON "Timesheet"("approvalStatus");

-- CreateIndex
CREATE INDEX "Timesheet_approvalStatus_createdAt_idx" ON "Timesheet"("approvalStatus", "createdAt");

-- CreateIndex
CREATE INDEX "Timesheet_approvalStatus_contractorId_date_idx" ON "Timesheet"("approvalStatus", "contractorId", "date");

-- CreateIndex
CREATE INDEX "Timesheet_approvalStatus_machineryId_date_idx" ON "Timesheet"("approvalStatus", "machineryId", "date");

-- CreateIndex
CREATE INDEX "Timesheet_approvalStatus_createdBy_idx" ON "Timesheet"("approvalStatus", "createdBy");

-- CreateIndex
CREATE INDEX "FuelUsage_contractorId_date_idx" ON "FuelUsage"("contractorId", "date");

-- CreateIndex
CREATE INDEX "FuelUsage_machineryId_idx" ON "FuelUsage"("machineryId");

-- CreateIndex
CREATE INDEX "FuelUsage_machineryId_date_idx" ON "FuelUsage"("machineryId", "date");

-- CreateIndex
CREATE INDEX "FuelUsage_linkedExpenseId_idx" ON "FuelUsage"("linkedExpenseId");

-- CreateIndex
CREATE INDEX "FuelUsage_fuelTransactionId_idx" ON "FuelUsage"("fuelTransactionId");

-- CreateIndex
CREATE INDEX "FuelUsage_createdBy_idx" ON "FuelUsage"("createdBy");

-- CreateIndex
CREATE INDEX "FuelUsage_approvalStatus_idx" ON "FuelUsage"("approvalStatus");

-- CreateIndex
CREATE INDEX "FuelUsage_approvalStatus_createdAt_idx" ON "FuelUsage"("approvalStatus", "createdAt");

-- CreateIndex
CREATE INDEX "FuelUsage_approvalStatus_contractorId_date_idx" ON "FuelUsage"("approvalStatus", "contractorId", "date");

-- CreateIndex
CREATE INDEX "FuelUsage_approvalStatus_machineryId_date_idx" ON "FuelUsage"("approvalStatus", "machineryId", "date");

-- CreateIndex
CREATE INDEX "FuelUsage_approvalStatus_createdBy_idx" ON "FuelUsage"("approvalStatus", "createdBy");

-- CreateIndex
CREATE INDEX "Machinery_assignedContractorId_idx" ON "Machinery"("assignedContractorId");

-- CreateIndex
CREATE INDEX "Machinery_plateNumber_idx" ON "Machinery"("plateNumber");

-- CreateIndex
CREATE INDEX "Machinery_status_idx" ON "Machinery"("status");

-- CreateIndex
CREATE INDEX "Machinery_createdBy_idx" ON "Machinery"("createdBy");

-- CreateIndex
CREATE INDEX "MachineryRate_machineryId_idx" ON "MachineryRate"("machineryId");

-- CreateIndex
CREATE INDEX "MachineryAssignment_machineryId_startDate_idx" ON "MachineryAssignment"("machineryId", "startDate");

-- CreateIndex
CREATE INDEX "MachineryAssignment_contractorId_idx" ON "MachineryAssignment"("contractorId");

-- CreateIndex
CREATE INDEX "MachineryAssignment_contractId_idx" ON "MachineryAssignment"("contractId");

-- CreateIndex
CREATE INDEX "MachineryDailyLog_machineryId_date_idx" ON "MachineryDailyLog"("machineryId", "date");

-- CreateIndex
CREATE INDEX "MachineryDailyLog_contractId_idx" ON "MachineryDailyLog"("contractId");

-- CreateIndex
CREATE INDEX "MachineryDailyLog_flagged_idx" ON "MachineryDailyLog"("flagged");

-- CreateIndex
CREATE UNIQUE INDEX "MachineryDailyLog_machineryId_date_key" ON "MachineryDailyLog"("machineryId", "date");

-- CreateIndex
CREATE INDEX "DowntimeRecord_machineryId_start_idx" ON "DowntimeRecord"("machineryId", "start");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeCashAccount_employeeId_key" ON "EmployeeCashAccount"("employeeId");

-- CreateIndex
CREATE INDEX "CashTransaction_employeeId_idx" ON "CashTransaction"("employeeId");

-- CreateIndex
CREATE INDEX "CashTransaction_type_idx" ON "CashTransaction"("type");

-- CreateIndex
CREATE INDEX "CashTransaction_createdBy_idx" ON "CashTransaction"("createdBy");

-- CreateIndex
CREATE INDEX "CashTransaction_createdAt_idx" ON "CashTransaction"("createdAt");

-- CreateIndex
CREATE INDEX "CashTransaction_dueDate_idx" ON "CashTransaction"("dueDate");

-- CreateIndex
CREATE INDEX "CashTransaction_approvalStatus_idx" ON "CashTransaction"("approvalStatus");

-- CreateIndex
CREATE INDEX "CashTransaction_approvalStatus_createdAt_idx" ON "CashTransaction"("approvalStatus", "createdAt");

-- CreateIndex
CREATE INDEX "CashTransaction_payrollId_idx" ON "CashTransaction"("payrollId");

-- CreateIndex
CREATE INDEX "CashTransaction_walletId_idx" ON "CashTransaction"("walletId");

-- CreateIndex
CREATE INDEX "Wallet_isActive_idx" ON "Wallet"("isActive");

-- CreateIndex
CREATE INDEX "WalletEmployee_walletId_idx" ON "WalletEmployee"("walletId");

-- CreateIndex
CREATE INDEX "WalletEmployee_employeeId_idx" ON "WalletEmployee"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "WalletEmployee_walletId_employeeId_key" ON "WalletEmployee"("walletId", "employeeId");

-- CreateIndex
CREATE INDEX "WalletUser_walletId_idx" ON "WalletUser"("walletId");

-- CreateIndex
CREATE INDEX "WalletUser_userId_idx" ON "WalletUser"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "WalletUser_walletId_userId_key" ON "WalletUser"("walletId", "userId");

-- CreateIndex
CREATE INDEX "WalletTransaction_walletId_idx" ON "WalletTransaction"("walletId");

-- CreateIndex
CREATE INDEX "WalletTransaction_walletId_createdAt_idx" ON "WalletTransaction"("walletId", "createdAt");

-- CreateIndex
CREATE INDEX "WalletTransaction_type_idx" ON "WalletTransaction"("type");

-- CreateIndex
CREATE INDEX "WalletTransaction_payrollId_idx" ON "WalletTransaction"("payrollId");

-- CreateIndex
CREATE INDEX "WalletTransaction_expenseId_idx" ON "WalletTransaction"("expenseId");

-- CreateIndex
CREATE INDEX "Transfer_fromEmployeeId_idx" ON "Transfer"("fromEmployeeId");

-- CreateIndex
CREATE INDEX "Transfer_toEmployeeId_idx" ON "Transfer"("toEmployeeId");

-- CreateIndex
CREATE INDEX "Transfer_createdBy_idx" ON "Transfer"("createdBy");

-- CreateIndex
CREATE INDEX "Transfer_approvalStatus_idx" ON "Transfer"("approvalStatus");

-- CreateIndex
CREATE INDEX "Transfer_approvalStatus_createdAt_idx" ON "Transfer"("approvalStatus", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_entity_entityId_idx" ON "AuditLog"("entity", "entityId");

-- CreateIndex
CREATE INDEX "AuditLog_userId_idx" ON "AuditLog"("userId");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_action_idx" ON "AuditLog"("action");

-- CreateIndex
CREATE INDEX "Asset_assignedToId_idx" ON "Asset"("assignedToId");

-- CreateIndex
CREATE INDEX "Asset_category_idx" ON "Asset"("category");

-- CreateIndex
CREATE INDEX "Asset_status_idx" ON "Asset"("status");

-- CreateIndex
CREATE INDEX "Asset_serialNumber_idx" ON "Asset"("serialNumber");

-- CreateIndex
CREATE INDEX "Asset_plateNumber_idx" ON "Asset"("plateNumber");

-- CreateIndex
CREATE INDEX "Asset_createdBy_idx" ON "Asset"("createdBy");

-- CreateIndex
CREATE INDEX "FuelTransaction_type_idx" ON "FuelTransaction"("type");

-- CreateIndex
CREATE INDEX "FuelTransaction_fuelType_idx" ON "FuelTransaction"("fuelType");

-- CreateIndex
CREATE INDEX "FuelTransaction_assetId_idx" ON "FuelTransaction"("assetId");

-- CreateIndex
CREATE INDEX "FuelTransaction_containerId_idx" ON "FuelTransaction"("containerId");

-- CreateIndex
CREATE INDEX "FuelTransaction_contractorId_idx" ON "FuelTransaction"("contractorId");

-- CreateIndex
CREATE INDEX "FuelTransaction_machineryId_idx" ON "FuelTransaction"("machineryId");

-- CreateIndex
CREATE INDEX "FuelTransaction_date_idx" ON "FuelTransaction"("date");

-- CreateIndex
CREATE INDEX "FuelTransaction_createdBy_idx" ON "FuelTransaction"("createdBy");

-- CreateIndex
CREATE INDEX "MaintenanceRecord_assetId_idx" ON "MaintenanceRecord"("assetId");

-- CreateIndex
CREATE INDEX "MaintenanceRecord_serviceDate_idx" ON "MaintenanceRecord"("serviceDate");

-- CreateIndex
CREATE INDEX "MaintenanceRecord_createdBy_idx" ON "MaintenanceRecord"("createdBy");

-- CreateIndex
CREATE INDEX "AssetLog_assetId_idx" ON "AssetLog"("assetId");

-- CreateIndex
CREATE INDEX "AssetLog_operatorId_idx" ON "AssetLog"("operatorId");

-- CreateIndex
CREATE INDEX "AssetLog_date_idx" ON "AssetLog"("date");

-- CreateIndex
CREATE INDEX "AssetLog_status_idx" ON "AssetLog"("status");

-- CreateIndex
CREATE INDEX "AssetLog_approvedById_idx" ON "AssetLog"("approvedById");

-- CreateIndex
CREATE INDEX "AssetLog_createdBy_idx" ON "AssetLog"("createdBy");

-- CreateIndex
CREATE INDEX "AssetLog_approvalStatus_idx" ON "AssetLog"("approvalStatus");

-- CreateIndex
CREATE INDEX "AssetLog_approvalStatus_createdAt_idx" ON "AssetLog"("approvalStatus", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "UnitOfMeasure_code_key" ON "UnitOfMeasure"("code");

-- CreateIndex
CREATE INDEX "UnitOfMeasure_isActive_idx" ON "UnitOfMeasure"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryCategory_code_key" ON "InventoryCategory"("code");

-- CreateIndex
CREATE INDEX "InventoryCategory_parentId_idx" ON "InventoryCategory"("parentId");

-- CreateIndex
CREATE INDEX "InventoryCategory_isActive_idx" ON "InventoryCategory"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "Warehouse_code_key" ON "Warehouse"("code");

-- CreateIndex
CREATE INDEX "Warehouse_warehouseType_idx" ON "Warehouse"("warehouseType");

-- CreateIndex
CREATE INDEX "Warehouse_isActive_idx" ON "Warehouse"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryItem_itemCode_key" ON "InventoryItem"("itemCode");

-- CreateIndex
CREATE INDEX "InventoryItem_categoryId_idx" ON "InventoryItem"("categoryId");

-- CreateIndex
CREATE INDEX "InventoryItem_nature_idx" ON "InventoryItem"("nature");

-- CreateIndex
CREATE INDEX "InventoryItem_useArea_idx" ON "InventoryItem"("useArea");

-- CreateIndex
CREATE INDEX "InventoryItem_isActive_idx" ON "InventoryItem"("isActive");

-- CreateIndex
CREATE INDEX "InventoryItem_name_idx" ON "InventoryItem"("name");

-- CreateIndex
CREATE INDEX "MachineryCompatibility_itemId_idx" ON "MachineryCompatibility"("itemId");

-- CreateIndex
CREATE INDEX "MachineryCompatibility_machineryId_idx" ON "MachineryCompatibility"("machineryId");

-- CreateIndex
CREATE UNIQUE INDEX "StockTransaction_txnNumber_key" ON "StockTransaction"("txnNumber");

-- CreateIndex
CREATE UNIQUE INDEX "StockTransaction_idempotencyKey_key" ON "StockTransaction"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "StockTransaction_reversalOfId_key" ON "StockTransaction"("reversalOfId");

-- CreateIndex
CREATE UNIQUE INDEX "StockTransaction_approvedPostingId_key" ON "StockTransaction"("approvedPostingId");

-- CreateIndex
CREATE INDEX "StockTransaction_itemId_warehouseId_idx" ON "StockTransaction"("itemId", "warehouseId");

-- CreateIndex
CREATE INDEX "StockTransaction_itemId_idx" ON "StockTransaction"("itemId");

-- CreateIndex
CREATE INDEX "StockTransaction_warehouseId_idx" ON "StockTransaction"("warehouseId");

-- CreateIndex
CREATE INDEX "StockTransaction_type_idx" ON "StockTransaction"("type");

-- CreateIndex
CREATE INDEX "StockTransaction_status_idx" ON "StockTransaction"("status");

-- CreateIndex
CREATE INDEX "StockTransaction_postedAt_idx" ON "StockTransaction"("postedAt");

-- CreateIndex
CREATE INDEX "StockTransaction_transferGroupId_idx" ON "StockTransaction"("transferGroupId");

-- CreateIndex
CREATE INDEX "InventoryBalance_warehouseId_idx" ON "InventoryBalance"("warehouseId");

-- CreateIndex
CREATE INDEX "InventoryBalance_itemId_idx" ON "InventoryBalance"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryBalance_itemId_warehouseId_key" ON "InventoryBalance"("itemId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "MachinerySupply_supplyNumber_key" ON "MachinerySupply"("supplyNumber");

-- CreateIndex
CREATE UNIQUE INDEX "MachinerySupply_stockTransactionId_key" ON "MachinerySupply"("stockTransactionId");

-- CreateIndex
CREATE UNIQUE INDEX "MachinerySupply_reversalOfId_key" ON "MachinerySupply"("reversalOfId");

-- CreateIndex
CREATE INDEX "MachinerySupply_machineryId_idx" ON "MachinerySupply"("machineryId");

-- CreateIndex
CREATE INDEX "MachinerySupply_contractorId_idx" ON "MachinerySupply"("contractorId");

-- CreateIndex
CREATE INDEX "MachinerySupply_itemId_idx" ON "MachinerySupply"("itemId");

-- CreateIndex
CREATE INDEX "MachinerySupply_supplyType_idx" ON "MachinerySupply"("supplyType");

-- CreateIndex
CREATE INDEX "MachinerySupply_issueDate_idx" ON "MachinerySupply"("issueDate");

-- CreateIndex
CREATE INDEX "MachinerySupply_settlementStatus_idx" ON "MachinerySupply"("settlementStatus");

-- CreateIndex
CREATE UNIQUE INDEX "SupplySettlement_machinerySupplyId_key" ON "SupplySettlement"("machinerySupplyId");

-- CreateIndex
CREATE UNIQUE INDEX "SupplySettlement_fuelTransactionId_key" ON "SupplySettlement"("fuelTransactionId");

-- CreateIndex
CREATE INDEX "SupplySettlement_contractorId_idx" ON "SupplySettlement"("contractorId");

-- CreateIndex
CREATE INDEX "SupplySettlement_claimId_idx" ON "SupplySettlement"("claimId");

-- CreateIndex
CREATE INDEX "SupplySettlement_status_idx" ON "SupplySettlement"("status");

-- CreateIndex
CREATE INDEX "SupplySettlement_sourceType_idx" ON "SupplySettlement"("sourceType");

-- CreateIndex
CREATE UNIQUE INDEX "InstallationRecord_machinerySupplyId_key" ON "InstallationRecord"("machinerySupplyId");

-- CreateIndex
CREATE INDEX "InstallationRecord_machineryId_idx" ON "InstallationRecord"("machineryId");

-- CreateIndex
CREATE INDEX "InstallationRecord_itemId_idx" ON "InstallationRecord"("itemId");

-- CreateIndex
CREATE INDEX "InstallationRecord_nextDueMeter_idx" ON "InstallationRecord"("nextDueMeter");

-- CreateIndex
CREATE INDEX "InstallationRecord_nextDueDate_idx" ON "InstallationRecord"("nextDueDate");

-- AddForeignKey
ALTER TABLE "RecordAccess" ADD CONSTRAINT "RecordAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "Permission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserPermission" ADD CONSTRAINT "UserPermission_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserPermission" ADD CONSTRAINT "UserPermission_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "Permission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_supervisorId_fkey" FOREIGN KEY ("supervisorId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryHistory" ADD CONSTRAINT "SalaryHistory_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryHistory" ADD CONSTRAINT "SalaryHistory_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeContract" ADD CONSTRAINT "EmployeeContract_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeContract" ADD CONSTRAINT "EmployeeContract_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePositionHistory" ADD CONSTRAINT "EmployeePositionHistory_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePositionHistory" ADD CONSTRAINT "EmployeePositionHistory_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeDocument" ADD CONSTRAINT "EmployeeDocument_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeDocument" ADD CONSTRAINT "EmployeeDocument_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeLeave" ADD CONSTRAINT "EmployeeLeave_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeLeave" ADD CONSTRAINT "EmployeeLeave_leaveTypeId_fkey" FOREIGN KEY ("leaveTypeId") REFERENCES "EmployeeLeaveType"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeLeave" ADD CONSTRAINT "EmployeeLeave_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeLeave" ADD CONSTRAINT "EmployeeLeave_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeProjectAssignment" ADD CONSTRAINT "EmployeeProjectAssignment_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeProjectAssignment" ADD CONSTRAINT "EmployeeProjectAssignment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserProjectAccess" ADD CONSTRAINT "UserProjectAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserProjectAccess" ADD CONSTRAINT "UserProjectAccess_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payroll" ADD CONSTRAINT "Payroll_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payroll" ADD CONSTRAINT "Payroll_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payroll" ADD CONSTRAINT "Payroll_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payroll" ADD CONSTRAINT "Payroll_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollLineProjectAllocation" ADD CONSTRAINT "PayrollLineProjectAllocation_payrollId_fkey" FOREIGN KEY ("payrollId") REFERENCES "Payroll"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollPayment" ADD CONSTRAINT "PayrollPayment_payrollId_fkey" FOREIGN KEY ("payrollId") REFERENCES "Payroll"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollPayment" ADD CONSTRAINT "PayrollPayment_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollPayment" ADD CONSTRAINT "PayrollPayment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollAdjustment" ADD CONSTRAINT "PayrollAdjustment_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollAdjustment" ADD CONSTRAINT "PayrollAdjustment_payrollId_fkey" FOREIGN KEY ("payrollId") REFERENCES "Payroll"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollAdjustment" ADD CONSTRAINT "PayrollAdjustment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountingEntry" ADD CONSTRAINT "AccountingEntry_payrollId_fkey" FOREIGN KEY ("payrollId") REFERENCES "Payroll"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountingEntry" ADD CONSTRAINT "AccountingEntry_cashTransactionId_fkey" FOREIGN KEY ("cashTransactionId") REFERENCES "CashTransaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountingEntry" ADD CONSTRAINT "AccountingEntry_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountingEntry" ADD CONSTRAINT "AccountingEntry_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountingEntry" ADD CONSTRAINT "AccountingEntry_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "AccountingEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountingEntry" ADD CONSTRAINT "AccountingEntry_postedById_fkey" FOREIGN KEY ("postedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollLine" ADD CONSTRAINT "PayrollLine_payrollId_fkey" FOREIGN KEY ("payrollId") REFERENCES "Payroll"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollLine" ADD CONSTRAINT "PayrollLine_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollAdvanceAllocation" ADD CONSTRAINT "PayrollAdvanceAllocation_payrollId_fkey" FOREIGN KEY ("payrollId") REFERENCES "Payroll"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollAdvanceAllocation" ADD CONSTRAINT "PayrollAdvanceAllocation_cashTransactionId_fkey" FOREIGN KEY ("cashTransactionId") REFERENCES "CashTransaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollLoanAllocation" ADD CONSTRAINT "PayrollLoanAllocation_payrollId_fkey" FOREIGN KEY ("payrollId") REFERENCES "Payroll"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollLoanAllocation" ADD CONSTRAINT "PayrollLoanAllocation_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "Loan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Loan" ADD CONSTRAINT "Loan_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Loan" ADD CONSTRAINT "Loan_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollAuditLog" ADD CONSTRAINT "PayrollAuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeAuditEvent" ADD CONSTRAINT "EmployeeAuditEvent_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeAuditEvent" ADD CONSTRAINT "EmployeeAuditEvent_performedById_fkey" FOREIGN KEY ("performedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_reimbursementTransactionId_fkey" FOREIGN KEY ("reimbursementTransactionId") REFERENCES "CashTransaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_payrollId_fkey" FOREIGN KEY ("payrollId") REFERENCES "Payroll"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_paidById_fkey" FOREIGN KEY ("paidById") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_paidToId_fkey" FOREIGN KEY ("paidToId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_paidToContractorId_fkey" FOREIGN KEY ("paidToContractorId") REFERENCES "Contractor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_paidByContractorId_fkey" FOREIGN KEY ("paidByContractorId") REFERENCES "Contractor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_fuelTransactionId_fkey" FOREIGN KEY ("fuelTransactionId") REFERENCES "FuelTransaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Contractor" ADD CONSTRAINT "Contractor_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorContract" ADD CONSTRAINT "ContractorContract_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorContract" ADD CONSTRAINT "ContractorContract_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractRate" ADD CONSTRAINT "ContractRate_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "ContractorContract"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractRate" ADD CONSTRAINT "ContractRate_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractRate" ADD CONSTRAINT "ContractRate_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractVariation" ADD CONSTRAINT "ContractVariation_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "ContractorContract"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractVariation" ADD CONSTRAINT "ContractVariation_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractVariation" ADD CONSTRAINT "ContractVariation_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractScheduleItem" ADD CONSTRAINT "ContractScheduleItem_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "ContractorContract"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractScheduleItem" ADD CONSTRAINT "ContractScheduleItem_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ContractorClaim"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorClaim" ADD CONSTRAINT "ContractorClaim_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorClaim" ADD CONSTRAINT "ContractorClaim_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "ContractorContract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorClaim" ADD CONSTRAINT "ContractorClaim_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorClaim" ADD CONSTRAINT "ContractorClaim_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorClaimLine" ADD CONSTRAINT "ContractorClaimLine_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ContractorClaim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorDeduction" ADD CONSTRAINT "ContractorDeduction_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ContractorClaim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorDeduction" ADD CONSTRAINT "ContractorDeduction_supplySettlementId_fkey" FOREIGN KEY ("supplySettlementId") REFERENCES "SupplySettlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetentionRelease" ADD CONSTRAINT "RetentionRelease_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ContractorClaim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorAdvance" ADD CONSTRAINT "ContractorAdvance_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdvanceRecovery" ADD CONSTRAINT "AdvanceRecovery_advanceId_fkey" FOREIGN KEY ("advanceId") REFERENCES "ContractorAdvance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdvanceRecovery" ADD CONSTRAINT "AdvanceRecovery_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ContractorClaim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorPayment" ADD CONSTRAINT "ContractorPayment_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorPayment" ADD CONSTRAINT "ContractorPayment_paymentAuthorizationId_fkey" FOREIGN KEY ("paymentAuthorizationId") REFERENCES "PaymentAuthorization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentAllocation" ADD CONSTRAINT "PaymentAllocation_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "ContractorPayment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentAllocation" ADD CONSTRAINT "PaymentAllocation_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ContractorClaim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorContact" ADD CONSTRAINT "ContractorContact_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorBankAccount" ADD CONSTRAINT "ContractorBankAccount_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorDocument" ADD CONSTRAINT "ContractorDocument_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentAuthorization" ADD CONSTRAINT "PaymentAuthorization_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorLedgerEntry" ADD CONSTRAINT "ContractorLedgerEntry_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Timesheet" ADD CONSTRAINT "Timesheet_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Timesheet" ADD CONSTRAINT "Timesheet_machineryId_fkey" FOREIGN KEY ("machineryId") REFERENCES "Machinery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Timesheet" ADD CONSTRAINT "Timesheet_machineryRateId_fkey" FOREIGN KEY ("machineryRateId") REFERENCES "MachineryRate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Timesheet" ADD CONSTRAINT "Timesheet_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "ContractorContract"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Timesheet" ADD CONSTRAINT "Timesheet_contractRateId_fkey" FOREIGN KEY ("contractRateId") REFERENCES "ContractRate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Timesheet" ADD CONSTRAINT "Timesheet_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Timesheet" ADD CONSTRAINT "Timesheet_approvedBy_fkey" FOREIGN KEY ("approvedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Timesheet" ADD CONSTRAINT "Timesheet_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelUsage" ADD CONSTRAINT "FuelUsage_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelUsage" ADD CONSTRAINT "FuelUsage_machineryId_fkey" FOREIGN KEY ("machineryId") REFERENCES "Machinery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelUsage" ADD CONSTRAINT "FuelUsage_linkedExpenseId_fkey" FOREIGN KEY ("linkedExpenseId") REFERENCES "Expense"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelUsage" ADD CONSTRAINT "FuelUsage_fuelTransactionId_fkey" FOREIGN KEY ("fuelTransactionId") REFERENCES "FuelTransaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelUsage" ADD CONSTRAINT "FuelUsage_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelUsage" ADD CONSTRAINT "FuelUsage_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Machinery" ADD CONSTRAINT "Machinery_assignedContractorId_fkey" FOREIGN KEY ("assignedContractorId") REFERENCES "Contractor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Machinery" ADD CONSTRAINT "Machinery_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineryRate" ADD CONSTRAINT "MachineryRate_machineryId_fkey" FOREIGN KEY ("machineryId") REFERENCES "Machinery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineryRate" ADD CONSTRAINT "MachineryRate_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineryAssignment" ADD CONSTRAINT "MachineryAssignment_machineryId_fkey" FOREIGN KEY ("machineryId") REFERENCES "Machinery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineryAssignment" ADD CONSTRAINT "MachineryAssignment_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineryAssignment" ADD CONSTRAINT "MachineryAssignment_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "ContractorContract"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineryDailyLog" ADD CONSTRAINT "MachineryDailyLog_machineryId_fkey" FOREIGN KEY ("machineryId") REFERENCES "Machinery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineryDailyLog" ADD CONSTRAINT "MachineryDailyLog_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "ContractorContract"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DowntimeRecord" ADD CONSTRAINT "DowntimeRecord_machineryId_fkey" FOREIGN KEY ("machineryId") REFERENCES "Machinery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeCashAccount" ADD CONSTRAINT "EmployeeCashAccount_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashTransaction" ADD CONSTRAINT "CashTransaction_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashTransaction" ADD CONSTRAINT "CashTransaction_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashTransaction" ADD CONSTRAINT "CashTransaction_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashTransaction" ADD CONSTRAINT "CashTransaction_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashTransaction" ADD CONSTRAINT "CashTransaction_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "Loan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletEmployee" ADD CONSTRAINT "WalletEmployee_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletEmployee" ADD CONSTRAINT "WalletEmployee_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletUser" ADD CONSTRAINT "WalletUser_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletUser" ADD CONSTRAINT "WalletUser_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletTransaction" ADD CONSTRAINT "WalletTransaction_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletTransaction" ADD CONSTRAINT "WalletTransaction_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_fromEmployeeId_fkey" FOREIGN KEY ("fromEmployeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_toEmployeeId_fkey" FOREIGN KEY ("toEmployeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelTransaction" ADD CONSTRAINT "FuelTransaction_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelTransaction" ADD CONSTRAINT "FuelTransaction_containerId_fkey" FOREIGN KEY ("containerId") REFERENCES "Asset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelTransaction" ADD CONSTRAINT "FuelTransaction_destinationContainerId_fkey" FOREIGN KEY ("destinationContainerId") REFERENCES "Asset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelTransaction" ADD CONSTRAINT "FuelTransaction_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelTransaction" ADD CONSTRAINT "FuelTransaction_machineryId_fkey" FOREIGN KEY ("machineryId") REFERENCES "Machinery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelTransaction" ADD CONSTRAINT "FuelTransaction_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MaintenanceRecord" ADD CONSTRAINT "MaintenanceRecord_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MaintenanceRecord" ADD CONSTRAINT "MaintenanceRecord_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetLog" ADD CONSTRAINT "AssetLog_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetLog" ADD CONSTRAINT "AssetLog_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetLog" ADD CONSTRAINT "AssetLog_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetLog" ADD CONSTRAINT "AssetLog_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryCategory" ADD CONSTRAINT "InventoryCategory_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "InventoryCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "InventoryCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_baseUomId_fkey" FOREIGN KEY ("baseUomId") REFERENCES "UnitOfMeasure"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineryCompatibility" ADD CONSTRAINT "MachineryCompatibility_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineryCompatibility" ADD CONSTRAINT "MachineryCompatibility_machineryId_fkey" FOREIGN KEY ("machineryId") REFERENCES "Machinery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockTransaction" ADD CONSTRAINT "StockTransaction_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockTransaction" ADD CONSTRAINT "StockTransaction_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockTransaction" ADD CONSTRAINT "StockTransaction_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "StockTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockTransaction" ADD CONSTRAINT "StockTransaction_approvedPostingId_fkey" FOREIGN KEY ("approvedPostingId") REFERENCES "StockTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryBalance" ADD CONSTRAINT "InventoryBalance_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryBalance" ADD CONSTRAINT "InventoryBalance_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachinerySupply" ADD CONSTRAINT "MachinerySupply_machineryId_fkey" FOREIGN KEY ("machineryId") REFERENCES "Machinery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachinerySupply" ADD CONSTRAINT "MachinerySupply_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "Contractor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachinerySupply" ADD CONSTRAINT "MachinerySupply_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "MachinerySupply"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplySettlement" ADD CONSTRAINT "SupplySettlement_machinerySupplyId_fkey" FOREIGN KEY ("machinerySupplyId") REFERENCES "MachinerySupply"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplySettlement" ADD CONSTRAINT "SupplySettlement_fuelTransactionId_fkey" FOREIGN KEY ("fuelTransactionId") REFERENCES "FuelTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InstallationRecord" ADD CONSTRAINT "InstallationRecord_machinerySupplyId_fkey" FOREIGN KEY ("machinerySupplyId") REFERENCES "MachinerySupply"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InstallationRecord" ADD CONSTRAINT "InstallationRecord_machineryId_fkey" FOREIGN KEY ("machineryId") REFERENCES "Machinery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

