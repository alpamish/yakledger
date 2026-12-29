'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useEmployeeStore } from '@/hooks/use-employee-store';
import { EmployeeDashboard } from '@/components/employee/employee-dashboard';
import { EmployeeTable } from '@/components/employee/employee-table';
import { EmployeeForm } from '@/components/employee/employee-form';
import { EmployeeProfileView } from '@/components/employee/employee-profile-view';
import { EmployeeFinancialSummary } from '@/components/employee/employee-financial-summary';
import { EmployeeStatementDialog } from '@/components/employee/employee-statement';
import { AttendancePanel } from '@/components/attendance/attendance-panel';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { Employee } from '@/types/employee';
import { employeesApi } from '@/services/employee-api';
import { settingsApi } from '@/services/settings-api';
import { pdf } from '@react-pdf/renderer';
import { format } from 'date-fns';
import { Plus, Users, LayoutDashboard, List, ClipboardCheck, ChevronRight, Download, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { usePermissions } from '@/hooks/use-permissions';

type EmployeeView = 'dashboard' | 'list' | 'attendance';

const VIEWS: { value: EmployeeView; label: string; icon: typeof List }[] = [
  { value: 'dashboard', label: 'Overview', icon: LayoutDashboard },
  { value: 'list', label: 'Employees', icon: List },
  { value: 'attendance', label: 'Attendance', icon: ClipboardCheck },
];

export function EmployeePage() {
  const { canView, canCreate, canEdit, canDelete, hasPermission } = usePermissions();
  const canViewSalary = hasPermission('employees:salary:view');
  const canExportPdf = hasPermission('reports:generatePdf');
  const canViewAttendance =
    hasPermission('employees:attendance:view') ||
    hasPermission('employees:attendance:view:company');

  const openForm = useEmployeeStore((s) => s.openForm);
  const deleteEmployee = useEmployeeStore((s) => s.deleteEmployee);
  const bulkAction = useEmployeeStore((s) => s.bulkAction);
  const selectedEmployeeIds = useEmployeeStore((s) => s.selectedEmployeeIds);
  const selectedEmployee = useEmployeeStore((s) => s.selectedEmployee);
  const fetchEmployeeProfile = useEmployeeStore((s) => s.fetchEmployeeProfile);
  const clearSelectedEmployee = useEmployeeStore((s) => s.clearSelectedEmployee);

  const [view, setView] = useState<EmployeeView>(() =>
    canView('employees') ? 'dashboard' : 'attendance'
  );
  // Where to return when the profile is closed (also used by browser Back).
  const returnView = useRef<EmployeeView>('list');
  // Keeps the dashboard/list header stable while its content swaps in.
  const totalEmployees = useEmployeeStore((s) => s.pagination.total);

  // Delete confirmation state
  const [deleteConfirm, setDeleteConfirm] = useState<{
    open: boolean;
    employee: Employee | null;
  }>({ open: false, employee: null });

  // Financial summary dialog state
  const [financialSummaryOpen, setFinancialSummaryOpen] = useState(false);

  // Employee financial statement dialog state
  const [statementEmployee, setStatementEmployee] = useState<Employee | null>(null);

  // Bulk action confirmation state
  const [bulkConfirm, setBulkConfirm] = useState<{
    open: boolean;
    action: 'delete' | 'activate' | 'deactivate';
  }>({ open: false, action: 'delete' });

  const filters = useEmployeeStore((s) => s.filters);
  const [exporting, setExporting] = useState(false);

  const profileActive = !!selectedEmployee;
  // True only while a row click is loading a profile we do not have yet.
  const [profileLoading, setProfileLoading] = useState(false);

  const openProfile = useCallback(
    async (id: string) => {
      setProfileLoading(true);
      try {
        await fetchEmployeeProfile(id);
      } finally {
        setProfileLoading(false);
      }
    },
    [fetchEmployeeProfile]
  );

  const handleViewProfile = useCallback(
    (employee: Employee) => {
      returnView.current = view;
      void openProfile(employee.id);
    },
    [openProfile, view]
  );

  const handleBackFromProfile = useCallback(() => {
    clearSelectedEmployee();
    setView(returnView.current);
  }, [clearSelectedEmployee]);

  // Browser back closes the profile instead of leaving the module.
  useEffect(() => {
    if (!profileActive) return;
    const onPop = () => {
      clearSelectedEmployee();
      setView(returnView.current);
    };
    window.history.pushState({ employeeProfile: true }, '');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [profileActive, clearSelectedEmployee]);

  const handleChangeView = useCallback(
    (next: EmployeeView) => {
      returnView.current = next;
      setView(next);
      if (profileActive) clearSelectedEmployee();
    },
    [clearSelectedEmployee, profileActive]
  );

  const handleEdit = useCallback(
    (employee: Employee) => {
      if (!canEdit('employees')) return;
      openForm(employee);
    },
    [openForm, canEdit]
  );

  const handleDelete = useCallback(
    (employee: Employee) => {
      if (!canDelete('employees')) return;
      setDeleteConfirm({ open: true, employee });
    },
    [canDelete]
  );

  const handleDeleteConfirm = useCallback(async () => {
    if (deleteConfirm.employee) {
      await deleteEmployee(deleteConfirm.employee.id);
    }
    setDeleteConfirm({ open: false, employee: null });
  }, [deleteConfirm.employee, deleteEmployee]);

  const handleFinancialSummary = useCallback(() => {
    if (selectedEmployeeIds.size > 0) setFinancialSummaryOpen(true);
  }, [selectedEmployeeIds]);

  const handleViewProfileFromSummary = useCallback(
    (id: string) => {
      setFinancialSummaryOpen(false);
      returnView.current = 'list';
      void openProfile(id);
    },
    [openProfile]
  );

  const handleBulkAction = useCallback((action: 'delete' | 'activate' | 'deactivate') => {
    setBulkConfirm({ open: true, action });
  }, []);

  const handleBulkConfirm = useCallback(async () => {
    await bulkAction(bulkConfirm.action);
    setBulkConfirm({ open: false, action: 'delete' });
    toast.success(`Bulk ${bulkConfirm.action} completed successfully`);
  }, [bulkAction, bulkConfirm.action]);

  // Exports the employee list honouring the filters currently on screen.
  const handleExportList = useCallback(async () => {
    setExporting(true);
    try {
      const [listRes, settingsRes] = await Promise.all([
        employeesApi.getAll({ ...filters, pageSize: 5000 }),
        settingsApi.get().catch(() => null),
      ]);
      const rows = listRes.data?.data ?? [];
      if (rows.length === 0) {
        toast.error('There are no employees matching the current filters');
        return;
      }
      const { default: EmployeeListPDFDocument } = await import('@/components/pdf/employee-list-pdf-document');
      const blob = await pdf(
        <EmployeeListPDFDocument
          employees={rows}
          showSalary={canViewSalary}
          companyName={settingsRes?.data?.companyName || 'YakhshiLedger'}
        />
      ).toBlob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `employee-list-${format(new Date(), 'yyyy-MM-dd')}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      toast.success(`Exported ${rows.length} employee${rows.length === 1 ? '' : 's'}`);
    } catch (err) {
      console.error('Failed to export employee list:', err);
      toast.error('Failed to export the employee list');
    } finally {
      setExporting(false);
    }
  }, [canViewSalary, filters]);

  // Permission gate stays after every hook so the hook order never changes.
  if (!canView('employees') && !canViewAttendance) return null;

  if (profileActive) {
    return (
      <div className="space-y-4">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-sm">
          <button
            type="button"
            onClick={handleBackFromProfile}
            className="flex items-center gap-1.5 rounded-md px-1.5 py-1 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Users className="h-3.5 w-3.5" />
            Employees
          </button>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/50" />
          <span className="truncate font-medium text-foreground">
            {selectedEmployee?.fullName ?? (profileLoading ? 'Loading…' : 'Profile')}
          </span>
        </nav>

        {profileLoading && !selectedEmployee ? (
          <SkeletonScreen />
        ) : (
          <EmployeeProfileView
            employee={selectedEmployee}
            onBack={handleBackFromProfile}
            onStatement={setStatementEmployee}
          />
        )}

        <EmployeeForm />
        <EmployeeStatementDialog
          open={!!statementEmployee}
          onOpenChange={(open) => {
            if (!open) setStatementEmployee(null);
          }}
          employee={statementEmployee}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <Users className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
            Employees
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {totalEmployees > 0
              ? `${totalEmployees} workforce record${totalEmployees === 1 ? '' : 's'} — profiles, salary, documents and attendance`
              : 'Manage your workforce and employee records'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-lg border bg-card p-1 shadow-sm">
            {VIEWS.filter(
              (entry) =>
                canView('employees') ||
                entry.value !== 'dashboard' && entry.value !== 'list'
            )
              .filter((entry) => entry.value !== 'attendance' || canViewAttendance)
              .map(({ value, label, icon: Icon }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => handleChangeView(value)}
                  aria-pressed={view === value}
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    view === value
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {label}
                </button>
              ))}
          </div>

          {canExportPdf && view === 'list' && (
            <Button variant="outline" onClick={() => void handleExportList()} disabled={exporting}>
              {exporting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
              Export List
            </Button>
          )}

          {canCreate('employees') && (
            <Button onClick={() => openForm()} className="bg-emerald-600 hover:bg-emerald-700 text-white">
              <Plus className="mr-2 h-4 w-4" />
              Add Employee
            </Button>
          )}
        </div>
      </div>

      {view === 'dashboard' && <EmployeeDashboard onViewProfile={handleViewProfile} />}

      {view === 'list' && (
        <EmployeeTable
          onEdit={handleEdit}
          onDelete={handleDelete}
          onViewProfile={handleViewProfile}
          onBulkAction={handleBulkAction}
          onFinancialSummary={handleFinancialSummary}
          onStatement={setStatementEmployee}
        />
      )}

      {view === 'attendance' && canViewAttendance && <AttendancePanel />}

      {/* Employee Form Dialog */}
      <EmployeeForm />

      {/* Single Delete Confirmation */}
      <ConfirmDialog
        open={deleteConfirm.open}
        onOpenChange={(open) => setDeleteConfirm({ open, employee: open ? deleteConfirm.employee : null })}
        title="Delete Employee"
        description={
          deleteConfirm.employee
            ? `Are you sure you want to delete "${deleteConfirm.employee.fullName}"? This action cannot be undone.`
            : 'Are you sure you want to delete this employee?'
        }
        onConfirm={handleDeleteConfirm}
        confirmText="Delete"
        variant="destructive"
      />

      {/* Financial Summary Dialog */}
      <EmployeeFinancialSummary
        open={financialSummaryOpen}
        onOpenChange={setFinancialSummaryOpen}
        employeeIds={Array.from(selectedEmployeeIds)}
        onViewProfile={handleViewProfileFromSummary}
      />

      {/* Employee Financial Statement Dialog */}
      <EmployeeStatementDialog
        open={!!statementEmployee}
        onOpenChange={(open) => {
          if (!open) setStatementEmployee(null);
        }}
        employee={statementEmployee}
      />

      {/* Bulk Action Confirmation */}
      <ConfirmDialog
        open={bulkConfirm.open}
        onOpenChange={(open) => setBulkConfirm({ open, action: bulkConfirm.action })}
        title={
          bulkConfirm.action === 'delete'
            ? 'Delete Selected Employees'
            : bulkConfirm.action === 'activate'
            ? 'Activate Selected Employees'
            : 'Deactivate Selected Employees'
        }
        description={
          bulkConfirm.action === 'delete'
            ? `Are you sure you want to delete ${selectedEmployeeIds.size} selected employee${selectedEmployeeIds.size > 1 ? 's' : ''}? This action cannot be undone.`
            : `Are you sure you want to ${bulkConfirm.action} ${selectedEmployeeIds.size} selected employee${selectedEmployeeIds.size > 1 ? 's' : ''}?`
        }
        onConfirm={handleBulkConfirm}
        confirmText={bulkConfirm.action === 'delete' ? 'Delete All' : bulkConfirm.action === 'activate' ? 'Activate' : 'Deactivate'}
        variant={bulkConfirm.action === 'delete' ? 'destructive' : 'default'}
      />
    </div>
  );
}

function SkeletonScreen() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-28 w-full rounded-xl" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-24 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>
  );
}
