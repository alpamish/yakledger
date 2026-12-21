'use client';

/**
 * Inventory module shell (redesign).
 *
 * Tabs: Overview | Items | Movements | Valuation | Setup.
 * Clicking an item opens its Profile in-section (breadcrumb + browser back),
 * mirroring contractor-page / employee-page navigation. The movement dialog is
 * owned here so both Movements and Item Profile can post from context.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Boxes,
  FolderTree,
  Package,
  Warehouse as WarehouseIcon,
  Plus,
  Search,
  Pencil,
  ChevronRight,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useDebounce } from '@/hooks/use-debounce';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from 'sonner';
import { usePermissions } from '@/hooks/use-permissions';
import { emitRefresh } from '@/lib/live-refresh';
import {
  inventoryItemsApi,
  inventoryCategoriesApi,
  warehousesApi,
  unitsApi,
  type InventoryItem,
  type InventoryCategory,
  type Warehouse,
  type UnitOfMeasure,
  type StockMovementKind,
} from '@/services/inventory-api';
import { StockTab } from './stock-tab';
import { ValuationTab } from './valuation-tab';
import { OverviewTab } from './overview-tab';
import { ItemProfile } from './item-profile';
import {
  MovementFormDialog,
  type SupplyContractorOption,
  type SupplyMachineryOption,
} from './movement-form-dialog';
import { MachinerySuppliesTab } from '@/components/machinery/machinery-supplies-tab';
import { machineryApi, contractorsApi } from '@/services/contractor-api';
import {
  INVENTORY_NATURES,
  INVENTORY_NATURE_LABELS,
  INVENTORY_USE_AREAS,
  USE_AREA_LABELS,
  ACCOUNTING_TREATMENT_LABELS,
  WAREHOUSE_TYPE_LABELS,
  type InventoryNature,
  type InventoryUseArea,
  type WarehouseTypeValue,
} from '@/lib/inventory-constants';
import { ItemFormDialog } from './item-form-dialog';
import { CategoryFormDialog } from './category-form-dialog';
import { WarehouseFormDialog } from './warehouse-form-dialog';
import { OpeningStockDialog } from './opening-stock-dialog';
import { UnitFormDialog } from './unit-form-dialog';
import { NaturePill, UseAreaPill, SectionEmpty, formatQty } from './inventory-ui';

const ALL = '__all__';

type MainTab = 'overview' | 'items' | 'movements' | 'supplies' | 'valuation' | 'setup';

export function InventoryPage() {
  const { canView, canCreate, canEdit, hasPermission, hasCompanyWideProjectScope } = usePermissions();
  const [activeTab, setActiveTab] = useState<MainTab>('overview');
  const [profileItemId, setProfileItemId] = useState<string | null>(null);
  // Where to return when the profile closes (also used by browser Back).
  const returnTab = useRef<MainTab>('items');

  // Page-owned movement dialog (shared by Movements tab and Item Profile).
  const [movementOpen, setMovementOpen] = useState(false);
  const [openingStockOpen, setOpeningStockOpen] = useState(false);
  const [movementKind, setMovementKind] = useState<StockMovementKind>('RECEIPT');
  const [movementItemId, setMovementItemId] = useState<string | null>(null);
  const [dialogItems, setDialogItems] = useState<InventoryItem[]>([]);
  const [dialogWarehouses, setDialogWarehouses] = useState<Warehouse[]>([]);
  // Recipient pickers for the issue-to-contractor/machinery path.
  const [supplyMachinery, setSupplyMachinery] = useState<SupplyMachineryOption[]>([]);
  const [supplyContractors, setSupplyContractors] = useState<SupplyContractorOption[]>([]);

  const canSupplies = hasPermission('machinerySupplies:view');
  const canIssueSupply = hasPermission('machinerySupplies:create');
  const canPost =
    hasPermission('inventory:receive') ||
    hasPermission('inventory:issue') ||
    hasPermission('inventory:transfer');
  const canAdjust = hasPermission('inventory:adjust');
  const canApprove = hasPermission('inventory:approve');
  const canReverseStock = hasPermission('accounting:reverse') && hasCompanyWideProjectScope;

  const openMovement = useCallback((kind: StockMovementKind, itemId?: string | null) => {
    setMovementKind(kind);
    setMovementItemId(itemId ?? null);
    setMovementOpen(true);
  }, []);

  // Load picker data lazily when the shared dialog opens.
  useEffect(() => {
    if (!movementOpen) return;
    (async () => {
      try {
        const [itemsRes, whRes] = await Promise.all([
          inventoryItemsApi.getAll({ pageSize: 100 }),
          warehousesApi.getAll(),
        ]);
        setDialogItems(itemsRes.data?.data ?? []);
        setDialogWarehouses(whRes.data ?? []);
      } catch {
        toast.error('Failed to load items or warehouses');
      }
    })();
  }, [movementOpen]);

  // Recipient pickers are only needed (and only permitted) for supply issues.
  useEffect(() => {
    if (!movementOpen || !canIssueSupply) return;
    (async () => {
      try {
        const [machineryRes, contractorRes] = await Promise.all([
          machineryApi.getAll({ pageSize: 500 }),
          contractorsApi.getList('ACTIVE'),
        ]);
        setSupplyMachinery(
          (machineryRes.data?.data ?? []).map((m) => ({
            id: m.id,
            machineryName: m.machineryName,
            ownershipType: m.ownershipType,
            assignedContractorId: m.assignedContractorId,
            status: m.status,
          }))
        );
        setSupplyContractors(
          (contractorRes.data ?? []).map((c) => ({ id: c.id, contractorName: c.contractorName }))
        );
      } catch {
        toast.error('Failed to load machinery or contractors');
      }
    })();
  }, [movementOpen, canIssueSupply]);

  const openProfile = useCallback((itemId: string) => {
    returnTab.current = activeTab === 'overview' ? 'overview' : 'items';
    setProfileItemId(itemId);
  }, [activeTab]);

  const closeProfile = useCallback(() => {
    setProfileItemId(null);
    setActiveTab(returnTab.current);
  }, []);

  // Browser back closes the profile instead of leaving the module.
  useEffect(() => {
    if (!profileItemId) return;
    const onPop = () => closeProfile();
    window.history.pushState({ inventoryProfile: true }, '');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [profileItemId, closeProfile]);

  // Alt+N — new item (house convention across expense/machinery/contractor).
  useEffect(() => {
    if (!canCreate('inventory')) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.key.toLowerCase() !== 'n') return;
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
      e.preventDefault();
      document.getElementById('inventory-new-item')?.click();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canCreate]);

  // Permission gate stays after every hook so the hook order never changes.
  if (!canView('inventory')) return null;

  const changeTab = (tab: MainTab) => {
    setProfileItemId(null);
    setActiveTab(tab);
  };

  if (profileItemId) {
    return (
      <div className="space-y-4">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-sm">
          <button
            type="button"
            onClick={closeProfile}
            className="flex items-center gap-1.5 rounded-md px-1.5 py-1 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Boxes className="h-3.5 w-3.5" />
            Inventory
          </button>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/50" />
          <span className="truncate font-medium text-foreground">Item profile</span>
        </nav>
        <ItemProfile
          itemId={profileItemId}
          canPost={canPost}
          canAdjust={canAdjust}
          onBack={closeProfile}
          onPost={(kind) => openMovement(kind, profileItemId)}
          onRequestAdjustment={() => changeTab('movements')}
        />
        <MovementFormDialog
          open={movementOpen}
          onClose={() => setMovementOpen(false)}
          items={dialogItems}
          warehouses={dialogWarehouses}
          defaultKind={movementKind}
          defaultItemId={movementItemId}
          onPosted={() => emitRefresh()}
          canIssueSupply={canIssueSupply}
          machineryOptions={supplyMachinery}
          contractorOptions={supplyContractors}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Boxes className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
            Inventory
          </h1>
          <p className="text-muted-foreground mt-1">
            Stock control — balances, movements, valuation, and master data
          </p>
        </div>
        {canAdjust && hasCompanyWideProjectScope && (
          <Button variant="outline" onClick={() => setOpeningStockOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> Opening balance
          </Button>
        )}
      </div>

      <Tabs value={activeTab} onValueChange={(v) => changeTab(v as MainTab)}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="items">Items</TabsTrigger>
          <TabsTrigger value="movements">Movements</TabsTrigger>
          {canSupplies && <TabsTrigger value="supplies">Supplies</TabsTrigger>}
          <TabsTrigger value="valuation">Valuation</TabsTrigger>
          <TabsTrigger value="setup">Setup</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-6">
          <OverviewTab canApprove={canApprove} onNavigate={(t) => changeTab(t as MainTab)} onOpenItem={openProfile} />
        </TabsContent>

        <TabsContent value="items" className="mt-6">
          <ItemsPanel
            canCreate={canCreate('inventory')}
            canEdit={canEdit('inventory')}
            onOpenItem={openProfile}
          />
        </TabsContent>

        <TabsContent value="movements" className="mt-6">
          <StockTab
            canPost={canPost}
            canAdjust={canAdjust}
            canApprove={canApprove}
            canReverseStock={canReverseStock}
            canViewCanonical={hasCompanyWideProjectScope}
            externalMovement
            onRequestMovement={openMovement}
            onOpenItem={openProfile}
          />
        </TabsContent>

        {canSupplies && (
          <TabsContent value="supplies" className="mt-6">
            <div className="space-y-4">
              <div>
                <h2 className="text-lg font-semibold flex items-center gap-2">
                  <Package className="h-5 w-5" /> Supply issues &amp; contractor charges
                </h2>
                <p className="text-sm text-muted-foreground">
                  Stock issued to machinery or sold directly to contractors. Billable items create a
                  pending deduction that can be applied to a draft claim.
                </p>
              </div>
              <MachinerySuppliesTab />
            </div>
          </TabsContent>
        )}

        <TabsContent value="valuation" className="mt-6">
          <ValuationTab />
        </TabsContent>

        <TabsContent value="setup" className="mt-6">
          <SetupTab canCreate={canCreate('inventory')} canEdit={canEdit('inventory')} />
        </TabsContent>
      </Tabs>

      <OpeningStockDialog
        open={openingStockOpen}
        onClose={() => setOpeningStockOpen(false)}
        onCreated={() => emitRefresh()}
      />

      {/* Shared movement dialog for the Movements tab (profile renders its own). */}
      {!profileItemId && (
        <MovementFormDialog
          open={movementOpen}
          onClose={() => setMovementOpen(false)}
          items={dialogItems}
          warehouses={dialogWarehouses}
          defaultKind={movementKind}
          defaultItemId={movementItemId}
          onPosted={() => emitRefresh()}
          canIssueSupply={canIssueSupply}
          machineryOptions={supplyMachinery}
          contractorOptions={supplyContractors}
        />
      )}
    </div>
  );
}

// ── Setup (categories · warehouses · units) ──────────────────────────────────

function SetupTab({ canCreate, canEdit }: { canCreate: boolean; canEdit: boolean }) {
  return (
    <Tabs defaultValue="categories">
      <TabsList>
        <TabsTrigger value="categories">Categories</TabsTrigger>
        <TabsTrigger value="warehouses">Warehouses</TabsTrigger>
        <TabsTrigger value="units">Units of measure</TabsTrigger>
      </TabsList>
      <TabsContent value="categories" className="mt-4">
        <CategoriesPanel canCreate={canCreate} canEdit={canEdit} />
      </TabsContent>
      <TabsContent value="warehouses" className="mt-4">
        <WarehousesPanel canCreate={canCreate} canEdit={canEdit} />
      </TabsContent>
      <TabsContent value="units" className="mt-4">
        <UnitsPanel canCreate={canCreate} canEdit={canEdit} />
      </TabsContent>
    </Tabs>
  );
}

// ── Items ────────────────────────────────────────────────────────────────────

function ItemsPanel({
  canCreate,
  canEdit,
  onOpenItem,
}: {
  canCreate: boolean;
  canEdit: boolean;
  onOpenItem: (id: string) => void;
}) {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [searchRaw, setSearchRaw] = useState('');
  const search = useDebounce(searchRaw, 200);
  const [categoryFilter, setCategoryFilter] = useState('');
  const [natureFilter, setNatureFilter] = useState<string>('');
  const [useAreaFilter, setUseAreaFilter] = useState<string>('');
  const [isLoading, setIsLoading] = useState(true);
  const [categories, setCategories] = useState<InventoryCategory[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<InventoryItem | null>(null);
  const pageSize = 20;

  const fetchItems = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await inventoryItemsApi.getAll({
        search: search || undefined,
        categoryId: categoryFilter || undefined,
        nature: (natureFilter || undefined) as InventoryNature | undefined,
        useArea: (useAreaFilter || undefined) as InventoryUseArea | undefined,
        page,
        pageSize,
      });
      const data = res.data;
      setItems(data?.data ?? []);
      setTotal(data?.total ?? 0);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load items');
    } finally {
      setIsLoading(false);
    }
  }, [search, categoryFilter, natureFilter, useAreaFilter, page]);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  useEffect(() => {
    inventoryCategoriesApi.getAll()
      .then((res) => setCategories(res.data ?? []))
      .catch(() => undefined);
  }, [dialogOpen]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const hasFilters = !!(search || categoryFilter || natureFilter || useAreaFilter);

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search by name, code, part number, brand…"
            className="pl-8"
            value={searchRaw}
            onChange={(e) => { setSearchRaw(e.target.value); setPage(1); }}
            aria-label="Search items"
          />
        </div>
        <Select value={categoryFilter || ALL} onValueChange={(v) => { setCategoryFilter(v === ALL ? '' : v); setPage(1); }}>
          <SelectTrigger className="w-[180px]" aria-label="Filter by category"><SelectValue placeholder="Category" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All categories</SelectItem>
            {categories.map((c) => (
              <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={natureFilter || ALL} onValueChange={(v) => { setNatureFilter(v === ALL ? '' : v); setPage(1); }}>
          <SelectTrigger className="w-[160px]" aria-label="Filter by nature"><SelectValue placeholder="Nature" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All natures</SelectItem>
            {INVENTORY_NATURES.map((n) => (
              <SelectItem key={n} value={n}>{INVENTORY_NATURE_LABELS[n]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={useAreaFilter || ALL} onValueChange={(v) => { setUseAreaFilter(v === ALL ? '' : v); setPage(1); }}>
          <SelectTrigger className="w-[170px]" aria-label="Filter by use area"><SelectValue placeholder="Use area" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All areas</SelectItem>
            {INVENTORY_USE_AREAS.map((a) => (
              <SelectItem key={a} value={a}>{USE_AREA_LABELS[a]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {canCreate && (
          <Button
            id="inventory-new-item"
            onClick={() => { setEditing(null); setDialogOpen(true); }}
            className="flex items-center gap-2"
            title="New item (Alt+N)"
          >
            <Plus className="h-4 w-4" /> New Item
          </Button>
        )}
      </div>

      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Nature</TableHead>
                  <TableHead>Accounting</TableHead>
                  <TableHead>Unit</TableHead>
                  <TableHead>Area</TableHead>
                  <TableHead className="w-10"><span className="sr-only">Actions</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  Array.from({ length: 6 }).map((_, i) => (
                    <TableRow key={i} aria-hidden>
                      <TableCell colSpan={8}>
                        <Skeleton className="h-6 w-full" />
                      </TableCell>
                    </TableRow>
                  ))
                ) : items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="py-8">
                      {hasFilters ? (
                        <SectionEmpty
                          icon={Search}
                          title="No results for these filters"
                          description="Try a different search term or clear the filters."
                          action={
                            <Button variant="outline" size="sm" onClick={() => { setSearchRaw(''); setCategoryFilter(''); setNatureFilter(''); setUseAreaFilter(''); setPage(1); }}>
                              Clear filters
                            </Button>
                          }
                        />
                      ) : (
                        <SectionEmpty
                          icon={Boxes}
                          title="No items yet"
                          description="Create your first item to start tracking stock."
                          action={canCreate ? <Button size="sm" onClick={() => { setEditing(null); setDialogOpen(true); }}>New Item</Button> : undefined}
                        />
                      )}
                    </TableCell>
                  </TableRow>
                ) : (
                  items.map((item) => (
                    <TableRow
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => onOpenItem(item.id)}
                      onKeyDown={(e) => { if (e.key === 'Enter') onOpenItem(item.id); }}
                      className={`cursor-pointer ${item.isActive ? '' : 'opacity-60'}`}
                    >
                      <TableCell className="font-mono text-xs">{item.itemCode}</TableCell>
                      <TableCell className="max-w-[280px] truncate font-medium">
                        {item.name}
                        {!item.isActive && (
                          <Badge variant="outline" className="ml-2 text-muted-foreground">Inactive</Badge>
                        )}
                      </TableCell>
                      <TableCell>{item.category?.name ?? '—'}</TableCell>
                      <TableCell><NaturePill nature={item.nature} size="sm" /></TableCell>
                      <TableCell className="text-xs">{ACCOUNTING_TREATMENT_LABELS[item.accountingTreatment]}</TableCell>
                      <TableCell className="tabular-nums">{item.baseUom?.code ?? '—'}</TableCell>
                      <TableCell><UseAreaPill area={item.useArea} size="sm" /></TableCell>
                      <TableCell>
                        {canEdit && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            title="Edit item"
                            aria-label={`Edit ${item.name}`}
                            onClick={(e) => { e.stopPropagation(); setEditing(item); setDialogOpen(true); }}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span className="tabular-nums">
          {total === 0 ? '0 items' : `${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total}`}
        </span>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Previous
          </Button>
          <span className="tabular-nums">Page {page} / {totalPages}</span>
          <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
            Next
          </Button>
        </div>
      </div>

      <ItemFormDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        editing={editing}
        categories={categories}
        onSaved={() => { setDialogOpen(false); fetchItems(); }}
      />
    </div>
  );
}

// ── Categories ───────────────────────────────────────────────────────────────

function CategoriesPanel({ canCreate, canEdit }: { canCreate: boolean; canEdit: boolean }) {
  const [categories, setCategories] = useState<InventoryCategory[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<InventoryCategory | null>(null);

  const fetchCategories = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await inventoryCategoriesApi.getAll({ includeInactive: true });
      setCategories(res.data ?? []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load categories');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCategories();
  }, [fetchCategories]);

  // Tree order: parents first, children nested right beneath them.
  const ordered = (() => {
    const byId = new Map(categories.map((c) => [c.id, c]));
    const roots = categories.filter((c) => !c.parentId || !byId.has(c.parentId));
    const out: (InventoryCategory & { depth: number })[] = [];
    const visit = (node: InventoryCategory, depth: number) => {
      out.push({ ...node, depth });
      categories
        .filter((c) => c.parentId === node.id)
        .sort((a, b) => a.code.localeCompare(b.code))
        .forEach((child) => visit(child, depth + 1));
    };
    roots.sort((a, b) => a.code.localeCompare(b.code)).forEach((r) => visit(r, 0));
    return out;
  })();

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        {canCreate && (
          <Button onClick={() => { setEditing(null); setDialogOpen(true); }} className="flex items-center gap-2">
            <Plus className="h-4 w-4" /> New Category
          </Button>
        )}
      </div>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <FolderTree className="h-4 w-4" /> Category tree
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Inherited defaults</TableHead>
                  <TableHead className="text-right">Direct items</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-10"><span className="sr-only">Actions</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <TableRow key={i} aria-hidden>
                      <TableCell colSpan={6}><Skeleton className="h-6 w-full" /></TableCell>
                    </TableRow>
                  ))
                ) : categories.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="py-8">
                      <SectionEmpty
                        icon={FolderTree}
                        title="No categories yet"
                        description="Categories group items and carry default classification values."
                        action={canCreate ? <Button size="sm" onClick={() => { setEditing(null); setDialogOpen(true); }}>New Category</Button> : undefined}
                      />
                    </TableCell>
                  </TableRow>
                ) : (
                  ordered.map((c) => (
                    <TableRow key={c.id} className={c.isActive ? undefined : 'opacity-60'}>
                      <TableCell className="font-mono text-xs">{c.code}</TableCell>
                      <TableCell className="font-medium">
                        <span style={{ paddingLeft: c.depth * 20 }} className="inline-flex items-center gap-1.5">
                          {c.depth > 0 && <span className="text-muted-foreground/50" aria-hidden>└</span>}
                          {c.name}
                        </span>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {[
                          c.defaultNature ? INVENTORY_NATURE_LABELS[c.defaultNature as InventoryNature] : null,
                          c.defaultAccountingTreatment
                            ? ACCOUNTING_TREATMENT_LABELS[c.defaultAccountingTreatment as keyof typeof ACCOUNTING_TREATMENT_LABELS]
                            : null,
                        ].filter(Boolean).join(' · ') || '—'}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{c._count?.items ?? 0}</TableCell>
                      <TableCell>
                        <Badge variant={c.isActive ? 'secondary' : 'outline'}>
                          {c.isActive ? 'Active' : 'Inactive'}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {canEdit && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            title="Edit category"
                            aria-label={`Edit ${c.name}`}
                            onClick={() => { setEditing(c); setDialogOpen(true); }}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <CategoryFormDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        editing={editing}
        categories={categories}
        onSaved={() => { setDialogOpen(false); fetchCategories(); }}
      />
    </div>
  );
}

// ── Warehouses + Units ───────────────────────────────────────────────────────

function WarehousesPanel({ canCreate, canEdit }: { canCreate: boolean; canEdit: boolean }) {
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Warehouse | null>(null);

  const fetchWarehouses = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await warehousesApi.getAll({ includeInactive: true });
      setWarehouses(res.data ?? []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load warehouses');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchWarehouses();
  }, [fetchWarehouses]);

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        {canCreate && (
          <Button onClick={() => { setEditing(null); setDialogOpen(true); }} className="flex items-center gap-2">
            <Plus className="h-4 w-4" /> New Warehouse
          </Button>
        )}
      </div>
      {isLoading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-32 rounded-xl" />)}
        </div>
      ) : warehouses.length === 0 ? (
        <SectionEmpty
          icon={WarehouseIcon}
          title="No warehouses yet"
          description="Warehouses are where stock physically lives — main store, site stores, kitchens."
          action={canCreate ? <Button size="sm" onClick={() => { setEditing(null); setDialogOpen(true); }}>New Warehouse</Button> : undefined}
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {warehouses.map((w) => (
            <div
              key={w.id}
              className={`rounded-xl border bg-card p-4 shadow-sm transition-shadow hover:shadow-md ${w.isActive ? '' : 'opacity-60'}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{w.name}</p>
                  <p className="font-mono text-xs text-muted-foreground">{w.code}</p>
                </div>
                {canEdit && (
                  <Button variant="ghost" size="icon" className="h-8 w-8" title="Edit warehouse" aria-label={`Edit ${w.name}`} onClick={() => { setEditing(w); setDialogOpen(true); }}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary" className="text-[11px]">{WAREHOUSE_TYPE_LABELS[w.warehouseType as WarehouseTypeValue]}</Badge>
                <Badge variant={w.isActive ? 'outline' : 'destructive'} className="text-[11px]">{w.isActive ? 'Active' : 'Inactive'}</Badge>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {w.location ?? 'No location'}{w.projectName ? ` · ${w.projectName}` : ''}
              </p>
            </div>
          ))}
        </div>
      )}

      <WarehouseFormDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        editing={editing}
        onSaved={() => { setDialogOpen(false); fetchWarehouses(); }}
      />
    </div>
  );
}

function UnitsPanel({ canCreate, canEdit }: { canCreate: boolean; canEdit: boolean }) {
  const [units, setUnits] = useState<UnitOfMeasure[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<UnitOfMeasure | null>(null);

  const fetchUnits = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await unitsApi.getAll({ includeInactive: true });
      setUnits(res.data ?? []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load units');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchUnits();
  }, [fetchUnits]);

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        {canCreate && (
          <Button onClick={() => { setEditing(null); setDialogOpen(true); }} className="flex items-center gap-2">
            <Plus className="h-4 w-4" /> New Unit
          </Button>
        )}
      </div>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <Package className="h-4 w-4" /> Units of Measure
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead className="text-right">Decimal precision</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-10"><span className="sr-only">Actions</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  Array.from({ length: 4 }).map((_, i) => (
                    <TableRow key={i} aria-hidden>
                      <TableCell colSpan={5}><Skeleton className="h-6 w-full" /></TableCell>
                    </TableRow>
                  ))
                ) : units.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="py-8">
                      <SectionEmpty icon={Package} title="No units yet" description="Define EA, KG, LTR… before creating items." />
                    </TableCell>
                  </TableRow>
                ) : (
                  units.map((u) => (
                    <TableRow key={u.id} className={u.isActive ? undefined : 'opacity-60'}>
                      <TableCell className="font-mono text-xs">{u.code}</TableCell>
                      <TableCell className="font-medium">{u.name}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatQty(u.precision)}</TableCell>
                      <TableCell>
                        <Badge variant={u.isActive ? 'secondary' : 'outline'}>
                          {u.isActive ? 'Active' : 'Inactive'}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {canEdit && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            title="Edit unit"
                            aria-label={`Edit ${u.name}`}
                            onClick={() => { setEditing(u); setDialogOpen(true); }}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <UnitFormDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        editing={editing}
        onSaved={() => { setDialogOpen(false); fetchUnits(); }}
      />
    </div>
  );
}
