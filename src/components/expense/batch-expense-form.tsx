'use client';

import { useState, useCallback, useMemo, useEffect, useRef, memo } from 'react';
import {
  useReactTable,
  getCoreRowModel,
  flexRender,
  type ColumnDef,
} from '@tanstack/react-table';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Plus,
  Trash2,
  Loader2,
  Check,
  ChevronDown,
  Calendar,
  Receipt,
  TableIcon,
} from 'lucide-react';
import ExpenseItemsModal from '@/components/expense/expense-items-modal';
import type { ExpenseItem } from '@/types/expense';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { useBulkCreateExpenses } from '@/hooks/use-expense-query';
import { useEmployeeStore } from '@/hooks/use-employee-store';
import { useExpenseStore } from '@/hooks/use-expense-store';
import { cashAdvanceApi } from '@/services/api';
import { walletApi } from '@/services/wallet-api';
import { employeesApi } from '@/services/employee-api';
import { contractorsApi } from '@/services/contractor-api';
import {
  CATEGORIES,
  PAYMENT_METHODS,
  CATEGORY_LABELS,
  PAYMENT_METHOD_LABELS,
  CATEGORY_DEFAULT_ITEMS,
} from '@/types/expense';
import { DEPARTMENT_LABELS, EMPLOYEE_STATUS_LABELS } from '@/types/employee';
import { CONTRACTOR_STATUS_LABELS } from '@/types/contractor';
import type { Category, PaymentMethod, BulkExpenseRecord } from '@/types/expense';
import type { Department, Employee, EmployeeStatus } from '@/types/employee';
import type { Contractor, ContractorStatus } from '@/types/contractor';
import { gregorianToShamsi, shamsiToGregorian } from '@/lib/shamsi';

interface BatchExpenseRow {
  id: string;
  title: string;
  category: string;
  amount: number;
  paymentMethod: string;
  paidTo: string;
  paidToId?: string;
  paidToContractorId?: string;
  paidBy: string;
  paidById?: string;
  expenseDate: string;
  walletId?: string;
  deductFromWallet: boolean;
  notes: string;
  tags: string;
  description: string;
}

interface BatchExpenseFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}

interface CompanyWalletOption {
  id: string;
  name: string;
  balance: number;
  isActive: boolean;
  currency?: string;
}

type AllEmployeeOption = Pick<Employee, 'id' | 'fullName' | 'jobTitle' | 'department' | 'status'>;
type AllContractorOption = Pick<Contractor, 'id' | 'contractorName' | 'fatherName' | 'contractorType' | 'status'>;

type PaidToMode = 'employee' | 'contractor' | 'custom';

const PAID_TO_MODES: { value: PaidToMode; label: string }[] = [
  { value: 'employee', label: 'Employee' },
  { value: 'contractor', label: 'Contractor' },
  { value: 'custom', label: 'External' },
];

interface EditTextCellProps {
  value: string;
  rowIndex: number;
  field: 'title' | 'notes' | 'tags';
  placeholder?: string;
  className?: string;
  onUpdate: (index: number, field: keyof BatchExpenseRow, value: string | number | boolean | undefined) => void;
}

const EditTextCell = memo(function EditTextCell({
  value,
  rowIndex,
  field,
  placeholder = '—',
  className = 'h-8 border-0 shadow-none focus-visible:ring-1 bg-transparent px-1 text-xs',
  onUpdate,
}: EditTextCellProps) {
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commit = useCallback(() => {
    if (draft !== value) {
      onUpdate(rowIndex, field, draft);
    }
  }, [draft, value, rowIndex, field, onUpdate]);

  return (
    <Input
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          (e.target as HTMLInputElement).blur();
        }
      }}
      placeholder={placeholder}
      className={className}
    />
  );
});

interface EditNumberCellProps {
  value: number;
  rowIndex: number;
  field: 'amount';
  placeholder?: string;
  className?: string;
  onUpdate: (index: number, field: keyof BatchExpenseRow, value: string | number | boolean | undefined) => void;
}

/** Draft-on-blur numeric cell: typing never re-renders the grid; the value
 * commits on blur or Enter (mirrors EditTextCell). */
const EditNumberCell = memo(function EditNumberCell({
  value,
  rowIndex,
  field,
  placeholder = '0.00',
  className = 'h-8 border-0 shadow-none focus-visible:ring-1 bg-transparent px-1 text-xs text-right font-mono',
  onUpdate,
}: EditNumberCellProps) {
  const [draft, setDraft] = useState(value ? String(value) : '');

  useEffect(() => {
    setDraft(value ? String(value) : '');
  }, [value]);

  const commit = useCallback(() => {
    const parsed = parseFloat(draft);
    const next = isNaN(parsed) ? 0 : Math.max(0, parsed);
    if (next !== value) {
      onUpdate(rowIndex, field, next);
    }
  }, [draft, value, rowIndex, field, onUpdate]);

  return (
    <Input
      type="number"
      step="0.01"
      min="0"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          (e.target as HTMLInputElement).blur();
        }
      }}
      placeholder={placeholder}
      className={className}
    />
  );
});

/** Draft-on-blur date cell: the date only commits to the row on blur/Enter,
 * so opening the picker does not re-render the whole grid. */
const EditDateCell = memo(function EditDateCell({
  value,
  rowIndex,
  className = 'h-8 border-0 shadow-none focus-visible:ring-1 bg-transparent px-1 text-xs',
  onUpdate,
}: {
  value: string;
  rowIndex: number;
  className?: string;
  onUpdate: (index: number, field: keyof BatchExpenseRow, value: string | number | boolean | undefined) => void;
}) {
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commit = useCallback(() => {
    if (draft && draft !== value) {
      onUpdate(rowIndex, 'expenseDate', draft);
    }
  }, [draft, value, rowIndex, onUpdate]);

  return (
    <Input
      type="date"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          (e.target as HTMLInputElement).blur();
        }
      }}
      className={className}
    />
  );
});

interface PaidByCellProps {
  value: string;
  paidById?: string;
  rowIndex: number;
  employeeList: ReturnType<typeof useEmployeeStore.getState>['employeeList'];
  onUpdate: (index: number, field: keyof BatchExpenseRow, value: string | number | boolean | undefined) => void;
  /** Extra classes for the trigger, e.g. invalid highlighting. */
  className?: string;
}

interface PaidToCellProps {
  value: string;
  paidToId?: string;
  paidToContractorId?: string;
  rowIndex: number;
  employeeList: AllEmployeeOption[];
  contractorList: AllContractorOption[];
  onUpdate: (index: number, field: keyof BatchExpenseRow, value: string | number | boolean | undefined) => void;
  /** Extra classes for the trigger, e.g. invalid highlighting. */
  className?: string;
}

const PaidToCell = memo(function PaidToCell({
  value,
  paidToId,
  paidToContractorId,
  rowIndex,
  employeeList,
  contractorList,
  onUpdate,
  className = '',
}: PaidToCellProps) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<PaidToMode>('employee');
  const [customDraft, setCustomDraft] = useState('');

  useEffect(() => {
    if (open) {
      if (paidToId) setMode('employee');
      else if (paidToContractorId) setMode('contractor');
      else setMode('custom');
    }
  }, [open, paidToId, paidToContractorId]);

  const selectedEmployee = paidToId ? employeeList.find((e) => e.id === paidToId) : undefined;
  const selectedContractor = paidToContractorId
    ? contractorList.find((c) => c.id === paidToContractorId)
    : undefined;
  const display = selectedEmployee?.fullName ?? selectedContractor?.contractorName ?? value;

  const selectEmployee = (id: string, name: string) => {
    onUpdate(rowIndex, 'paidToId', id);
    onUpdate(rowIndex, 'paidToContractorId', undefined);
    onUpdate(rowIndex, 'paidTo', name);
    setOpen(false);
  };

  const selectContractor = (id: string, name: string) => {
    onUpdate(rowIndex, 'paidToContractorId', id);
    onUpdate(rowIndex, 'paidToId', undefined);
    onUpdate(rowIndex, 'paidTo', name);
    setOpen(false);
  };

  const selectCustom = () => {
    onUpdate(rowIndex, 'paidToId', undefined);
    onUpdate(rowIndex, 'paidToContractorId', undefined);
    onUpdate(rowIndex, 'paidTo', customDraft.trim());
    setCustomDraft('');
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          className={`h-8 w-full justify-between border-0 shadow-none focus-visible:ring-1 bg-transparent px-1 text-xs font-normal ${className}`}
        >
          <span className="truncate">{display || 'Recipient...'}</span>
          <ChevronDown className="ml-1 h-3 w-3 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[340px] p-0">
        <div className="flex items-center gap-1 p-2 border-b">
          {PAID_TO_MODES.map((m) => (
            <Button
              key={m.value}
              type="button"
              variant={mode === m.value ? 'default' : 'ghost'}
              size="sm"
              className={`h-6 text-xs px-2 ${mode === m.value ? 'bg-emerald-600 hover:bg-emerald-700 text-white' : ''}`}
              onClick={() => setMode(m.value)}
            >
              {m.label}
            </Button>
          ))}
        </div>
        {mode === 'employee' && (
          <Command>
            <CommandInput placeholder="Search employee..." />
            <CommandList>
              <CommandEmpty>No employee found.</CommandEmpty>
              {employeeList.map((emp) => (
                <CommandItem
                  key={emp.id}
                  value={emp.fullName}
                  onSelect={() => selectEmployee(emp.id, emp.fullName)}
                >
                  <Check
                    className="mr-2 h-4 w-4"
                    style={{ opacity: paidToId === emp.id ? 1 : 0 }}
                  />
                  <span className="flex flex-1 items-center justify-between gap-2">
                    <span className="truncate">
                      {emp.fullName} — {emp.jobTitle} ({DEPARTMENT_LABELS[emp.department as Department] ?? emp.department})
                    </span>
                    {emp.status !== 'ACTIVE' && (
                      <span className="text-xs text-muted-foreground shrink-0">
                        {EMPLOYEE_STATUS_LABELS[emp.status as EmployeeStatus]}
                      </span>
                    )}
                  </span>
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        )}
        {mode === 'contractor' && (
          <Command>
            <CommandInput placeholder="Search contractor..." />
            <CommandList>
              <CommandEmpty>No contractor found.</CommandEmpty>
              {contractorList.map((c) => (
                <CommandItem
                  key={c.id}
                  value={c.contractorName}
                  onSelect={() => selectContractor(c.id, c.contractorName)}
                >
                  <Check
                    className="mr-2 h-4 w-4"
                    style={{ opacity: paidToContractorId === c.id ? 1 : 0 }}
                  />
                  <span className="flex flex-1 items-center justify-between gap-2">
                    <span className="truncate">{c.contractorName}</span>
                    {c.status !== 'ACTIVE' && (
                      <span className="text-xs text-muted-foreground shrink-0">
                        {CONTRACTOR_STATUS_LABELS[c.status as ContractorStatus]}
                      </span>
                    )}
                  </span>
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        )}
        {mode === 'custom' && (
          <div className="p-2">
            <Input
              placeholder="Type a custom recipient name..."
              value={customDraft}
              onChange={(e) => setCustomDraft(e.target.value)}
              className="h-8 text-xs"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-1 h-7 w-full text-xs"
              disabled={!customDraft.trim()}
              onClick={selectCustom}
            >
              Use &quot;{customDraft.trim()}&quot; as recipient
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
});

const PaidByCell = memo(function PaidByCell({
  value,
  paidById,
  rowIndex,
  employeeList,
  onUpdate,
  className = '',
}: PaidByCellProps) {
  const [open, setOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState('');
  const selected = paidById ? employeeList.find((e) => e.id === paidById) : undefined;
  const display = selected?.fullName ?? value;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          className={`h-8 w-full justify-between border-0 shadow-none focus-visible:ring-1 bg-transparent px-1 text-xs font-normal ${className}`}
        >
          <span className="truncate">{display || 'Payer...'}</span>
          <ChevronDown className="ml-1 h-3 w-3 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[340px] p-0">
        <div className="p-2 border-b">
          <Input
            placeholder="Type a custom payer name..."
            value={customDraft}
            onChange={(e) => setCustomDraft(e.target.value)}
            className="h-8 text-xs"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-1 h-7 w-full text-xs"
            disabled={!customDraft.trim()}
            onClick={() => {
              onUpdate(rowIndex, 'paidById', undefined);
              onUpdate(rowIndex, 'paidBy', customDraft.trim());
              setOpen(false);
              setCustomDraft('');
            }}
          >
            Use &quot;{customDraft.trim()}&quot; as payer
          </Button>
        </div>
        <Command>
          <CommandInput placeholder="Search employee..." />
          <CommandList>
            <CommandEmpty>No employee found.</CommandEmpty>
            {employeeList.map((emp) => (
              <CommandItem
                key={emp.id}
                value={emp.fullName}
                onSelect={() => {
                  onUpdate(rowIndex, 'paidById', emp.id);
                  onUpdate(rowIndex, 'paidBy', emp.fullName);
                  setOpen(false);
                }}
              >
                <Check
                  className="mr-2 h-4 w-4"
                  style={{ opacity: paidById === emp.id ? 1 : 0 }}
                />
                <span className="flex flex-1 items-center justify-between">
                  <span>
                    {emp.fullName} — {emp.jobTitle} ({DEPARTMENT_LABELS[emp.department as Department] ?? emp.department})
                  </span>
                  {emp.status !== 'ACTIVE' && (
                    <span className="text-xs text-muted-foreground">
                      {EMPLOYEE_STATUS_LABELS[emp.status as EmployeeStatus]}
                    </span>
                  )}
                </span>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
});

let idCounter = 0;
function generateId() {
  idCounter += 1;
  return `batch_exp_${Date.now()}_${idCounter}`;
}

const coreRowModel = getCoreRowModel();

function createEmptyRow(
  date: string,
  overrides?: Partial<BatchExpenseRow>
): BatchExpenseRow {
  return {
    id: generateId(),
    title: overrides?.title ?? '',
    category: overrides?.category ?? '',
    amount: overrides?.amount ?? 0,
    paymentMethod: overrides?.paymentMethod ?? '',
    paidTo: overrides?.paidTo ?? '',
    paidToId: overrides?.paidToId,
    paidToContractorId: overrides?.paidToContractorId,
    paidBy: overrides?.paidBy ?? '',
    paidById: overrides?.paidById,
    expenseDate: date,
    walletId: overrides?.walletId,
    deductFromWallet: overrides?.deductFromWallet ?? true,
    notes: overrides?.notes ?? '',
    tags: overrides?.tags ?? '',
    description: overrides?.description ?? '',
  };
}

/** A row can be saved only when every required field is filled. */
function rowIsComplete(r: BatchExpenseRow): boolean {
  return !!(
    r.title &&
    r.category &&
    r.amount > 0 &&
    r.paymentMethod &&
    r.paidTo &&
    r.paidBy &&
    r.expenseDate &&
    (r.paidById || r.walletId)
  );
}

/** Is this specific required cell of the row missing? (drives the red
 * highlighting so HR sees exactly which fields block the save). */
function missingField(r: BatchExpenseRow, field: string): boolean {
  switch (field) {
    case 'title':
      return !r.title;
    case 'category':
      return !r.category;
    case 'amount':
      return !(r.amount > 0);
    case 'paymentMethod':
      return !r.paymentMethod;
    case 'paidTo':
      return !r.paidTo;
    case 'paidBy':
      return !r.paidBy;
    case 'expenseDate':
      return !r.expenseDate;
    // Payer and company wallet are jointly required — highlight whichever
    // cell the user still has to fill.
    case 'walletId':
      return !r.walletId && !r.paidById;
    default:
      return false;
  }
}

const INVALID_CELL_CLASS = 'text-destructive bg-destructive/5 ring-1 ring-inset ring-destructive/40 rounded-sm';

export function BatchExpenseForm({ open, onOpenChange, onSuccess }: BatchExpenseFormProps) {
  const [rows, setRows] = useState<BatchExpenseRow[]>([]);
  const [globalDate, setGlobalDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [useShamsi, setUseShamsi] = useState(false);
  const [globalShamsiDate, setGlobalShamsiDate] = useState('');
  const [globalCategory, setGlobalCategory] = useState('');
  const [globalPaymentMethod, setGlobalPaymentMethod] = useState('');
  const [globalPaidTo, setGlobalPaidTo] = useState('');
  const [globalPaidToId, setGlobalPaidToId] = useState<string | undefined>();
  const [globalPaidToContractorId, setGlobalPaidToContractorId] = useState<string | undefined>();
  const [globalPaidToMode, setGlobalPaidToMode] = useState<PaidToMode>('custom');
  const [globalPaidBy, setGlobalPaidBy] = useState('');
  const [globalPaidById, setGlobalPaidById] = useState<string | undefined>();
  const [globalWalletId, setGlobalWalletId] = useState('');
  const [globalDeductFromWallet, setGlobalDeductFromWallet] = useState(true);
  const [globalNotes, setGlobalNotes] = useState('');
  const [globalTags, setGlobalTags] = useState('');
  // Global Notes/Tags draft locally and propagate to all rows on blur —
  // per-keystroke propagation rebuilds every row object.
  const [globalNotesDraft, setGlobalNotesDraft] = useState('');
  const [globalTagsDraft, setGlobalTagsDraft] = useState('');
  const [itemsModalOpen, setItemsModalOpen] = useState(false);
  const [activeRowIndex, setActiveRowIndex] = useState<number | null>(null);
  const [employeeList, setEmployeeList] = useState<
    ReturnType<typeof useEmployeeStore.getState>['employeeList']
  >([]);
  const [allEmployees, setAllEmployees] = useState<AllEmployeeOption[]>([]);
  const [allContractors, setAllContractors] = useState<AllContractorOption[]>([]);
  const [companyWallets, setCompanyWallets] = useState<CompanyWalletOption[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLoadingData, setIsLoadingData] = useState(false);
  const [globalPaidByPopoverOpen, setGlobalPaidByPopoverOpen] = useState(false);
  const [globalPaidToPopoverOpen, setGlobalPaidToPopoverOpen] = useState(false);
  const [paidByCustomDraft, setPaidByCustomDraft] = useState('');
  const [paidToCustomDraft, setPaidToCustomDraft] = useState('');
  const cellRefs = useRef<Map<string, HTMLTableCellElement>>(new Map());
  const focusAfterRender = useRef<{ row: number; col: string } | null>(null);
  // Employee ids that hold a cash-advance wallet (fetched once per open, so
  // store updates can re-filter without refetching the wallets).
  const withWalletIdsRef = useRef<Set<string>>(new Set());
  const cancelledRef = useRef(false);
  // Current row count for closures that must not invalidate the columns memo.
  const rowsLengthRef = useRef(0);

  const storeEmployeeList = useEmployeeStore((s) => s.employeeList);
  const fetchEmployeeList = useEmployeeStore((s) => s.fetchEmployeeList);
  const bulkCreateExpenses = useBulkCreateExpenses();
  rowsLengthRef.current = rows.length;

  useEffect(() => {
    if (open) {
      cancelledRef.current = false;
      idCounter = 0;
      const today = format(new Date(), 'yyyy-MM-dd');
      setGlobalDate(today);
      setGlobalShamsiDate(gregorianToShamsi(new Date(today)));
      setUseShamsi(false);
      setGlobalCategory('');
      setGlobalPaymentMethod('');
      setGlobalPaidTo('');
      setGlobalPaidToId(undefined);
      setGlobalPaidToContractorId(undefined);
      setGlobalPaidToMode('custom');
      setGlobalPaidBy('');
      setGlobalPaidById(undefined);
      setGlobalWalletId('');
      setGlobalDeductFromWallet(true);
      setGlobalNotes('');
      setGlobalNotesDraft('');
      setGlobalTagsDraft('');
      setIsLoadingData(true);

      // All lookups run concurrently; the loading spinner clears when every
      // one of them settles (not just the last-started fetch).
      const walletAccountIds = new Set<string>();
      const tasks: Promise<unknown>[] = [
        Promise.resolve(fetchEmployeeList()),
        employeesApi
          .getList()
          .then((res) => {
            if (res.data) setAllEmployees(res.data as AllEmployeeOption[]);
          })
          .catch(() => {}),
        contractorsApi
          .getList()
          .then((res) => {
            if (res.data) setAllContractors(res.data as AllContractorOption[]);
          })
          .catch(() => {}),
        cashAdvanceApi
          .getEmployeeWallets()
          .then((res) => {
            if (res.data) {
              for (const a of res.data) walletAccountIds.add(a.employeeId);
              withWalletIdsRef.current = walletAccountIds;
              setEmployeeList(
                useEmployeeStore.getState().employeeList.filter((e) => walletAccountIds.has(e.id))
              );
            }
          })
          .catch(() => {}),
        walletApi
          .list()
          .then((res) => {
            if (res.data) {
              setCompanyWallets(
                (res.data as CompanyWalletOption[]).filter((w) => w.isActive)
              );
            }
          })
          .catch(() => {}),
      ];
      Promise.allSettled(tasks).finally(() => {
        if (!cancelledRef.current) setIsLoadingData(false);
      });

      setRows([createEmptyRow(today)]);
    }
    return () => {
      cancelledRef.current = true;
    };
  }, [open, fetchEmployeeList]);

  // Keep the employee list in sync when the store fetch lands — re-filter
  // with the cached wallet-account ids instead of refetching the wallets.
  useEffect(() => {
    if (!open) return;
    if (withWalletIdsRef.current.size === 0) return;
    setEmployeeList(
      storeEmployeeList.filter((e) => withWalletIdsRef.current.has(e.id))
    );
  }, [storeEmployeeList, open]);

  const handleToggleShamsi = useCallback(() => {
    setUseShamsi((prev) => {
      const next = !prev;
      if (next) {
        setGlobalShamsiDate(gregorianToShamsi(new Date(globalDate)));
      } else {
        const g = shamsiToGregorian(globalShamsiDate);
        if (g) setGlobalDate(g);
      }
      return next;
    });
  }, [globalDate, globalShamsiDate]);

  const handleGlobalDateChange = useCallback((value: string) => {
    setGlobalDate(value);
    setRows((prev) => prev.map((r) => ({ ...r, expenseDate: value })));
  }, []);

  const handleGlobalShamsiChange = useCallback((value: string) => {
    setGlobalShamsiDate(value);
    const g = shamsiToGregorian(value);
    if (g) {
      setGlobalDate(g);
      setRows((prev) => prev.map((r) => ({ ...r, expenseDate: g })));
    }
  }, []);

  const handleGlobalCategoryChange = useCallback((value: string) => {
    setGlobalCategory(value);
    setRows((prev) => prev.map((r) => ({ ...r, category: value })));
  }, []);

  const handleGlobalPaymentMethodChange = useCallback((value: string) => {
    setGlobalPaymentMethod(value);
    setRows((prev) => prev.map((r) => ({ ...r, paymentMethod: value })));
  }, []);

  const handleGlobalPaidToChange = useCallback(
    (employeeId: string | undefined, contractorId: string | undefined, name: string) => {
      setGlobalPaidToId(employeeId);
      setGlobalPaidToContractorId(contractorId);
      setGlobalPaidTo(name);
      setRows((prev) =>
        prev.map((r) => ({
          ...r,
          paidToId: employeeId,
          paidToContractorId: contractorId,
          paidTo: name,
        }))
      );
    },
    []
  );

  const handleGlobalPaidToModeChange = useCallback((mode: PaidToMode) => {
    setGlobalPaidToMode(mode);
    setGlobalPaidToId(undefined);
    setGlobalPaidToContractorId(undefined);
    setGlobalPaidTo('');
    setRows((prev) =>
      prev.map((r) => ({
        ...r,
        paidToId: undefined,
        paidToContractorId: undefined,
        paidTo: '',
      }))
    );
  }, []);

  const handleGlobalPaidByChange = useCallback(
    (employeeId: string | undefined, name: string) => {
      setGlobalPaidById(employeeId);
      setGlobalPaidBy(name);
      setRows((prev) =>
        prev.map((r) => ({ ...r, paidById: employeeId, paidBy: name }))
      );
    },
    []
  );

  const handleGlobalWalletChange = useCallback((value: string) => {
    setGlobalWalletId(value);
    const walletValue = value === '__none__' ? '' : value;
    const deduct = walletValue ? false : true;
    setGlobalDeductFromWallet(deduct);
    const userName = useExpenseStore.getState().user?.name;
    // When a company wallet is selected and no payer has been chosen yet,
    // default the payer to the current user.
    const autoFill = !!(walletValue && !globalPaidById && !globalPaidBy && userName);
    if (autoFill) setGlobalPaidBy(userName);
    setRows((prev) =>
      prev.map((r) => ({
        ...r,
        walletId: walletValue || undefined,
        deductFromWallet: deduct,
        paidBy: autoFill && !r.paidById && !r.paidBy ? userName! : r.paidBy,
      }))
    );
  }, [globalPaidBy, globalPaidById]);

  const handleGlobalDeductChange = useCallback((checked: boolean) => {
    setGlobalDeductFromWallet(checked);
    setRows((prev) => prev.map((r) => ({ ...r, deductFromWallet: checked })));
  }, []);

  const handleGlobalNotesChange = useCallback((value: string) => {
    setGlobalNotes(value);
    setRows((prev) => {
      if (prev.every((r) => r.notes === value)) return prev;
      return prev.map((r) => ({ ...r, notes: value }));
    });
  }, []);

  const handleGlobalTagsChange = useCallback((value: string) => {
    setGlobalTags(value);
    setRows((prev) => {
      if (prev.every((r) => r.tags === value)) return prev;
      return prev.map((r) => ({ ...r, tags: value }));
    });
  }, []);

  const updateItem = useCallback(
    (index: number, field: keyof BatchExpenseRow, value: string | number | boolean | undefined) => {
      setRows((prev) => {
        const target = prev[index];
        if (!target) return prev;

        let newRow = { ...target };

        if (field === 'walletId') {
          const walletValue = value ? String(value) : '';
          newRow.walletId = walletValue || undefined;
          newRow.deductFromWallet = walletValue ? false : true;
          if (walletValue && !newRow.paidById && !newRow.paidBy) {
            newRow.paidBy = useExpenseStore.getState().user?.name ?? '';
          }
        } else if (field === 'paidById') {
          newRow.paidById = value ? String(value) : undefined;
        } else if (field === 'paidToId') {
          newRow.paidToId = value ? String(value) : undefined;
          if (value) newRow.paidToContractorId = undefined;
        } else if (field === 'paidToContractorId') {
          newRow.paidToContractorId = value ? String(value) : undefined;
          if (value) newRow.paidToId = undefined;
        } else if (field === 'amount') {
          newRow.amount = Number(value) || 0;
        } else {
          (newRow as any)[field] = value;
        }

        if ((field === 'category' || field === 'amount') && newRow.category && newRow.amount > 0 && !newRow.description) {
          const defaults = CATEGORY_DEFAULT_ITEMS[newRow.category as Category];
          if (defaults) {
            const item: ExpenseItem = {
              id: `auto_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              itemName: defaults.itemName,
              quantity: 1,
              unit: defaults.unit,
              unitPrice: newRow.amount,
              total: newRow.amount,
            };
            newRow = { ...newRow, description: JSON.stringify([item]) };
          }
        }

        if (field === 'amount' && newRow.amount > 0 && newRow.description) {
          try {
            const parsed = JSON.parse(newRow.description);
            if (Array.isArray(parsed) && parsed.length === 1 && parsed[0].id?.startsWith('auto_')) {
              const updated = parsed.map((item: ExpenseItem) => ({
                ...item,
                unitPrice: newRow.amount,
                total: newRow.amount * item.quantity,
              }));
              newRow = { ...newRow, description: JSON.stringify(updated) };
            }
          } catch {
            // Not valid JSON, skip
          }
        }

        return prev.map((r, i) => (i === index ? newRow : r));
      });
    },
    []
  );

  const removeRow = useCallback((index: number) => {
    setRows((prev) => {
      if (prev.length <= 1) return prev;
      return prev.filter((_, i) => i !== index);
    });
  }, []);

  const addRow = useCallback(() => {
    setRows((prev) => [
      ...prev,
      createEmptyRow(globalDate, {
        category: globalCategory,
        paymentMethod: globalPaymentMethod,
        paidTo: globalPaidTo,
        paidToId: globalPaidToId,
        paidToContractorId: globalPaidToContractorId,
        paidBy: globalPaidBy,
        paidById: globalPaidById,
        walletId: globalWalletId || undefined,
        deductFromWallet: globalWalletId ? false : globalDeductFromWallet,
        notes: globalNotes,
        tags: globalTags,
      }),
    ]);
  }, [globalDate, globalCategory, globalPaymentMethod, globalPaidTo, globalPaidToId, globalPaidToContractorId, globalPaidBy, globalPaidById, globalWalletId, globalDeductFromWallet, globalNotes, globalTags]);

  const columns = useMemo<ColumnDef<BatchExpenseRow>[]>(
    () => [
      {
        id: 'rowNumber',
        header: '#',
        cell: ({ row }) => (
          <span className="text-muted-foreground text-xs tabular-nums">
            {row.index + 1}
          </span>
        ),
        size: 32,
        enableResizing: false,
      },
      {
        id: 'title',
        header: 'Title *',
        cell: ({ row }) => (
          <EditTextCell
            value={row.original.title}
            rowIndex={row.index}
            field="title"
            className={`h-8 border-0 shadow-none focus-visible:ring-1 bg-transparent px-1 text-xs ${
              missingField(row.original, 'title') ? INVALID_CELL_CLASS : ''
            }`}
            onUpdate={updateItem}
          />
        ),
        size: 180,
      },
      {
        id: 'category',
        header: 'Category *',
        cell: ({ row }) => (
          <Select
            value={row.original.category}
            onValueChange={(v) => updateItem(row.index, 'category', v)}
          >
            <SelectTrigger
              className={`h-8 w-full border-0 shadow-none bg-transparent px-1 text-xs ${
                missingField(row.original, 'category') ? INVALID_CELL_CLASS : ''
              }`}
            >
              <SelectValue placeholder="Select" />
            </SelectTrigger>
            <SelectContent>
              {CATEGORIES.map((cat) => (
                <SelectItem key={cat} value={cat}>
                  {CATEGORY_LABELS[cat]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ),
        size: 90,
      },
      {
        id: 'amount',
        header: 'Amount *',
        cell: ({ row }) => (
          <EditNumberCell
            value={row.original.amount}
            rowIndex={row.index}
            field="amount"
            className={`h-8 border-0 shadow-none focus-visible:ring-1 bg-transparent px-1 text-xs text-right font-mono ${
              missingField(row.original, 'amount') ? INVALID_CELL_CLASS : ''
            }`}
            onUpdate={updateItem}
          />
        ),
        size: 110,
      },
      {
        id: 'paymentMethod',
        header: 'Payment *',
        cell: ({ row }) => (
          <Select
            value={row.original.paymentMethod}
            onValueChange={(v) => updateItem(row.index, 'paymentMethod', v)}
          >
            <SelectTrigger
              className={`h-8 w-full border-0 shadow-none bg-transparent px-1 text-xs ${
                missingField(row.original, 'paymentMethod') ? INVALID_CELL_CLASS : ''
              }`}
            >
              <SelectValue placeholder="Select" />
            </SelectTrigger>
            <SelectContent>
              {PAYMENT_METHODS.map((pm) => (
                <SelectItem key={pm} value={pm}>
                  {PAYMENT_METHOD_LABELS[pm]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ),
        size: 120,
      },
      {
        id: 'paidTo',
        header: 'Paid To *',
        cell: ({ row }) => (
          <PaidToCell
            value={row.original.paidTo}
            paidToId={row.original.paidToId}
            paidToContractorId={row.original.paidToContractorId}
            rowIndex={row.index}
            employeeList={allEmployees}
            contractorList={allContractors}
            className={missingField(row.original, 'paidTo') ? INVALID_CELL_CLASS : ''}
            onUpdate={updateItem}
          />
        ),
        size: 160,
      },
      {
        id: 'paidBy',
        header: 'Paid By *',
        cell: ({ row }) => (
          <PaidByCell
            value={row.original.paidBy}
            paidById={row.original.paidById}
            rowIndex={row.index}
            employeeList={employeeList}
            className={missingField(row.original, 'paidBy') ? INVALID_CELL_CLASS : ''}
            onUpdate={updateItem}
          />
        ),
        size: 160,
      },
      {
        id: 'expenseDate',
        header: 'Date *',
        cell: ({ row }) => (
          <EditDateCell
            value={row.original.expenseDate}
            rowIndex={row.index}
            className={`h-8 border-0 shadow-none focus-visible:ring-1 bg-transparent px-1 text-xs ${
              missingField(row.original, 'expenseDate') ? INVALID_CELL_CLASS : ''
            }`}
            onUpdate={updateItem}
          />
        ),
        size: 130,
      },
      {
        id: 'walletId',
        header: 'Company Wallet',
        cell: ({ row }) => (
          <Select
            value={row.original.walletId ?? ''}
            onValueChange={(v) =>
              updateItem(row.index, 'walletId', v === '__none__' ? '' : v)
            }
          >
            <SelectTrigger
              className={`h-8 w-full border-0 shadow-none bg-transparent px-1 text-xs ${
                missingField(row.original, 'walletId') ? INVALID_CELL_CLASS : ''
              }`}
            >
              <SelectValue placeholder="None" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">None</SelectItem>
              {companyWallets.map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ),
        size: 130,
      },
      {
        id: 'deductFromWallet',
        header: 'Deduct',
        cell: ({ row }) => {
          const disabled = !row.original.paidById || !!row.original.walletId;
          return (
            <div className="flex justify-center">
              <Checkbox
                checked={disabled ? false : row.original.deductFromWallet}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  updateItem(row.index, 'deductFromWallet', checked === true)
                }
              />
            </div>
          );
        },
        size: 64,
        enableResizing: false,
      },
      {
        id: 'notes',
        header: 'Notes',
        cell: ({ row }) => (
          <EditTextCell
            value={row.original.notes}
            rowIndex={row.index}
            field="notes"
            onUpdate={updateItem}
          />
        ),
        size: 120,
      },
      {
        id: 'tags',
        header: 'Tags',
        cell: ({ row }) => (
          <EditTextCell
            value={row.original.tags}
            rowIndex={row.index}
            field="tags"
            placeholder="tag1, tag2"
            onUpdate={updateItem}
          />
        ),
        size: 120,
      },
      {
        id: 'items',
        header: 'Items',
        cell: ({ row }) => {
          const count = (() => {
            try {
              const parsed = JSON.parse(row.original.description);
              return Array.isArray(parsed) ? parsed.length : 0;
            } catch {
              return 0;
            }
          })();
          return (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-xs px-2"
              onClick={() => {
                setActiveRowIndex(row.index);
                setItemsModalOpen(true);
              }}
            >
              <TableIcon className="mr-1 h-3 w-3" />
              {count > 0 ? `Items (${count})` : '+ Items'}
            </Button>
          );
        },
        size: 100,
      },
      {
        id: 'actions',
        header: '',
        cell: ({ row }) => (
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground hover:text-destructive"
            onClick={() => removeRow(row.index)}
            // Read the live count from the ref so the columns memo does not
            // depend on rows.length (which would rebuild every cell).
            disabled={rowsLengthRef.current <= 1}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        ),
        size: 40,
        enableResizing: false,
      },
    ],
    [updateItem, removeRow, employeeList, allEmployees, allContractors, companyWallets]
  );

  const table = useReactTable({
    data: rows,
    columns,
    getCoreRowModel: coreRowModel,
    getRowId: (row) => row.id,
  });

  const navigableColumnIds = ['title', 'category', 'amount', 'paymentMethod', 'paidTo', 'paidBy', 'expenseDate', 'walletId', 'notes', 'tags'];

  const activeRowDescription = activeRowIndex !== null ? rows[activeRowIndex]?.description : undefined;

  const modalItems: ExpenseItem[] = useMemo(() => {
    if (!activeRowDescription) return [];
    try {
      const parsed = JSON.parse(activeRowDescription);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }, [activeRowDescription]);

  useEffect(() => {
    const target = focusAfterRender.current;
    if (!target) return;
    focusAfterRender.current = null;
    const key = `${target.row}-${target.col}`;
    const cell = cellRefs.current.get(key);
    if (!cell) return;
    const focusable = cell.querySelector<HTMLElement>('input, button, [tabindex]:not([tabindex="-1"])');
    if (!focusable) return;
    const raf = requestAnimationFrame(() => focusable.focus());
    return () => cancelAnimationFrame(raf);
  }, [rows.length]);

  const handleCellKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;

      const td = (e.target as HTMLElement).closest<HTMLTableCellElement>('[data-cell-key]');
      if (!td) return;
      const cellKey = td.dataset.cellKey;
      if (!cellKey) return;

      const [rowStr, colId] = cellKey.split('-');
      const rowIndex = parseInt(rowStr, 10);
      const colIndex = navigableColumnIds.indexOf(colId);
      if (colIndex === -1) return;

      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.target instanceof HTMLInputElement) {
        const input = e.target;
        if (e.key === 'ArrowLeft' && (input.selectionStart ?? 0) !== 0) return;
        if (e.key === 'ArrowRight' && (input.selectionEnd ?? 0) !== input.value.length) return;
      }

      e.preventDefault();

      let targetRow = rowIndex;
      let targetCol = colIndex;

      switch (e.key) {
        case 'ArrowUp':
          targetRow = Math.max(0, rowIndex - 1);
          break;
        case 'ArrowDown':
          targetRow = rowIndex + 1;
          break;
        case 'ArrowLeft':
          targetCol = Math.max(0, colIndex - 1);
          break;
        case 'ArrowRight':
          targetCol = Math.min(navigableColumnIds.length - 1, colIndex + 1);
          break;
      }

      if (e.key === 'ArrowDown' && targetRow >= rows.length) {
        addRow();
        focusAfterRender.current = { row: rows.length, col: navigableColumnIds[colIndex] };
        return;
      }

      targetRow = Math.min(targetRow, rows.length - 1);
      if (targetRow === rowIndex && targetCol === colIndex) return;

      const targetKey = `${targetRow}-${navigableColumnIds[targetCol]}`;
      const targetCell = cellRefs.current.get(targetKey);
      if (!targetCell) return;

      const focusable = targetCell.querySelector<HTMLElement>('input, button, [tabindex]:not([tabindex="-1"])');
      focusable?.focus();
    },
    [rows.length, addRow]
  );

  const validRows = useMemo(() => rows.filter(rowIsComplete), [rows]);

  const totalAmount = useMemo(
    () => rows.reduce((sum, r) => sum + (r.amount || 0), 0),
    [rows]
  );

  const handleSaveItems = useCallback((description: string) => {
    if (activeRowIndex !== null) {
      updateItem(activeRowIndex, 'description', description);
    }
    setItemsModalOpen(false);
    setActiveRowIndex(null);
  }, [activeRowIndex, updateItem]);

  // Pre-submit guard: each referenced company wallet must cover its share of
  // the batch. Mirrors the server's fail-fast check so the user learns about
  // a shortfall before waiting on a doomed request.
  const walletShortfalls = useMemo(() => {
    const totals = new Map<string, number>();
    for (const r of validRows) {
      if (r.walletId) {
        totals.set(r.walletId, (totals.get(r.walletId) ?? 0) + (r.amount || 0));
      }
    }
    const shortfalls: { name: string; needed: number; balance: number }[] = [];
    for (const [walletId, needed] of totals) {
      const wallet = companyWallets.find((w) => w.id === walletId);
      if (wallet && wallet.balance < needed) {
        shortfalls.push({ name: wallet.name, needed, balance: wallet.balance });
      }
    }
    return shortfalls;
  }, [validRows, companyWallets]);

  const handleSubmit = useCallback(async () => {
    if (useShamsi) {
      const g = shamsiToGregorian(globalShamsiDate);
      if (!g) {
        toast.error('Invalid Shamsi date. Use the format 1404/05/03.');
        return;
      }
    }

    // Reuse the memoized valid rows (same predicate as the summary bar).
    const valid = validRows;

    if (valid.length === 0) {
      toast.error('No valid rows to save. Complete all required fields for at least one row.');
      return;
    }

    if (walletShortfalls.length > 0) {
      const first = walletShortfalls[0];
      toast.error(
        `Insufficient balance in wallet "${first.name}" (Afs ${first.balance.toLocaleString('en-US', { minimumFractionDigits: 2 })}). This batch needs Afs ${first.needed.toLocaleString('en-US', { minimumFractionDigits: 2 })} — fund it or reduce the amounts.`
      );
      return;
    }

    const invalid = rows.length - valid.length;
    if (invalid > 0) {
      toast.warning(`${invalid} row(s) are incomplete and will be skipped.`);
    }

    setIsSubmitting(true);
    try {
      const records: BulkExpenseRecord[] = valid.map((r) => ({
        title: r.title,
        category: r.category as Category,
        amount: r.amount,
        paymentMethod: r.paymentMethod as PaymentMethod,
        paidTo: r.paidTo,
        paidToId: r.paidToId ?? null,
        paidToContractorId: r.paidToContractorId ?? null,
        paidBy: r.paidBy,
        expenseDate: r.expenseDate,
        paidById: r.paidById ?? null,
        walletId: r.walletId ?? null,
        deductFromWallet: r.walletId ? false : r.deductFromWallet,
        notes: r.notes || null,
        tags: r.tags || null,
        description: r.description || null,
      }));

      const res = await bulkCreateExpenses.mutateAsync(records);
      toast.success(res.message ?? `${valid.length} expenses created successfully`);
      onSuccess();
      onOpenChange(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create expenses';
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  }, [rows, validRows, walletShortfalls, useShamsi, globalShamsiDate, bulkCreateExpenses, onSuccess, onOpenChange]);

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onKeyDown={(e) => {
          // Ctrl/Cmd+Enter submits the batch from anywhere in the dialog.
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            if (!isSubmitting) handleSubmit();
          }
        }}
        className="sm:max-w-[98vw] max-h-[90vh] flex flex-col"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Receipt className="size-5 text-emerald-600" />
            Batch Expense Entry
          </DialogTitle>
          <DialogDescription>
            Add multiple expenses at once. Each row represents one expense.
          </DialogDescription>
        </DialogHeader>

        {/* Global Settings */}
        <div className="flex items-center gap-4 py-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm text-muted-foreground whitespace-nowrap">Date:</span>
            {useShamsi ? (
              <Input
                value={globalShamsiDate}
                onChange={(e) => handleGlobalShamsiChange(e.target.value)}
                placeholder="1404/05/03"
                className="h-8 w-[120px] text-xs"
              />
            ) : (
              <Input
                type="date"
                value={globalDate}
                onChange={(e) => handleGlobalDateChange(e.target.value)}
                className="h-8 w-[150px] text-xs"
              />
            )}
            <button
              type="button"
              role="switch"
              aria-checked={useShamsi}
              onClick={handleToggleShamsi}
              className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors ${
                useShamsi ? 'bg-emerald-600' : 'bg-input'
              }`}
            >
              <span
                className={`pointer-events-none block h-4 w-4 rounded-full bg-white shadow-lg ring-0 transition-transform ${
                  useShamsi ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
            <span className="text-xs text-muted-foreground whitespace-nowrap">Shamsi</span>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground whitespace-nowrap">Category:</span>
            <Select value={globalCategory} onValueChange={handleGlobalCategoryChange}>
              <SelectTrigger className="h-8 w-[170px] text-xs">
                <SelectValue placeholder="All rows" />
              </SelectTrigger>
              <SelectContent>
                {CATEGORIES.map((cat) => (
                  <SelectItem key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground whitespace-nowrap">Payment:</span>
            <Select value={globalPaymentMethod} onValueChange={handleGlobalPaymentMethodChange}>
              <SelectTrigger className="h-8 w-[150px] text-xs">
                <SelectValue placeholder="All rows" />
              </SelectTrigger>
              <SelectContent>
                {PAYMENT_METHODS.map((pm) => (
                  <SelectItem key={pm} value={pm}>
                    {PAYMENT_METHOD_LABELS[pm]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground whitespace-nowrap">Paid To:</span>
            <Popover open={globalPaidToPopoverOpen} onOpenChange={setGlobalPaidToPopoverOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  role="combobox"
                  className="h-8 w-[180px] justify-between text-xs font-normal"
                >
                  <span className="truncate">
                    {globalPaidToId
                      ? allEmployees.find((e) => e.id === globalPaidToId)?.fullName ?? globalPaidTo
                      : globalPaidToContractorId
                        ? allContractors.find((c) => c.id === globalPaidToContractorId)?.contractorName ?? globalPaidTo
                        : globalPaidTo || 'All rows'}
                  </span>
                  <ChevronDown className="ml-1 h-3 w-3 shrink-0 opacity-50" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-[340px] p-0">
                <div className="flex items-center gap-1 p-2 border-b">
                  {PAID_TO_MODES.map((m) => (
                    <Button
                      key={m.value}
                      type="button"
                      variant={globalPaidToMode === m.value ? 'default' : 'ghost'}
                      size="sm"
                      className={`h-6 text-xs px-2 ${globalPaidToMode === m.value ? 'bg-emerald-600 hover:bg-emerald-700 text-white' : ''}`}
                      onClick={() => handleGlobalPaidToModeChange(m.value)}
                    >
                      {m.label}
                    </Button>
                  ))}
                </div>
                {globalPaidToMode === 'employee' && (
                  <Command>
                    <CommandInput placeholder="Search employee..." />
                    <CommandList>
                      <CommandEmpty>No employee found.</CommandEmpty>
                      {allEmployees.map((emp) => (
                        <CommandItem
                          key={emp.id}
                          value={emp.fullName}
                          onSelect={() => {
                            handleGlobalPaidToChange(emp.id, undefined, emp.fullName);
                            setGlobalPaidToPopoverOpen(false);
                          }}
                        >
                          <Check
                            className="mr-2 h-4 w-4"
                            style={{ opacity: globalPaidToId === emp.id ? 1 : 0 }}
                          />
                          <span className="flex flex-1 items-center justify-between gap-2">
                            <span className="truncate">
                              {emp.fullName} — {emp.jobTitle} ({DEPARTMENT_LABELS[emp.department as Department] ?? emp.department})
                            </span>
                            {emp.status !== 'ACTIVE' && (
                              <span className="text-xs text-muted-foreground shrink-0">
                                {EMPLOYEE_STATUS_LABELS[emp.status as EmployeeStatus]}
                              </span>
                            )}
                          </span>
                        </CommandItem>
                      ))}
                    </CommandList>
                  </Command>
                )}
                {globalPaidToMode === 'contractor' && (
                  <Command>
                    <CommandInput placeholder="Search contractor..." />
                    <CommandList>
                      <CommandEmpty>No contractor found.</CommandEmpty>
                      {allContractors.map((c) => (
                        <CommandItem
                          key={c.id}
                          value={c.contractorName}
                          onSelect={() => {
                            handleGlobalPaidToChange(undefined, c.id, c.contractorName);
                            setGlobalPaidToPopoverOpen(false);
                          }}
                        >
                          <Check
                            className="mr-2 h-4 w-4"
                            style={{ opacity: globalPaidToContractorId === c.id ? 1 : 0 }}
                          />
                          <span className="flex flex-1 items-center justify-between gap-2">
                            <span className="truncate">{c.contractorName}</span>
                            {c.status !== 'ACTIVE' && (
                              <span className="text-xs text-muted-foreground shrink-0">
                                {CONTRACTOR_STATUS_LABELS[c.status as ContractorStatus]}
                              </span>
                            )}
                          </span>
                        </CommandItem>
                      ))}
                    </CommandList>
                  </Command>
                )}
                {globalPaidToMode === 'custom' && (
                  <div className="p-2">
                    <Input
                      placeholder="Type a custom recipient name..."
                      value={paidToCustomDraft}
                      onChange={(e) => setPaidToCustomDraft(e.target.value)}
                      className="h-8 text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="mt-1 h-7 w-full text-xs"
                      disabled={!paidToCustomDraft.trim()}
                      onClick={() => {
                        handleGlobalPaidToChange(undefined, undefined, paidToCustomDraft.trim());
                        setPaidToCustomDraft('');
                        setGlobalPaidToPopoverOpen(false);
                      }}
                    >
                      Use &quot;{paidToCustomDraft.trim()}&quot; as recipient
                    </Button>
                  </div>
                )}
              </PopoverContent>
            </Popover>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground whitespace-nowrap">Paid By:</span>
            <Popover open={globalPaidByPopoverOpen} onOpenChange={setGlobalPaidByPopoverOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  role="combobox"
                  className="h-8 w-[180px] justify-between text-xs font-normal"
                >
                  <span className="truncate">
                    {globalPaidById
                      ? employeeList.find((e) => e.id === globalPaidById)?.fullName ?? globalPaidBy
                      : globalPaidBy || 'All rows'}
                  </span>
                  <ChevronDown className="ml-1 h-3 w-3 shrink-0 opacity-50" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-[340px] p-0">
                <div className="p-2 border-b">
                  <Input
                    placeholder="Type a custom payer name..."
                    value={paidByCustomDraft}
                    onChange={(e) => setPaidByCustomDraft(e.target.value)}
                    className="h-8 text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-1 h-7 w-full text-xs"
                    disabled={!paidByCustomDraft.trim()}
                    onClick={() => {
                      handleGlobalPaidByChange(undefined, paidByCustomDraft.trim());
                      setPaidByCustomDraft('');
                      setGlobalPaidByPopoverOpen(false);
                    }}
                  >
                    Use &quot;{paidByCustomDraft.trim()}&quot; as payer
                  </Button>
                </div>
                <Command>
                  <CommandInput placeholder="Search employee..." />
                  <CommandList>
                    <CommandEmpty>No employee found.</CommandEmpty>
                    {employeeList.map((emp) => (
                      <CommandItem
                        key={emp.id}
                        value={emp.fullName}
                        onSelect={() => {
                          handleGlobalPaidByChange(emp.id, emp.fullName);
                          setGlobalPaidByPopoverOpen(false);
                        }}
                      >
                        <Check
                          className="mr-2 h-4 w-4"
                          style={{ opacity: globalPaidById === emp.id ? 1 : 0 }}
                        />
                        {emp.fullName} — {emp.jobTitle} (
                        {DEPARTMENT_LABELS[emp.department as Department] ?? emp.department})
                      </CommandItem>
                    ))}
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground whitespace-nowrap">Wallet:</span>
            <Select
              value={globalWalletId || '__none__'}
              onValueChange={handleGlobalWalletChange}
            >
              <SelectTrigger className="h-8 w-[150px] text-xs">
                <SelectValue placeholder="None" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">None</SelectItem>
                {companyWallets.map((w) => (
                  <SelectItem key={w.id} value={w.id}>
                    {w.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground whitespace-nowrap">Deduct:</span>
            <Checkbox
              checked={globalWalletId ? false : globalDeductFromWallet}
              disabled={!!globalWalletId}
              onCheckedChange={(checked) => handleGlobalDeductChange(checked === true)}
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground whitespace-nowrap">Notes:</span>
            <Input
              value={globalNotesDraft}
              onChange={(e) => setGlobalNotesDraft(e.target.value)}
              onBlur={() => handleGlobalNotesChange(globalNotesDraft)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  handleGlobalNotesChange(globalNotesDraft);
                  (e.target as HTMLInputElement).blur();
                }
              }}
              className="h-8 w-[140px] text-xs"
              placeholder="—"
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground whitespace-nowrap">Tags:</span>
            <Input
              value={globalTagsDraft}
              onChange={(e) => setGlobalTagsDraft(e.target.value)}
              onBlur={() => handleGlobalTagsChange(globalTagsDraft)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  handleGlobalTagsChange(globalTagsDraft);
                  (e.target as HTMLInputElement).blur();
                }
              }}
              className="h-8 w-[140px] text-xs"
              placeholder="tag1, tag2"
            />
          </div>
        </div>

        {/* Toolbar */}
        <div className="flex items-center justify-between gap-2 py-1">
          <Button type="button" size="sm" variant="outline" onClick={addRow}>
            <Plus className="mr-1.5 h-4 w-4" />
            Add Row
          </Button>
        </div>

        {/* Grid */}
        <div
          onKeyDown={handleCellKeyDown}
          className="flex-1 min-h-0 border rounded-md overflow-auto"
        >
          {isLoadingData ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <ScrollArea className="h-full">
              <Table>
                <TableHeader>
                  {table.getHeaderGroups().map((headerGroup) => (
                    <TableRow key={headerGroup.id}>
                      {headerGroup.headers.map((header) => (
                        <TableHead
                          key={header.id}
                          style={{
                            width: header.getSize() !== 150 ? header.getSize() : undefined,
                            minWidth: header.getSize() !== 150 ? header.getSize() : undefined,
                          }}
                          className="bg-muted/50 text-xs font-semibold uppercase tracking-wider whitespace-nowrap"
                        >
                          {header.isPlaceholder
                            ? null
                            : flexRender(header.column.columnDef.header, header.getContext())}
                        </TableHead>
                      ))}
                    </TableRow>
                  ))}
                </TableHeader>
                <TableBody>
                  {table.getRowModel().rows.length > 0 ? (
                    table.getRowModel().rows.map((row) => (
                      <TableRow key={row.id} className="group hover:bg-muted/30">
                        {row.getVisibleCells().map((cell) => (
                          <TableCell
                            key={cell.id}
                            data-cell-key={`${row.index}-${cell.column.id}`}
                            ref={(el) => {
                              const key = `${row.index}-${cell.column.id}`;
                              if (el) cellRefs.current.set(key, el);
                              else cellRefs.current.delete(key);
                            }}
                            className="py-1 px-1.5"
                          >
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))
                  ) : (
                    <TableRow>
                      <TableCell
                        colSpan={columns.length}
                        className="h-32 text-center text-muted-foreground"
                      >
                        No rows. Click "Add Row" to get started.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </ScrollArea>
          )}
        </div>

        {/* Summary Bar */}
        <div className="flex items-center justify-between gap-3 px-3 py-2 bg-muted/30 rounded-md border">
          <div className="flex items-center gap-3 text-sm text-muted-foreground">
            <span>Rows: {rows.length}</span>
            <span className="text-muted-foreground">|</span>
            <span>Valid: {validRows.length}</span>
            <span className="text-muted-foreground">|</span>
            <span>
              Total:{' '}
              <span className="font-mono tabular-nums">
                Afs {totalAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </span>
            </span>
          </div>
          {validRows.length < rows.length && rows.length > 0 && (
            <span className="text-xs text-amber-600">
              {rows.length - validRows.length} row(s) need required fields
            </span>
          )}
          {walletShortfalls.length > 0 && (
            <span className="text-xs text-destructive">
              {walletShortfalls
                .map(
                  (s) =>
                    `Wallet "${s.name}" is short by Afs ${(
                      s.needed - s.balance
                    ).toLocaleString('en-US', { minimumFractionDigits: 2 })}`
                )
                .join(' · ')}
            </span>
          )}
        </div>

        {/* Footer */}
        <DialogFooter className="gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleSubmit}
            disabled={isSubmitting || validRows.length === 0}
            title="Ctrl/Cmd+Enter"
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save {validRows.length > 0 ? `${validRows.length} Expense${validRows.length > 1 ? 's' : ''}` : 'Expenses'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <ExpenseItemsModal
      open={itemsModalOpen}
      onOpenChange={setItemsModalOpen}
      items={modalItems}
      onSave={handleSaveItems}
    />
    </>
  );
}
