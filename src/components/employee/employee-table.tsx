'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  flexRender,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table';
import { format } from 'date-fns';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useEmployeeStore } from '@/hooks/use-employee-store';
import { useDebounce } from '@/hooks/use-debounce';
import { usePermissions } from '@/hooks/use-permissions';
import {
  DEPARTMENTS,
  EMPLOYMENT_TYPES,
  EMPLOYEE_STATUSES,
  DEPARTMENT_LABELS,
  EMPLOYMENT_TYPE_LABELS,
  EMPLOYEE_STATUS_LABELS,
  DEPARTMENT_COLORS,
  SEARCH_FIELDS,
  SEARCH_FIELD_LABELS,
} from '@/types/employee';
import type { Employee, Department, EmploymentType, EmployeeStatus, SearchField } from '@/types/employee';
import type { Expense } from '@/types/expense';
import { EmptyState } from '@/components/common/empty-state';
import {
  EmployeeAvatar,
  StatusPill,
  DepartmentPill,
  EmploymentTypePill,
  afn,
} from '@/components/employee/employee-ui';
import { pdf } from '@react-pdf/renderer';
import { toast } from 'sonner';
import { employeesApi as empApi } from '@/services/employee-api';
import { cashAdvanceApi } from '@/services/api';
import { cn } from '@/lib/utils';
import {
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  MoreHorizontal,
  Pencil,
  Trash2,
  Search,
  SlidersHorizontal,
  X,
  ChevronLeft,
  ChevronRight,
  Users,
  Eye,
  CheckSquare,
  Square,
  UserCheck,
  UserX,
  Calculator,
  Download,
  Scale,
  Phone,
} from 'lucide-react';

function HighlightMatch({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === query.toLowerCase()
          ? <mark key={i} className="rounded-sm bg-yellow-200 px-0.5 dark:bg-yellow-800/60">{part}</mark>
          : part
      )}
    </>
  );
}

interface EmployeeTableProps {
  onEdit: (employee: Employee) => void;
  onDelete: (employee: Employee) => void;
  onViewProfile: (employee: Employee) => void;
  onBulkAction: (action: "delete" | "activate" | "deactivate") => void;
  onFinancialSummary?: () => void;
  onStatement?: (employee: Employee) => void;
}

export function EmployeeTable({
  onEdit,
  onDelete,
  onViewProfile,
  onBulkAction,
  onFinancialSummary,
  onStatement,
}: EmployeeTableProps) {
  const { canEdit, canDelete, hasPermission } = usePermissions();
  const canViewSalary = hasPermission('employees:salary:view');
  const employees = useEmployeeStore((s) => s.employees);
  const selectedEmployeeIds = useEmployeeStore((s) => s.selectedEmployeeIds);
  const filters = useEmployeeStore((s) => s.filters);
  const pagination = useEmployeeStore((s) => s.pagination);
  const sorting = useEmployeeStore((s) => s.sorting);
  const isLoading = useEmployeeStore((s) => s.isLoading);
  const fetchEmployees = useEmployeeStore((s) => s.fetchEmployees);
  const toggleSelectEmployee = useEmployeeStore((s) => s.toggleSelectEmployee);
  const selectAllEmployees = useEmployeeStore((s) => s.selectAllEmployees);
  const clearSelection = useEmployeeStore((s) => s.clearSelection);
  const setFilters = useEmployeeStore((s) => s.setFilters);
  const resetFilters = useEmployeeStore((s) => s.resetFilters);
  const setPage = useEmployeeStore((s) => s.setPage);
  const setPageSize = useEmployeeStore((s) => s.setPageSize);
  const setSorting = useEmployeeStore((s) => s.setSorting);

  const [searchInput, setSearchInput] = useState(filters.search ?? '');
  const [filtersOpen, setFiltersOpen] = useState(false);

  // Local filter state
  const [localDepartments, setLocalDepartments] = useState<Department[]>(
    filters.departments ?? []
  );
  const [localStatuses, setLocalStatuses] = useState<EmployeeStatus[]>(
    filters.statuses ?? []
  );
  const [localEmploymentTypes, setLocalEmploymentTypes] = useState<EmploymentType[]>(
    filters.employmentTypes ?? []
  );

  const searchInputRef = useRef<HTMLInputElement>(null);
  const [searchField, setSearchField] = useState<SearchField>(filters.searchField ?? 'all');

  const debouncedSearch = useDebounce(searchInput, 300);
  const isFirstRender = useRef(true);

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    setFilters({ search: debouncedSearch || undefined, searchField });
  }, [debouncedSearch, searchField, setFilters]);

  useEffect(() => {
    fetchEmployees();
  }, [filters, pagination.page, pagination.pageSize, sorting, fetchEmployees]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName)) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);

  const [generatingPdfId, setGeneratingPdfId] = useState<string | null>(null);

  const handleDownloadPdf = useCallback(async (emp: Employee) => {
    setGeneratingPdfId(emp.id);
    try {
      const [empRes, walletRes] = await Promise.all([
        empApi.getById(emp.id),
        cashAdvanceApi.getEmployeeWallet(emp.id),
      ]);

      const fullEmployee = empRes.data ?? emp;
      const walletBalance = walletRes.data?.account?.currentBalance ?? 0;
      const paidBy = (fullEmployee.expensesPaidBy ?? []).filter(Boolean) as Expense[];
      const paidTo = (fullEmployee.expensesPaidTo ?? []).filter(Boolean) as Expense[];

      const { default: EmployeeFinancialPDF } = await import('@/components/pdf/employee-financial-pdf-document');

      const blob = await pdf(
        <EmployeeFinancialPDF
          employee={fullEmployee}
          expensesPaidBy={paidBy}
          expensesPaidTo={paidTo}
          walletBalance={walletBalance}
        />
      ).toBlob();

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `employee-financial-${emp.fullName.replace(/\s+/g, '-').toLowerCase()}-${format(new Date(), 'yyyy-MM-dd')}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      toast.success('Employee financial PDF downloaded successfully');
    } catch (err) {
      console.error('Failed to generate employee PDF:', err);
      toast.error('Failed to generate employee financial PDF');
    } finally {
      setGeneratingPdfId(null);
    }
  }, []);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filters.departments && filters.departments.length > 0) count++;
    if (filters.statuses && filters.statuses.length > 0) count++;
    if (filters.employmentTypes && filters.employmentTypes.length > 0) count++;
    return count;
  }, [filters]);

  /** Removable chips for everything currently narrowing the list. */
  const activeChips = useMemo(() => {
    const chips: { key: string; label: string; remove: () => void }[] = [];
    (filters.departments ?? []).forEach((d) =>
      chips.push({
        key: `dept-${d}`,
        label: DEPARTMENT_LABELS[d as Department] ?? d,
        remove: () => setFilters({ departments: (filters.departments ?? []).filter((x) => x !== d) }),
      })
    );
    (filters.statuses ?? []).forEach((s) =>
      chips.push({
        key: `status-${s}`,
        label: EMPLOYEE_STATUS_LABELS[s] ?? s,
        remove: () => setFilters({ statuses: (filters.statuses ?? []).filter((x) => x !== s) }),
      })
    );
    (filters.employmentTypes ?? []).forEach((t) =>
      chips.push({
        key: `type-${t}`,
        label: EMPLOYMENT_TYPE_LABELS[t] ?? t,
        remove: () =>
          setFilters({ employmentTypes: (filters.employmentTypes ?? []).filter((x) => x !== t) }),
      })
    );
    return chips;
  }, [filters, setFilters]);

  const [sortingState, setSortingState] = useState<SortingState>([
    { id: sorting.sortBy, desc: sorting.sortOrder === 'desc' },
  ]);

  const columns = useMemo<ColumnDef<Employee>[]>(
    () => [
      {
        id: 'select',
        header: ({ table }) => (
          <Checkbox
            checked={
              employees.length > 0 &&
              employees.every((e) => selectedEmployeeIds.has(e.id))
            }
            onCheckedChange={(checked) => {
              if (checked) selectAllEmployees();
              else clearSelection();
            }}
            aria-label="Select all"
          />
        ),
        cell: ({ row }) => (
          <div onClick={(e) => e.stopPropagation()}>
            <Checkbox
              checked={selectedEmployeeIds.has(row.original.id)}
              onCheckedChange={() => toggleSelectEmployee(row.original.id)}
              aria-label={`Select ${row.original.fullName}`}
            />
          </div>
        ),
        enableSorting: false,
        size: 44,
      },
      {
        accessorKey: 'fullName',
        header: sortableHeader('Name', 'fullName'),
        cell: ({ row }) => {
          const emp = row.original;
          return (
            <div className="flex min-w-0 items-center gap-3">
              <EmployeeAvatar
                name={emp.fullName}
                photo={emp.idImageFront}
                department={emp.department}
                size="sm"
              />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">
                  <HighlightMatch text={emp.fullName} query={searchInput} />
                </p>
                <p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                  {emp.employeeNumber && (
                    <span className="font-mono">{emp.employeeNumber}</span>
                  )}
                  <span className="truncate">
                    <HighlightMatch text={emp.jobTitle} query={searchInput} />
                  </span>
                </p>
              </div>
            </div>
          );
        },
        size: 260,
      },
      {
        accessorKey: 'department',
        header: sortableHeader('Department', 'department'),
        cell: ({ getValue }) => <DepartmentPill department={getValue() as string} />,
        size: 150,
      },
      {
        accessorKey: 'employmentType',
        header: sortableHeader('Type', 'employmentType'),
        cell: ({ getValue }) => <EmploymentTypePill type={getValue() as string} />,
        size: 130,
      },
      ...(canViewSalary
        ? [
            {
              accessorKey: 'salary',
              header: sortableHeader('Salary', 'salary', 'right'),
              cell: ({ getValue }: { getValue: () => unknown }) => (
                <span className="font-mono text-sm tabular-nums">{afn(getValue() as number)}</span>
              ),
              size: 130,
            },
          ]
        : []),
      {
        accessorKey: 'status',
        header: sortableHeader('Status', 'status'),
        cell: ({ getValue }) => <StatusPill status={getValue() as string} />,
        size: 120,
      },
      {
        accessorKey: 'phoneNumber',
        header: 'Phone',
        cell: ({ getValue }) => {
          const phone = getValue() as string;
          if (!phone) return <span className="text-sm text-muted-foreground/60">—</span>;
          return (
            <a
              href={`tel:${phone}`}
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              <Phone className="h-3.5 w-3.5" />
              <span className="font-mono tabular-nums">{phone}</span>
            </a>
          );
        },
        enableSorting: false,
        size: 150,
      },
      {
        accessorKey: 'hireDate',
        header: sortableHeader('Hired', 'hireDate'),
        cell: ({ getValue }) => {
          const date = getValue() as string;
          let relative = '';
          try {
            const days = Math.round((Date.now() - new Date(date).getTime()) / 86400000);
            relative =
              days < 30 ? `${days}d ago` : days < 365 ? `${Math.round(days / 30)}mo ago` : `${Math.round(days / 365)}y ago`;
          } catch {
            relative = '';
          }
          return (
            <div className="leading-tight">
              <p className="text-sm">
                {(() => {
                  try {
                    return format(new Date(date), 'MMM dd, yyyy');
                  } catch {
                    return date;
                  }
                })()}
              </p>
              {relative && <p className="text-[11px] text-muted-foreground">{relative}</p>}
            </div>
          );
        },
        size: 130,
      },
      {
        id: 'actions',
        cell: ({ row }) => (
          <div onClick={(e) => e.stopPropagation()}>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="h-8 w-8">
                  <MoreHorizontal className="h-4 w-4" />
                  <span className="sr-only">Actions for {row.original.fullName}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => onViewProfile(row.original)}>
                  <Eye className="mr-2 h-4 w-4" />
                  View Profile
                </DropdownMenuItem>
                {onStatement && hasPermission('employees:payroll:view') && (
                  <DropdownMenuItem onClick={() => onStatement(row.original)}>
                    <Scale className="mr-2 h-4 w-4" />
                    Financial Statement
                  </DropdownMenuItem>
                )}
                {hasPermission('reports:generatePdf') && (
                  <DropdownMenuItem
                    onClick={() => handleDownloadPdf(row.original)}
                    disabled={generatingPdfId === row.original.id}
                  >
                    <Download className="mr-2 h-4 w-4" />
                    {generatingPdfId === row.original.id ? 'Generating...' : 'Download PDF Report'}
                  </DropdownMenuItem>
                )}
                {canEdit('employees') && (
                  <DropdownMenuItem onClick={() => onEdit(row.original)}>
                    <Pencil className="mr-2 h-4 w-4" />
                    Edit
                  </DropdownMenuItem>
                )}
                {canDelete('employees') && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => onDelete(row.original)}
                      className="text-destructive focus:text-destructive"
                    >
                      <Trash2 className="mr-2 h-4 w-4" />
                      Delete
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ),
        enableSorting: false,
        size: 52,
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [employees, selectedEmployeeIds, toggleSelectEmployee, selectAllEmployees, clearSelection, onEdit, onDelete, onViewProfile, onStatement, canEdit, canDelete, canViewSalary, searchInput, handleDownloadPdf, generatingPdfId, hasPermission]
  );

  const table = useReactTable({
    data: employees,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    onSortingChange: (updater) => {
      const newSorting = typeof updater === 'function' ? updater(sortingState) : updater;
      setSortingState(newSorting);
      if (newSorting.length > 0) {
        setSorting(newSorting[0].id, newSorting[0].desc ? 'desc' : 'asc');
      }
    },
    state: { sorting: sortingState },
    manualSorting: true,
    manualPagination: true,
    pageCount: pagination.totalPages,
  });

  const applyFilters = useCallback(() => {
    setFilters({
      departments: localDepartments.length > 0 ? localDepartments : undefined,
      statuses: localStatuses.length > 0 ? localStatuses : undefined,
      employmentTypes: localEmploymentTypes.length > 0 ? localEmploymentTypes : undefined,
    });
  }, [localDepartments, localStatuses, localEmploymentTypes, setFilters]);

  const handleResetFilters = useCallback(() => {
    setSearchInput('');
    setSearchField('all');
    setLocalDepartments([]);
    setLocalStatuses([]);
    setLocalEmploymentTypes([]);
    resetFilters();
  }, [resetFilters]);

  const toggleDepartment = useCallback((dept: Department) => {
    setLocalDepartments((prev) =>
      prev.includes(dept) ? prev.filter((d) => d !== dept) : [...prev, dept]
    );
  }, []);

  const toggleStatus = useCallback((status: EmployeeStatus) => {
    setLocalStatuses((prev) =>
      prev.includes(status) ? prev.filter((s) => s !== status) : [...prev, status]
    );
  }, []);

  const toggleEmploymentType = useCallback((type: EmploymentType) => {
    setLocalEmploymentTypes((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]
    );
  }, []);

  const startIndex = pagination.total > 0 ? (pagination.page - 1) * pagination.pageSize + 1 : 0;
  const endIndex = Math.min(pagination.page * pagination.pageSize, pagination.total);

  const pageNumbers = useMemo(() => {
    const pages: number[] = [];
    const totalPages = pagination.totalPages;
    const current = pagination.page;
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
    } else {
      pages.push(1);
      if (current > 3) pages.push(-1);
      for (let i = Math.max(2, current - 1); i <= Math.min(totalPages - 1, current + 1); i++) pages.push(i);
      if (current < totalPages - 2) pages.push(-1);
      pages.push(totalPages);
    }
    return pages;
  }, [pagination.totalPages, pagination.page]);

  if (isLoading && employees.length === 0) return <TableSkeleton />;

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-3 shadow-sm sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-stretch gap-0">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search employees…  /"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setSearchInput('')}
              className="h-9 rounded-r-none pl-9"
              ref={searchInputRef}
              aria-label="Search employees"
            />
            {searchInput && (
              <button
                onClick={() => setSearchInput('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label="Clear search"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <select
            value={searchField}
            onChange={(e) => setSearchField(e.target.value as SearchField)}
            aria-label="Search field"
            className="h-9 cursor-pointer rounded-md rounded-l-none border border-l-0 bg-muted/40 px-2 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
          >
            {SEARCH_FIELDS.map((field) => (
              <option key={field} value={field}>{SEARCH_FIELD_LABELS[field]}</option>
            ))}
          </select>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Popover open={filtersOpen} onOpenChange={setFiltersOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="relative h-9">
                <SlidersHorizontal className="mr-2 h-4 w-4" />
                Filters
                {activeFilterCount > 0 && (
                  <Badge className="ml-2 h-5 min-w-5 justify-center rounded-full border-0 bg-emerald-600 p-0 text-[10px] text-white">
                    {activeFilterCount}
                  </Badge>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-4">
              <div className="space-y-4">
                <FilterGroup label="Department">
                  <div className="max-h-40 space-y-0.5 overflow-y-auto pr-1">
                    {DEPARTMENTS.map((dept) => (
                      <FilterOption
                        key={dept}
                        active={localDepartments.includes(dept)}
                        onClick={() => toggleDepartment(dept)}
                      >
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: DEPARTMENT_COLORS[dept] }}
                        />
                        {DEPARTMENT_LABELS[dept]}
                      </FilterOption>
                    ))}
                  </div>
                </FilterGroup>

                <FilterGroup label="Status">
                  {EMPLOYEE_STATUSES.map((status) => (
                    <FilterOption
                      key={status}
                      active={localStatuses.includes(status)}
                      onClick={() => toggleStatus(status)}
                    >
                      {EMPLOYEE_STATUS_LABELS[status]}
                    </FilterOption>
                  ))}
                </FilterGroup>

                <FilterGroup label="Employment Type">
                  {EMPLOYMENT_TYPES.map((type) => (
                    <FilterOption
                      key={type}
                      active={localEmploymentTypes.includes(type)}
                      onClick={() => toggleEmploymentType(type)}
                    >
                      {EMPLOYMENT_TYPE_LABELS[type]}
                    </FilterOption>
                  ))}
                </FilterGroup>

                <div className="flex items-center justify-between gap-2 border-t pt-3">
                  <Button size="sm" variant="ghost" onClick={handleResetFilters} className="text-muted-foreground">
                    Reset
                  </Button>
                  <Button size="sm" onClick={applyFilters} className="bg-emerald-600 text-white hover:bg-emerald-700">
                    Apply
                  </Button>
                </div>
              </div>
            </PopoverContent>
          </Popover>

          <span className="text-xs text-muted-foreground tabular-nums">
            {pagination.total} total
          </span>
        </div>
      </div>

      {/* Active filter chips */}
      {activeChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {activeChips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={chip.remove}
              className="inline-flex items-center gap-1 rounded-full border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-destructive/40 hover:bg-destructive/5"
            >
              {chip.label}
              <X className="h-3 w-3 text-muted-foreground" />
            </button>
          ))}
          <Button
            variant="ghost"
            size="sm"
            onClick={handleResetFilters}
            className="h-6 px-2 text-xs text-muted-foreground"
          >
            Clear all
          </Button>
        </div>
      )}

      {/* Bulk action bar */}
      {selectedEmployeeIds.size > 0 && (
        <div className="sticky bottom-4 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-2.5 shadow-lg dark:border-emerald-800 dark:bg-emerald-950/70">
          <span className="ml-1 text-sm font-semibold">
            {selectedEmployeeIds.size} selected
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {canEdit('employees') && (
              <Button size="sm" variant="outline" onClick={() => onBulkAction('activate')}>
                <UserCheck className="mr-2 h-4 w-4" />
                Activate
              </Button>
            )}
            {canEdit('employees') && (
              <Button size="sm" variant="outline" onClick={() => onBulkAction('deactivate')}>
                <UserX className="mr-2 h-4 w-4" />
                Deactivate
              </Button>
            )}
            {onFinancialSummary && (
              <Button size="sm" variant="outline" onClick={onFinancialSummary}>
                <Calculator className="mr-2 h-4 w-4" />
                Financial Summary
              </Button>
            )}
            {canDelete('employees') && (
              <Button size="sm" variant="destructive" onClick={() => onBulkAction('delete')}>
                <Trash2 className="mr-2 h-4 w-4" />
                Delete
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={clearSelection} className="text-muted-foreground">
              Clear
            </Button>
          </div>
        </div>
      )}

      {/* Table */}
      <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
        <div className="overflow-x-auto">
          <Table className="min-w-[980px]">
            <TableHeader className="sticky top-0 z-10 bg-muted/60 backdrop-blur">
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id} className="border-b hover:bg-transparent">
                  {headerGroup.headers.map((header) => (
                    <TableHead
                      key={header.id}
                      style={{ width: header.getSize() !== 150 ? header.getSize() : undefined }}
                      className={cn(
                        'h-10 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wide text-muted-foreground',
                        header.column.id === 'salary' && 'text-right'
                      )}
                    >
                      {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.length > 0 ? (
                table.getRowModel().rows.map((row) => {
                  const isSelected = selectedEmployeeIds.has(row.original.id);
                  return (
                    <TableRow
                      key={row.id}
                      data-state={isSelected ? 'selected' : undefined}
                      tabIndex={0}
                      role="link"
                      aria-label={`Open profile for ${row.original.fullName}`}
                      onClick={() => onViewProfile(row.original)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onViewProfile(row.original);
                        }
                      }}
                      className={cn(
                        'group cursor-pointer border-b-0 outline-none transition-colors last:border-0 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                        isSelected && 'bg-emerald-50/60 hover:bg-emerald-50 dark:bg-emerald-950/30 dark:hover:bg-emerald-950/40'
                      )}
                    >
                      {row.getVisibleCells().map((cell) => (
                        <TableCell
                          key={cell.id}
                          className={cn(
                            'py-2.5 align-middle',
                            cell.column.id === 'name' && 'font-medium',
                            cell.column.id === 'salary' && 'text-right'
                          )}
                        >
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </TableCell>
                      ))}
                    </TableRow>
                  );
                })
              ) : (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={columns.length} className="h-64">
                    <EmptyState
                      icon={Users}
                      title="No employees found"
                      description={searchInput
                        ? `No employees match "${searchInput}" in ${SEARCH_FIELD_LABELS[searchField].toLowerCase()}.`
                        : activeFilterCount > 0
                          ? 'Try adjusting or clearing your filters.'
                          : 'Get started by adding your first employee.'}
                    />
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        {/* Pagination footer */}
        {pagination.total > 0 && (
          <div className="flex flex-col items-center justify-between gap-3 border-t bg-muted/20 px-4 py-3 sm:flex-row">
            <div className="flex items-center gap-3 text-sm text-muted-foreground">
              <label className="flex items-center gap-1.5 text-xs">
                Rows
                <select
                  value={pagination.pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  className="h-8 rounded-md border bg-card px-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                  aria-label="Rows per page"
                >
                  {[10, 25, 50, 100].map((size) => (<option key={size} value={size}>{size}</option>))}
                </select>
              </label>
              <span className="tabular-nums">
                <span className="font-medium text-foreground">{startIndex}–{endIndex}</span>{' '}
                of <span className="font-medium text-foreground">{pagination.total}</span>
                {filters.search && (
                  <span className="hidden sm:inline"> matching “{filters.search}”</span>
                )}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => setPage(pagination.page - 1)} disabled={pagination.page <= 1} aria-label="Previous page">
                <ChevronLeft className="h-4 w-4" />
              </Button>
              {pageNumbers.map((page, idx) =>
                page === -1 ? (
                  <span key={`ellipsis-${idx}`} className="px-1.5 text-muted-foreground">…</span>
                ) : (
                  <Button
                    key={page}
                    variant={page === pagination.page ? 'default' : 'outline'}
                    size="icon"
                    className={cn('h-8 w-8', page === pagination.page && 'bg-emerald-600 text-white hover:bg-emerald-700')}
                    onClick={() => setPage(page)}
                    aria-current={page === pagination.page ? 'page' : undefined}
                  >
                    {page}
                  </Button>
                )
              )}
              <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => setPage(pagination.page + 1)} disabled={pagination.page >= pagination.totalPages} aria-label="Next page">
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}
      </div>

      {isLoading && employees.length > 0 && (
        <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-emerald-600/20 border-t-emerald-600" />
          Updating list…
        </div>
      )}
    </div>
  );
}

/** Header cell with a sort button (server-side sorting). */
function sortableHeader(label: string, columnId: string, align?: 'right') {
  return function Header({ column }: { column: { toggleSorting: (desc?: boolean) => void; getIsSorted: () => false | 'asc' | 'desc' } }) {
    const sorted = column.getIsSorted();
    return (
      <Button
        variant="ghost"
        size="sm"
        className={cn('-ml-3 h-8 text-[11px] font-semibold uppercase tracking-wide', align === 'right' && '-mr-3 ml-auto flex-row-reverse')}
        onClick={() => column.toggleSorting(sorted === 'asc')}
      >
        {label}
        {sorted === 'asc' ? (
          <ArrowUp className="ml-1 h-3.5 w-3.5" />
        ) : sorted === 'desc' ? (
          <ArrowDown className="ml-1 h-3.5 w-3.5" />
        ) : (
          <ArrowUpDown className="ml-1 h-3.5 w-3.5 opacity-40" />
        )}
      </Button>
    );
  };
}

function FilterGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

function FilterOption({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors',
        active ? 'bg-emerald-600/10 font-medium text-emerald-700 dark:text-emerald-400' : 'hover:bg-muted'
      )}
    >
      {active ? <CheckSquare className="h-4 w-4 shrink-0" /> : <Square className="h-4 w-4 shrink-0 text-muted-foreground/60" />}
      <span className="flex min-w-0 items-center gap-2 truncate">{children}</span>
    </button>
  );
}

function TableSkeleton() {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 rounded-xl border bg-card p-3">
        <Skeleton className="h-9 flex-1 rounded-md" />
        <Skeleton className="h-9 w-24 rounded-md" />
      </div>
      <div className="divide-y rounded-xl border bg-card">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="flex items-center gap-4 px-4 py-3">
            <Skeleton className="h-4 w-4 rounded" />
            <Skeleton className="h-8 w-8 rounded-full" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-40" />
              <Skeleton className="h-3 w-24" />
            </div>
            <Skeleton className="h-5 w-24 rounded-full" />
            <Skeleton className="h-5 w-16 rounded-full" />
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-8 w-8 rounded-md" />
          </div>
        ))}
      </div>
    </div>
  );
}
