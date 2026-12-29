'use client';

import * as React from 'react';
import { format } from 'date-fns';
import { useEmployeeStore } from '@/hooks/use-employee-store';
import { usePermissions } from '@/hooks/use-permissions';
import { employeesApi } from '@/services/employee-api';
import { cashAdvanceApi, attendanceApi } from '@/services/api';
import type { Employee } from '@/types/employee';
import {
  DEPARTMENT_LABELS,
  EMPLOYEE_STATUS_LABELS,
  EMPLOYMENT_TYPE_LABELS,
  GENDER_LABELS,
} from '@/types/employee';
import type { Department, EmployeeStatus, EmploymentType, Gender } from '@/types/employee';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { LoadingSpinner } from '@/components/common/loading-spinner';
import { PayrollActions } from '@/components/payroll/payroll-actions';
import { PayrollGenerateDialog } from '@/components/payroll/payroll-generate-dialog';
import { PayrollExportDropdown } from '@/components/payroll/payroll-export-dropdown';
import { EmployeeFinancialSummaryTab } from '@/components/employee/employee-financial-summary-tab';
import { EmployeeExpensesTab } from '@/components/employee/employee-expenses-tab';
import { EmployeeFinancialTab, useEmployeePdfExport } from '@/components/employee/employee-financial-tab';
import type { EmployeePdfSections } from '@/components/employee/employee-financial-tab';
import { EmployeeIdDocumentsTab } from '@/components/employee/employee-id-documents-tab';
import {
  EmployeeActivityTab,
  EmployeeAssignmentsTab,
  EmployeeContractsTab,
  EmployeeDocumentsTab,
  EmployeeLeaveTab,
} from '@/components/employee/employee-records-tabs';
import {
  Panel,
  DetailRow,
  SectionEmpty,
  EmployeeAvatar,
  StatusPill,
  DepartmentPill,
  EmploymentTypePill,
  afn,
  employeeTenure,
} from '@/components/employee/employee-ui';
import { cn } from '@/lib/utils';
import { formatMinor } from '@/lib/money';
import { toast } from 'sonner';
import {
  ArrowLeft,
  Briefcase,
  Building2,
  Calendar,
  CalendarClock,
  ClipboardCheck,
  Clock,
  CreditCard,
  Download,
  FileText,
  GitBranch,
  HandCoins,
  History,
  IdCard,
  Loader2,
  Mail,
  MapPin,
  Phone,
  Receipt,
  Scale,
  Shield,
  User,
  UserCheck,
  Users,
  Wallet,
} from 'lucide-react';

/**
 * Employee profile: hero header + KPI band + tabbed detail.
 *
 * HR records (salary history, contracts, documents, leave, payroll,
 * assignments, activity) are loaded in one pass; the financial and ID tabs own
 * their heavier ledger/capture data.
 */
export function EmployeeProfileView({
  employee,
  onBack,
  onStatement,
}: {
  employee: Employee;
  onBack: () => void;
  onStatement?: (employee: Employee) => void;
}) {
  const { canEdit, hasPermission } = usePermissions();
  const openForm = useEmployeeStore((s) => s.openForm);

  const canViewSalary = hasPermission('employees:salary:view');
  const canManageSalary = hasPermission('employees:salary:manage');
  const canManageContract = hasPermission('employees:contract:manage');
  const canManageDocuments = hasPermission('employees:documents:manage');
  const canManageLeave = hasPermission('employees:leave:manage');
  const canViewPayroll = hasPermission('employees:payroll:view');
  const canManagePayroll = hasPermission('employees:payroll:manage');
  const canViewExpenses = hasPermission('expenses:view');
  const canViewCash = hasPermission('cashAdvance:view');
  const canViewAttendance =
    hasPermission('employees:attendance:view') ||
    hasPermission('employees:attendance:view:company');
  const canViewContracts = hasPermission('employees:contract:view');
  const canViewDocuments = hasPermission('employees:documents:view');
  const canViewLeave = hasPermission('employees:leave:view');
  const canPdf = hasPermission('reports:generatePdf');

  const [tab, setTab] = React.useState('overview');
  const [pdfOpen, setPdfOpen] = React.useState(false);
  const [hr, setHr] = React.useState<any>({});
  const [hrLoading, setHrLoading] = React.useState(true);
  const [kpi, setKpi] = React.useState<{
    walletBalance: number | null;
    summary: any | null;
    attendance: any | null;
  }>({ walletBalance: null, summary: null, attendance: null });

  const load = React.useCallback(async () => {
    setHrLoading(true);
    try {
      // Each sub-resource has its own permission; a tab the user cannot see is
      // never requested. allSettled keeps one failure from blanking the rest.
      const [salary, contracts, documents, leaves, assignments, payroll, audit, leaveTypes] =
        await Promise.allSettled([
          canViewSalary ? employeesApi.getSalaryHistory(employee.id) : Promise.resolve(null),
          canViewContracts ? employeesApi.getContracts(employee.id) : Promise.resolve(null),
          canViewDocuments ? employeesApi.getDocuments(employee.id) : Promise.resolve(null),
          canViewLeave ? employeesApi.getLeaves(employee.id) : Promise.resolve(null),
          employeesApi.getAssignments(employee.id),
          canViewPayroll ? employeesApi.getPayroll(employee.id) : Promise.resolve(null),
          employeesApi.getAuditEvents(employee.id),
          canViewLeave ? employeesApi.getLeaveTypes() : Promise.resolve(null),
        ]);
      const value = (r: PromiseSettledResult<any>) =>
        r.status === 'fulfilled' ? r.value?.data ?? null : null;
      setHr({
        salary: value(salary),
        contracts: value(contracts),
        documents: value(documents),
        leaves: value(leaves),
        assignments: value(assignments),
        payroll: value(payroll),
        audit: value(audit),
        leaveTypes: value(leaveTypes),
      });
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load HR records');
    } finally {
      setHrLoading(false);
    }
  }, [
    canViewContracts,
    canViewDocuments,
    canViewLeave,
    canViewPayroll,
    canViewSalary,
    employee.id,
  ]);

  React.useEffect(() => {
    void load();
  }, [load]);

  // KPI band: server-aggregated figures only.
  React.useEffect(() => {
    let cancelled = false;
    Promise.allSettled([
      canViewCash ? cashAdvanceApi.getEmployeeWallet(employee.id) : Promise.resolve(null),
      canViewPayroll ? employeesApi.getFinancialSummary(employee.id) : Promise.resolve(null),
      canViewAttendance
        ? attendanceApi.getSummary({
            employeeId: employee.id,
            dateFrom: fmtIso(employee.hireDate),
            dateTo: format(new Date(), 'yyyy-MM-dd'),
          })
        : Promise.resolve(null),
    ]).then(([walletRes, summaryRes, attendanceRes]) => {
      if (cancelled) return;
      setKpi({
        walletBalance:
          walletRes.status === 'fulfilled'
            ? walletRes.value?.data?.account?.currentBalance ?? null
            : null,
        summary: summaryRes.status === 'fulfilled' ? summaryRes.value?.data ?? null : null,
        attendance:
          attendanceRes.status === 'fulfilled' ? attendanceRes.value?.data ?? null : null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [canViewAttendance, canViewCash, canViewPayroll, employee.hireDate, employee.id]);

  // The PDF mirrors what this user may see: salary/wallet sections are dropped
  // for anyone without the matching permission.
  const pdfSections = React.useMemo(
    () => ({
      personalInfo: true,
      jobInfo: true,
      salarySummary: canViewSalary && canViewPayroll,
      expensesPaidTo: canViewExpenses,
      expensesPaidBy: canViewExpenses,
      ledger: canViewCash,
    }),
    [canViewCash, canViewExpenses, canViewPayroll, canViewSalary]
  );
  const { download: downloadPdf, isGenerating } = useEmployeePdfExport(employee, pdfSections);

  const tabs = [
    { value: 'overview', label: 'Overview', icon: User, show: true },
    { value: 'financial', label: 'Financial', icon: Wallet, show: canViewPayroll || canViewCash },
    { value: 'payroll', label: 'Payroll', icon: HandCoins, show: canViewPayroll },
    { value: 'salary', label: 'Salary History', icon: CreditCard, show: canViewSalary },
    { value: 'contracts', label: 'Contracts', icon: FileText, show: canViewContracts },
    { value: 'documents', label: 'Documents', icon: IdCard, show: canViewDocuments },
    { value: 'id', label: 'ID Scans', icon: Shield, show: true },
    { value: 'leave', label: 'Leave', icon: CalendarClock, show: canViewLeave },
    { value: 'summary', label: 'Payroll Summary', icon: Scale, show: canViewPayroll },
    { value: 'expenses', label: 'Expenses', icon: Receipt, show: canViewExpenses },
    { value: 'assignments', label: 'Assignments', icon: GitBranch, show: true },
    { value: 'activity', label: 'Activity', icon: History, show: true },
  ].filter((t) => t.show);

  const activeTab = tabs.some((t) => t.value === tab) ? tab : 'overview';

  return (
    <div className="space-y-5">
      {/* Hero */}
      <section className="overflow-hidden rounded-xl border bg-card shadow-sm">
        <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start">
          <EmployeeAvatar
            name={employee.fullName}
            photo={employee.idImageFront}
            department={employee.department}
            size="xl"
            className="ring-2 ring-emerald-500/20"
          />

          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-semibold tracking-tight">{employee.fullName}</h2>
              <StatusPill status={employee.status} />
              {employee.employeeNumber && (
                <span className="font-mono text-xs text-muted-foreground">{employee.employeeNumber}</span>
              )}
            </div>

            <p className="text-sm text-muted-foreground">
              {employee.jobTitle || '—'}
              <span className="mx-1.5 text-border">·</span>
              {DEPARTMENT_LABELS[employee.department as Department] ?? employee.department}
            </p>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
              <DepartmentPill department={employee.department} size="sm" />
              <EmploymentTypePill type={employee.employmentType} size="sm" />
              {employee.phoneNumber && (
                <a href={`tel:${employee.phoneNumber}`} className="inline-flex items-center gap-1 hover:text-foreground">
                  <Phone className="h-3.5 w-3.5" />
                  {employee.phoneNumber}
                </a>
              )}
              {employee.email && (
                <a href={`mailto:${employee.email}`} className="inline-flex items-center gap-1 hover:text-foreground">
                  <Mail className="h-3.5 w-3.5" />
                  {employee.email}
                </a>
              )}
              {employee.workLocation && (
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5" />
                  {employee.workLocation}
                </span>
              )}
              {employeeTenure(employee.hireDate) && (
                <span className="inline-flex items-center gap-1">
                  <Calendar className="h-3.5 w-3.5" />
                  {employeeTenure(employee.hireDate)} since hire
                </span>
              )}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-stretch">
            <Button variant="outline" size="sm" onClick={onBack} className="gap-1.5">
              <ArrowLeft className="h-4 w-4" />
              Back
            </Button>
            {canEdit('employees') && (
              <Button
                size="sm"
                className="bg-emerald-600 text-white hover:bg-emerald-700"
                onClick={() => openForm(employee)}
              >
                Edit Profile
              </Button>
            )}
            {onStatement && canViewPayroll && (
              <Button variant="outline" size="sm" onClick={() => onStatement(employee)} className="gap-1.5">
                <Scale className="h-4 w-4" />
                Statement
              </Button>
            )}
            {canPdf && (
              <Button variant="outline" size="sm" onClick={() => setPdfOpen(true)} className="gap-1.5">
                <Download className="h-4 w-4" />
                PDF Report
              </Button>
            )}
          </div>
        </div>

        {/* KPI band */}
        <div className="grid gap-px border-t bg-border/60 sm:grid-cols-2 lg:grid-cols-4">
          <HeroStat
            label="Base Salary"
            value={canViewSalary ? afn(employee.salary) : 'Restricted'}
            hint={canViewSalary ? `Monthly · ${EMPLOYMENT_TYPE_LABELS[employee.employmentType as EmploymentType] ?? employee.employmentType}` : undefined}
          />
          <HeroStat
            label="Earned to Date"
            value={canViewPayroll ? afn(kpi.summary?.earnedSalary) : '—'}
            hint={
              kpi.attendance
                ? `${round1(kpi.summary?.daysWorked ?? 0)} effective days`
                : 'attendance-based'
            }
          />
          <HeroStat
            label="Advance Balance"
            value={canViewCash ? afn(kpi.walletBalance, { signed: true }) : '—'}
            hint={(kpi.walletBalance ?? 0) >= 0 ? 'Owing to company' : 'Overdrawn'}
            tone={(kpi.walletBalance ?? 0) >= 0 ? 'amber' : 'emerald'}
          />
          <HeroStat
            label={outstandingLabel(kpi.summary?.outstanding)}
            value={canViewPayroll ? afn(Math.abs(kpi.summary?.outstanding ?? 0)) : '—'}
            hint="Earned + reimbursements − received"
            tone={outstandingLabel(kpi.summary?.outstanding) === 'Company Owes' ? 'violet' : 'rose'}
          />
        </div>
      </section>

      {/* Tabs */}
      <Tabs value={activeTab} onValueChange={setTab} className="gap-0">
        <div className="overflow-x-auto pb-px">
          <TabsList className="h-auto w-fit justify-start gap-1 rounded-none bg-transparent p-0">
            {tabs.map(({ value, label, icon: Icon }) => (
              <TabsTrigger
                key={value}
                value={value}
                className={cn(
                  'gap-1.5 rounded-md border border-transparent px-3 py-1.5 text-sm font-medium text-muted-foreground shadow-none transition-colors',
                  'data-[state=active]:border data-[state=active]:bg-emerald-600/10 data-[state=active]:text-emerald-700 data-[state=active]:shadow-none dark:data-[state=active]:text-emerald-400'
                )}
              >
                <Icon className="h-4 w-4" />
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <div className="pt-4">
          {hrLoading && activeTab !== 'financial' && activeTab !== 'id' ? (
            <div className="flex h-64 items-center justify-center">
              <LoadingSpinner size="lg" text="Loading employee records…" />
            </div>
          ) : (
            <>
              <TabsContent value="overview" className="mt-0">
                <OverviewTab
                  employee={employee}
                  currentSalary={hr.salary?.current}
                  canViewSalary={canViewSalary}
                  attendance={kpi.attendance}
                  documents={hr.documents ?? []}
                />
              </TabsContent>

              {(canViewPayroll || canViewCash) && (
                <TabsContent value="financial" className="mt-0">
                  <EmployeeFinancialTab
                    employee={employee}
                    canViewSalary={canViewPayroll}
                    onOpenStatement={onStatement ? () => onStatement(employee) : undefined}
                  />
                </TabsContent>
              )}

              {canViewPayroll && (
                <TabsContent value="payroll" className="mt-0">
                  <PayrollTab
                    rows={hr.payroll ?? []}
                    employeeId={employee.id}
                    employeeName={employee.fullName}
                    employeeNumber={employee.employeeNumber}
                    canManage={canManagePayroll}
                    onChanged={load}
                  />
                </TabsContent>
              )}

              {canViewSalary && (
                <TabsContent value="salary" className="mt-0">
                  <SalaryTab
                    history={hr.salary?.history ?? []}
                    current={hr.salary?.current}
                    canManage={canManageSalary}
                    onChanged={load}
                    employeeId={employee.id}
                  />
                </TabsContent>
              )}

              <TabsContent value="contracts" className="mt-0">
                <EmployeeContractsTab
                  rows={hr.contracts ?? []}
                  canManage={canManageContract}
                  onChanged={load}
                  employeeId={employee.id}
                />
              </TabsContent>

              <TabsContent value="documents" className="mt-0">
                <EmployeeDocumentsTab
                  rows={hr.documents ?? []}
                  canManage={canManageDocuments}
                  onChanged={load}
                  employeeId={employee.id}
                />
              </TabsContent>

              <TabsContent value="id" className="mt-0">
                <EmployeeIdDocumentsTab employee={employee} onChanged={load} />
              </TabsContent>

              <TabsContent value="leave" className="mt-0">
                <EmployeeLeaveTab
                  rows={hr.leaves ?? []}
                  leaveTypes={hr.leaveTypes ?? []}
                  canManage={canManageLeave}
                  onChanged={load}
                  employeeId={employee.id}
                />
              </TabsContent>

              {canViewPayroll && (
                <TabsContent value="summary" className="mt-0">
                  <EmployeeFinancialSummaryTab employeeId={employee.id} />
                </TabsContent>
              )}

              {canViewExpenses && (
                <TabsContent value="expenses" className="mt-0">
                  <EmployeeExpensesTab employeeId={employee.id} />
                </TabsContent>
              )}

              <TabsContent value="assignments" className="mt-0">
                <EmployeeAssignmentsTab
                  rows={hr.assignments ?? []}
                  canManage={canEdit('employees')}
                  onChanged={load}
                  employeeId={employee.id}
                />
              </TabsContent>

              <TabsContent value="activity" className="mt-0">
                <EmployeeActivityTab rows={hr.audit ?? []} />
              </TabsContent>
            </>
          )}
        </div>
      </Tabs>

      <EmployeePdfDialog
        open={pdfOpen}
        onOpenChange={setPdfOpen}
        employeeName={employee.fullName}
        isGenerating={isGenerating}
        sections={pdfSections}
        onGenerate={(range) => void downloadPdf(range)}
      />
    </div>
  );
}

/** Chooses the expense date window for the exported report (empty = all time). */
function EmployeePdfDialog({
  open,
  onOpenChange,
  employeeName,
  isGenerating,
  sections,
  onGenerate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employeeName: string;
  isGenerating: boolean;
  sections: EmployeePdfSections;
  onGenerate: (range: { dateFrom?: string; dateTo?: string }) => void;
}) {
  const [dateFrom, setDateFrom] = React.useState('');
  const [dateTo, setDateTo] = React.useState('');

  const included = [
    sections.salarySummary && 'Salary summary',
    sections.expensesPaidTo && 'Expenses paid to',
    sections.expensesPaidBy && 'Expenses paid by',
    sections.ledger && 'Cash ledger',
  ].filter(Boolean);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Download className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            Employee Report PDF
          </DialogTitle>
          <DialogDescription>
            {employeeName} — set an expense date range, or leave it empty for all records.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3 py-1">
          <div className="space-y-1.5">
            <Label htmlFor="pdf-date-from">From Date</Label>
            <Input id="pdf-date-from" type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="h-9" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pdf-date-to">To Date</Label>
            <Input id="pdf-date-to" type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="h-9" />
          </div>
        </div>

        {(dateFrom || dateTo) && (
          <Button variant="ghost" size="sm" className="h-7 w-fit px-2 text-xs" onClick={() => { setDateFrom(''); setDateTo(''); }}>
            Clear dates
          </Button>
        )}

        <p className="rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          Included sections: {included.length > 0 ? included.join(' · ') : 'personal and job details only'}
        </p>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => onGenerate({ dateFrom: dateFrom || undefined, dateTo: dateTo || undefined })}
            disabled={isGenerating}
            className="gap-1.5 bg-emerald-600 text-white hover:bg-emerald-700"
          >
            {isGenerating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {isGenerating ? 'Generating…' : 'Generate PDF'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ─── Overview ───────────────────────────────────────────────────── */

function OverviewTab({
  employee,
  currentSalary,
  canViewSalary,
  attendance,
  documents,
}: {
  employee: Employee;
  currentSalary?: any;
  canViewSalary: boolean;
  attendance: any | null;
  documents: any[];
}) {
  const schedule = `${employee.workStartTime ?? '07:00'} – ${employee.workEndTime ?? '18:00'}`;
  const paidHours = dailyPaidHours(employee.workStartTime, employee.workEndTime, employee.breakMinutes);

  const expiring = documents.filter((d) => {
    if (!d.expiryDate) return false;
    const days = (new Date(d.expiryDate).getTime() - Date.now()) / 86400000;
    return days < 30;
  });

  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <Panel title="Personal Information" icon={User} className="lg:col-span-1">
        <div className="divide-y divide-border/50">
          <DetailRow icon={User} label="Full Name" value={employee.fullName} />
          <DetailRow icon={Users} label="Father Name" value={employee.fatherName} />
          <DetailRow icon={Users} label="Grandfather" value={employee.grandfatherName} />
          <DetailRow icon={Shield} label="Gender" value={GENDER_LABELS[employee.gender as Gender] ?? employee.gender} />
          <DetailRow icon={Calendar} label="Date of Birth" value={fmtDate(employee.dateOfBirth)} />
          <DetailRow icon={IdCard} label="National ID / Tazkira" value={employee.nationalId} mono />
          <DetailRow icon={Users} label="Nationality" value={employee.nationality} />
          <DetailRow icon={Phone} label="Phone" value={employee.phoneNumber} href={employee.phoneNumber ? `tel:${employee.phoneNumber}` : undefined} />
          <DetailRow icon={Mail} label="Email" value={employee.email} href={employee.email ? `mailto:${employee.email}` : undefined} />
          <DetailRow icon={MapPin} label="Address" value={employee.address} />
        </div>
      </Panel>

      <Panel title="Employment" icon={Briefcase} className="lg:col-span-1">
        <div className="divide-y divide-border/50">
          <DetailRow icon={Briefcase} label="Job Title" value={employee.jobTitle} />
          <DetailRow icon={Building2} label="Department" value={DEPARTMENT_LABELS[employee.department as Department] ?? employee.department} />
          <DetailRow icon={FileText} label="Employment Type" value={EMPLOYMENT_TYPE_LABELS[employee.employmentType as EmploymentType] ?? employee.employmentType} />
          <DetailRow icon={Users} label="Category" value={employee.employeeCategory} />
          <DetailRow icon={Calendar} label="Hire Date" value={fmtDate(employee.hireDate)} />
          <DetailRow icon={CalendarClock} label="Contract Period" value={employee.contractStartDate ? `${fmtDate(employee.contractStartDate)} → ${fmtDate(employee.contractEndDate)}` : null} />
          <DetailRow icon={UserCheck} label="Probation Ends" value={fmtDate(employee.probationEndDate)} />
          <DetailRow icon={User} label="Supervisor" value={employee.supervisor?.fullName} />
          <DetailRow icon={MapPin} label="Work Location" value={employee.workLocation} />
          <DetailRow icon={Shield} label="Status" value={EMPLOYEE_STATUS_LABELS[employee.status as EmployeeStatus] ?? employee.status} />
          {employee.terminationDate && (
            <DetailRow icon={Calendar} label="Terminated" value={`${fmtDate(employee.terminationDate)}${employee.terminationReason ? ` — ${employee.terminationReason}` : ''}`} />
          )}
        </div>
      </Panel>

      <div className="space-y-5 lg:col-span-1">
        <Panel title="Schedule & Pay" icon={Clock}>
          <div className="divide-y divide-border/50">
            <DetailRow icon={Clock} label="Daily Hours" value={schedule} />
            <DetailRow icon={Clock} label="Break" value={`${employee.breakMinutes ?? 0} min`} />
            <DetailRow icon={Clock} label="Paid Hours / Day" value={paidHours} />
            <DetailRow icon={Wallet} label="Base Salary" value={canViewSalary ? afn(employee.salary) : 'Restricted'} />
            <DetailRow icon={CreditCard} label="Current Salary" value={canViewSalary && currentSalary ? formatMinor(currentSalary.amountMinor, currentSalary.currency) : '—'} />
            <DetailRow icon={Calendar} label="Effective Since" value={canViewSalary ? fmtDate(currentSalary?.effectiveFrom) : '—'} />
          </div>
        </Panel>

        <Panel title="Attendance Snapshot" icon={ClipboardCheck} description="Since hire date, approved records only">
          {!attendance || attendance.totalDays === 0 ? (
            <SectionEmpty icon={ClipboardCheck} title="No attendance yet" description="No approved attendance records for this employee." />
          ) : (
            <div className="grid grid-cols-3 gap-2">
              <MiniStat label="Present" value={attendance.presentDays} tone="text-emerald-600 dark:text-emerald-400" />
              <MiniStat label="Half Day" value={attendance.halfDays} tone="text-amber-600 dark:text-amber-400" />
              <MiniStat label="Absent" value={attendance.absentDays} tone="text-rose-600 dark:text-rose-400" />
              <MiniStat label="Leave" value={attendance.leaveDays} tone="text-sky-600 dark:text-sky-400" />
              <MiniStat label="Holiday" value={attendance.holidayDays} tone="text-violet-600 dark:text-violet-400" />
              <MiniStat label="Overtime" value={`${(attendance.totalOvertimeHours ?? 0).toFixed(1)}h`} tone="text-foreground" />
            </div>
          )}
        </Panel>

        <Panel title="Emergency Contact" icon={Phone}>
          <div className="divide-y divide-border/50">
            <DetailRow icon={User} label="Contact Name" value={employee.emergencyContactName} />
            <DetailRow icon={Phone} label="Contact Phone" value={employee.emergencyContactPhone} href={employee.emergencyContactPhone ? `tel:${employee.emergencyContactPhone}` : undefined} />
          </div>
        </Panel>

        {expiring.length > 0 && (
          <Panel title="Expiring Documents" icon={AlertTriangleIcon} description="Within 30 days or already expired">
            <ul className="space-y-1.5 text-sm">
              {expiring.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">{d.documentType}{d.documentNumber ? ` · ${d.documentNumber}` : ''}</span>
                  <span className="shrink-0 font-mono text-xs text-rose-600 dark:text-rose-400">{fmtDate(d.expiryDate)}</span>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>
    </div>
  );
}

function MiniStat({ label, value, tone }: { label: string; value: number | string; tone: string }) {
  return (
    <div className="rounded-lg border bg-muted/30 p-2.5 text-center">
      <p className={cn('text-lg font-semibold tabular-nums', tone)}>{value}</p>
      <p className="text-[11px] text-muted-foreground">{label}</p>
    </div>
  );
}

/* ─── Payroll & salary history (kept from the HR profile) ────────── */

function PayrollTab({
  rows,
  employeeId,
  employeeName,
  employeeNumber,
  canManage,
  onChanged,
}: {
  rows: any[];
  employeeId: string;
  employeeName: string;
  employeeNumber?: string | null;
  canManage: boolean;
  onChanged: () => void;
}) {
  const [generateOpen, setGenerateOpen] = React.useState(false);

  return (
    <Panel
      title="Payroll History"
      icon={HandCoins}
      description="Generated payslips, settlement state and remaining debt"
      bodyClassName="p-0"
      action={
        <div className="flex items-center gap-2">
          {canManage && (
            <Button variant="outline" size="sm" onClick={() => setGenerateOpen(true)}>
              Generate Payroll
            </Button>
          )}
          <PayrollExportDropdown filters={{ employeeId }} employeeName={employeeName} employeeNumber={employeeNumber} size="sm" />
        </div>
      }
    >
      {rows.length === 0 ? (
        <div className="p-5">
          <SectionEmpty icon={HandCoins} title="No payroll" description="No payroll records generated for this employee." />
        </div>
      ) : (
        <div className="overflow-x-auto">
          <Table className="min-w-[980px]">
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                {['Period', 'Gross', 'Already Received', 'Prev Debt', 'Net Payable', 'Remaining Debt', 'Payment', 'Wallet', ...(canManage ? ['Actions'] : [])].map((c) => (
                  <TableHead key={c} className="whitespace-nowrap text-[11px] font-semibold uppercase tracking-wide">{c}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((p: any) => {
                const line = p.lines?.[0];
                const prevDebt = line?.previousDebtMinor ?? 0;
                const netPayMinor = Math.max(line?.netPayMinor ?? 0, 0);
                const paidMinor = p.totalPaidMinor ?? 0;
                const fullyPaid = p.status === 'PAID' || (netPayMinor > 0 && paidMinor >= netPayMinor);
                const partiallyPaid = paidMinor > 0 && !fullyPaid;
                return (
                  <TableRow key={p.id} className="transition-colors">
                    <TableCell className="whitespace-nowrap">
                      {fmtDate(p.periodStart)} → {fmtDate(p.periodEnd)}
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">{line ? formatMinor(line.grossPayMinor ?? line.netPayMinor, line.currency) : '—'}</TableCell>
                    <TableCell className="font-mono tabular-nums">{line ? formatMinor(line.amountAlreadyReceivedMinor ?? 0) : '—'}</TableCell>
                    <TableCell className="font-mono tabular-nums">{prevDebt === 0 ? '—' : formatMinor(prevDebt)}</TableCell>
                    <TableCell className="font-mono font-semibold tabular-nums">
                      {line ? formatMinor(line.netPayableMinor ?? line.netPayMinor) : '—'}
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">
                      {(line?.remainingEmployeeDebtMinor ?? 0) === 0 ? '—' : formatMinor(line.remainingEmployeeDebtMinor)}
                    </TableCell>
                    <TableCell>
                      {fullyPaid ? (
                        <Badge variant="default">Paid{line?.paymentMethod ? ` (${line.paymentMethod})` : ''}</Badge>
                      ) : partiallyPaid ? (
                        <Badge variant="default">Partially paid — {formatMinor(paidMinor)} of {formatMinor(netPayMinor)}</Badge>
                      ) : p.status === 'APPROVED' || p.status === 'PARTIALLY_PAID' ? (
                        <Badge variant="outline">Approved — unpaid</Badge>
                      ) : (
                        <Badge variant="secondary">{p.status}</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{p.wallet?.name ?? '—'}</TableCell>
                    {canManage && (
                      <TableCell>
                        <PayrollActions
                          payrollId={p.id}
                          employeeId={employeeId}
                          status={p.status}
                          defaultWalletId={p.walletId}
                          netPayMinor={line?.netPayMinor ?? 0}
                          totalPaidMinor={p.totalPaidMinor ?? 0}
                          onChanged={onChanged}
                        />
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <PayrollGenerateDialog
        open={generateOpen}
        onOpenChange={setGenerateOpen}
        employeeIds={[employeeId]}
        scopeLabel="this employee"
        onGenerated={onChanged}
      />
    </Panel>
  );
}

function SalaryTab({
  history,
  current,
  canManage,
  onChanged,
  employeeId,
}: {
  history: any[];
  current: any;
  canManage: boolean;
  onChanged: () => void;
  employeeId: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [amount, setAmount] = React.useState('');
  const [effectiveFrom, setEffectiveFrom] = React.useState('');
  const [reason, setReason] = React.useState('');
  const [saving, setSaving] = React.useState(false);

  async function save() {
    if (!amount || !effectiveFrom) {
      toast.error('Amount and effective date are required');
      return;
    }
    setSaving(true);
    try {
      await employeesApi.createSalaryChange(employeeId, { amount: parseFloat(amount), effectiveFrom, reason });
      toast.success('Salary change recorded');
      setOpen(false);
      setAmount('');
      setEffectiveFrom('');
      setReason('');
      onChanged();
    } catch (e: any) {
      toast.error(e?.message || 'Failed');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Panel
        title="Salary History"
        icon={CreditCard}
        description={
          current
            ? `Current ${formatMinor(current.amountMinor, current.currency)} since ${fmtDate(current.effectiveFrom)}`
            : 'Every approved salary revision with its effective date'
        }
        bodyClassName="p-0"
        action={
          canManage && (
            <Button size="sm" className="bg-emerald-600 text-white hover:bg-emerald-700" onClick={() => setOpen(true)}>
              Add Salary Change
            </Button>
          )
        }
      >
        {history.length === 0 ? (
          <div className="p-5">
            <SectionEmpty icon={CreditCard} title="No salary records" description="Salary history is empty." />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader className="bg-muted/40">
                <TableRow className="hover:bg-transparent">
                  {['Effective From', 'Amount', 'Currency', 'Reason'].map((c) => (
                    <TableHead key={c} className="text-[11px] font-semibold uppercase tracking-wide">{c}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.map((h: any) => (
                  <TableRow key={h.id} className="transition-colors">
                    <TableCell>{fmtDate(h.effectiveFrom)}</TableCell>
                    <TableCell className="font-mono tabular-nums">{formatMinor(h.amountMinor, h.currency)}</TableCell>
                    <TableCell>{h.currency}</TableCell>
                    <TableCell className="max-w-[320px] truncate text-muted-foreground">{h.reason || '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Panel>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Salary Change</DialogTitle>
            <DialogDescription>The new salary takes effect from the date you choose.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Field label="Amount">
              <Input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <Field label="Effective From">
              <Input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
            </Field>
            <Field label="Reason">
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={save} disabled={saving} className="bg-emerald-600 text-white hover:bg-emerald-700">
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ─── Small helpers ──────────────────────────────────────────────── */

function HeroStat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'emerald' | 'amber' | 'rose' | 'violet';
}) {
  const color =
    tone === 'rose'
      ? 'text-rose-600 dark:text-rose-400'
      : tone === 'amber'
      ? 'text-amber-600 dark:text-amber-400'
      : tone === 'violet'
      ? 'text-violet-600 dark:text-violet-400'
      : 'text-emerald-600 dark:text-emerald-400';
  return (
    <div className="bg-card px-5 py-3.5">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn('mt-0.5 text-lg font-semibold tabular-nums', color)}>{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
    </div>
  );
}

function outstandingLabel(outstanding?: number): string {
  return (outstanding ?? 0) >= 0 ? 'Company Owes' : 'Employee Owes';
}

function round1(v: number): string {
  return `${Math.round(v * 10) / 10}`;
}

function dailyPaidHours(start?: string | null, end?: string | null, breakMins?: number | null): string | null {
  if (!start || !end) return null;
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  const minutes = eh * 60 + em - (sh * 60 + sm) - (breakMins ?? 0);
  if (minutes <= 0) return null;
  return `${(minutes / 60).toFixed(1)}h`;
}

function fmtIso(value?: string | Date | null): string {
  if (!value) return format(new Date(), 'yyyy-MM-dd');
  try {
    return format(new Date(value), 'yyyy-MM-dd');
  } catch {
    return format(new Date(), 'yyyy-MM-dd');
  }
}

function fmtDate(value?: string | Date | null): string {
  if (!value) return '—';
  try {
    return format(new Date(value), 'MMM dd, yyyy');
  } catch {
    return String(value);
  }
}

function fmtDateTime(value?: string | Date | null): string {
  if (!value) return '—';
  try {
    return format(new Date(value), 'MMM dd, yyyy HH:mm');
  } catch {
    return String(value);
  }
}

// Kept local so this file does not depend on the HR profile's internals.
const AlertTriangleIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
    <path d="M12 9v4" />
    <path d="M12 17h.01" />
  </svg>
);
