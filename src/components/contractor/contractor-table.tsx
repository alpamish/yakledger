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
import { useContractorStore } from '@/hooks/use-contractor-store';
import { useDebounce } from '@/hooks/use-debounce';
import { usePermissions } from '@/hooks/use-permissions';
import {
  CONTRACTOR_TYPES,
  CONTRACTOR_STATUSES,
  CONTRACTOR_TYPE_LABELS,
  CONTRACTOR_STATUS_LABELS,
  CONTRACTOR_TYPE_COLORS,
} from '@/types/contractor';
import type { Contractor, ContractorType, ContractorStatus } from '@/types/contractor';
import { EmptyState } from '@/components/common/empty-state';
import { ContractorAvatar, ContractorStatusPill, ContractorTypePill } from '@/components/contractor/contractor-ui';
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
  HardHat,
  Eye,
  CheckSquare,
  Square,
  UserCheck,
  UserX,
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

interface ContractorTableProps {
  onEdit: (contractor: Contractor) => void;
  onDelete: (contractor: Contractor) => void;
  onViewProfile: (contractor: Contractor) => void;
  onBulkAction: (action: 'delete' | 'activate' | 'suspend') => void;
}

export function ContractorTable({
  onEdit,
  onDelete,
  onViewProfile,
  onBulkAction,
}: ContractorTableProps) {
  const { canEdit, canDelete } = usePermissions();
  const contractors = useContractorStore((s) => s.contractors);
  const selectedContractorIds = useContractorStore((s) => s.selectedContractorIds);
  const filters = useContractorStore((s) => s.filters);
  const pagination = useContractorStore((s) => s.pagination);
  const sorting = useContractorStore((s) => s.sorting);
  const isLoading = useContractorStore((s) => s.isLoading);
  const fetchContractors = useContractorStore((s) => s.fetchContractors);
  const toggleSelectContractor = useContractorStore((s) => s.toggleSelectContractor);
  const selectAllContractors = useContractorStore((s) => s.selectAllContractors);
  const clearSelection = useContractorStore((s) => s.clearSelection);
  const setFilters = useContractorStore((s) => s.setFilters);
  const resetFilters = useContractorStore((s) => s.resetFilters);
  const setPage = useContractorStore((s) => s.setPage);
  const setPageSize = useContractorStore((s) => s.setPageSize);
  const setSorting = useContractorStore((s) => s.setSorting);

  const [searchInput, setSearchInput] = useState(filters.search ?? '');
  const [filtersOpen, setFiltersOpen] = useState(false);

  // Local filter state (applied on "Apply")
  const [localTypes, setLocalTypes] = useState<ContractorType[]>(filters.contractorTypes ?? []);
  const [localStatuses, setLocalStatuses] = useState<ContractorStatus[]>(filters.statuses ?? []);

  const searchInputRef = useRef<HTMLInputElement>(null);

  const debouncedSearch = useDebounce(searchInput, 300);
  const isFirstRender = useRef(true);

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    setFilters({ search: debouncedSearch || undefined });
  }, [debouncedSearch, setFilters]);

  useEffect(() => {
    fetchContractors();
  }, [filters, pagination.page, pagination.pageSize, sorting, fetchContractors]);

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

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filters.contractorTypes && filters.contractorTypes.length > 0) count++;
    if (filters.statuses && filters.statuses.length > 0) count++;
    return count;
  }, [filters]);

  /** Removable chips for everything currently narrowing the list. */
  const activeChips = useMemo(() => {
    const chips: { key: string; label: string; remove: () => void }[] = [];
    (filters.contractorTypes ?? []).forEach((t) =>
      chips.push({
        key: `type-${t}`,
        label: CONTRACTOR_TYPE_LABELS[t] ?? t,
        remove: () => setFilters({ contractorTypes: (filters.contractorTypes ?? []).filter((x) => x !== t) }),
      })
    );
    (filters.statuses ?? []).forEach((s) =>
      chips.push({
        key: `status-${s}`,
        label: CONTRACTOR_STATUS_LABELS[s] ?? s,
        remove: () => setFilters({ statuses: (filters.statuses ?? []).filter((x) => x !== s) }),
      })
    );
    return chips;
  }, [filters, setFilters]);

  const [sortingState, setSortingState] = useState<SortingState>([
    { id: sorting.sortBy, desc: sorting.sortOrder === 'desc' },
  ]);

  const columns = useMemo<ColumnDef<Contractor>[]>(
    () => [
      {
        id: 'select',
        header: ({ table }) => (
          <Checkbox
            checked={
              contractors.length > 0 &&
              contractors.every((c) => selectedContractorIds.has(c.id))
            }
            onCheckedChange={(checked) => {
              if (checked) selectAllContractors();
              else clearSelection();
            }}
            aria-label="Select all"
          />
        ),
        cell: ({ row }) => (
          <div onClick={(e) => e.stopPropagation()}>
            <Checkbox
              checked={selectedContractorIds.has(row.original.id)}
              onCheckedChange={() => toggleSelectContractor(row.original.id)}
              aria-label={`Select ${row.original.contractorName}`}
            />
          </div>
        ),
        enableSorting: false,
        size: 44,
      },
      {
        accessorKey: 'contractorName',
        header: sortableHeader('Contractor', 'contractorName'),
        cell: ({ row }) => {
          const c = row.original;
          return (
            <div className="flex min-w-0 items-center gap-3">
              <ContractorAvatar
                name={c.contractorName}
                photo={c.idImageFront}
                contractorType={c.contractorType}
                size="sm"
              />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">
                  <HighlightMatch text={c.contractorName} query={searchInput} />
                </p>
                <p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                  {c.contractorNumber && <span className="font-mono">{c.contractorNumber}</span>}
                  {c.companyName && <span className="truncate"><HighlightMatch text={c.companyName} query={searchInput} /></span>}
                </p>
              </div>
            </div>
          );
        },
        size: 260,
      },
      {
        accessorKey: 'contractorType',
        header: sortableHeader('Type', 'contractorType'),
        cell: ({ getValue }) => <ContractorTypePill type={getValue() as string} />,
        size: 170,
      },
      {
        accessorKey: 'status',
        header: sortableHeader('Status', 'status'),
        cell: ({ getValue }) => <ContractorStatusPill status={getValue() as string} />,
        size: 120,
      },
      {
        accessorKey: 'nationalId',
        header: 'National ID',
        cell: ({ getValue }) => {
          const nid = getValue() as string;
          if (!nid) return <span className="text-sm text-muted-foreground/60">—</span>;
          return <span className="font-mono text-sm tabular-nums">{nid}</span>;
        },
        enableSorting: false,
        size: 130,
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
        accessorKey: 'createdAt',
        header: sortableHeader('Added', 'createdAt'),
        cell: ({ getValue }) => {
          const date = getValue() as string;
          if (!date) return <span className="text-sm text-muted-foreground/60">—</span>;
          return (
            <div className="leading-tight">
              <p className="text-sm">
                {(() => {
                  try {
                    return formatShort(date);
                  } catch {
                    return date;
                  }
                })()}
              </p>
            </div>
          );
        },
        size: 110,
      },
      {
        id: 'actions',
        cell: ({ row }) => (
          <div onClick={(e) => e.stopPropagation()}>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="h-8 w-8">
                  <MoreHorizontal className="h-4 w-4" />
                  <span className="sr-only">Actions for {row.original.contractorName}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => onViewProfile(row.original)}>
                  <Eye className="mr-2 h-4 w-4" />
                  View Profile
                </DropdownMenuItem>
                {canEdit('contractors') && (
                  <DropdownMenuItem onClick={() => onEdit(row.original)}>
                    <Pencil className="mr-2 h-4 w-4" />
                    Edit
                  </DropdownMenuItem>
                )}
                {canDelete('contractors') && (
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
    [contractors, selectedContractorIds, toggleSelectContractor, selectAllContractors, clearSelection, onEdit, onDelete, onViewProfile, canEdit, canDelete, searchInput]
  );

  const table = useReactTable({
    data: contractors,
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
      contractorTypes: localTypes.length > 0 ? localTypes : undefined,
      statuses: localStatuses.length > 0 ? localStatuses : undefined,
    });
  }, [localTypes, localStatuses, setFilters]);

  const handleResetFilters = useCallback(() => {
    setSearchInput('');
    setLocalTypes([]);
    setLocalStatuses([]);
    resetFilters();
  }, [resetFilters]);

  const toggleType = useCallback((type: ContractorType) => {
    setLocalTypes((prev) => (prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]));
  }, []);

  const toggleStatus = useCallback((status: ContractorStatus) => {
    setLocalStatuses((prev) => (prev.includes(status) ? prev.filter((s) => s !== status) : [...prev, status]));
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

  if (isLoading && contractors.length === 0) return <TableSkeleton />;

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-3 shadow-sm sm:flex-row sm:items-center">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search contractors, companies…  /"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setSearchInput('')}
            className="h-9 pl-9"
            ref={searchInputRef}
            aria-label="Search contractors"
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
                <FilterGroup label="Contractor Type">
                  <div className="max-h-44 space-y-0.5 overflow-y-auto pr-1">
                    {CONTRACTOR_TYPES.map((type) => (
                      <FilterOption key={type} active={localTypes.includes(type)} onClick={() => toggleType(type)}>
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: CONTRACTOR_TYPE_COLORS[type] }}
                        />
                        {CONTRACTOR_TYPE_LABELS[type]}
                      </FilterOption>
                    ))}
                  </div>
                </FilterGroup>

                <FilterGroup label="Status">
                  {CONTRACTOR_STATUSES.map((status) => (
                    <FilterOption key={status} active={localStatuses.includes(status)} onClick={() => toggleStatus(status)}>
                      {CONTRACTOR_STATUS_LABELS[status]}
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
      {selectedContractorIds.size > 0 && (
        <div className="sticky bottom-4 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-2.5 shadow-lg dark:border-emerald-800 dark:bg-emerald-950/70">
          <span className="ml-1 text-sm font-semibold">
            {selectedContractorIds.size} selected
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {canEdit('contractors') && (
              <Button size="sm" variant="outline" onClick={() => onBulkAction('activate')}>
                <UserCheck className="mr-2 h-4 w-4" />
                Activate
              </Button>
            )}
            {canEdit('contractors') && (
              <Button size="sm" variant="outline" onClick={() => onBulkAction('suspend')}>
                <UserX className="mr-2 h-4 w-4" />
                Suspend
              </Button>
            )}
            {canDelete('contractors') && (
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
                      className="h-10 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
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
                  const isSelected = selectedContractorIds.has(row.original.id);
                  return (
                    <TableRow
                      key={row.id}
                      data-state={isSelected ? 'selected' : undefined}
                      tabIndex={0}
                      role="link"
                      aria-label={`Open profile for ${row.original.contractorName}`}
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
                        <TableCell key={cell.id} className="py-2.5 align-middle">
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
                      icon={HardHat}
                      title="No contractors found"
                      description={searchInput
                        ? `No contractors match "${searchInput}".`
                        : activeFilterCount > 0
                          ? 'Try adjusting or clearing your filters.'
                          : 'Get started by adding your first contractor.'}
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

      {isLoading && contractors.length > 0 && (
        <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-emerald-600/20 border-t-emerald-600" />
          Updating list…
        </div>
      )}
    </div>
  );
}

function formatShort(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });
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
