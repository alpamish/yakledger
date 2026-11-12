'use client';

/**
 * Inventory master-data page (Assets & Resource Management, Phase 1).
 * Tabs: overview | items | categories | warehouses (warehouses + units).
 * Item nature / tracking method / accounting treatment follow the constants
 * in src/lib/inventory-constants.ts.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Boxes,
  FolderTree,
  Package,
  Warehouse as WarehouseIcon,
  Plus,
  Search,
  Pencil,
  Loader2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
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
import {
  inventoryItemsApi,
  inventoryCategoriesApi,
  warehousesApi,
  unitsApi,
  type InventoryItem,
  type InventoryCategory,
  type Warehouse,
  type UnitOfMeasure,
} from '@/services/inventory-api';
import { StockTab } from './stock-tab';
import { ValuationTab } from './valuation-tab';
import {
  INVENTORY_NATURES,
  INVENTORY_NATURE_LABELS,
  INVENTORY_USE_AREAS,
  USE_AREA_LABELS,
  ACCOUNTING_TREATMENT_LABELS,
  TRACKING_METHOD_LABELS,
  WAREHOUSE_TYPE_LABELS,
  type InventoryNature,
  type InventoryUseArea,
  type WarehouseTypeValue,
} from '@/lib/inventory-constants';
import { ItemFormDialog } from './item-form-dialog';
import { CategoryFormDialog } from './category-form-dialog';
import { WarehouseFormDialog } from './warehouse-form-dialog';
import { UnitFormDialog } from './unit-form-dialog';

export function InventoryPage() {
  const { canView, canCreate, canEdit, hasPermission } = usePermissions();
  const [activeTab, setActiveTab] = useState('items');

  if (!canView('inventory')) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Boxes className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
            Inventory
          </h1>
          <p className="text-muted-foreground mt-1">
            Items, categories, warehouses, and units of measure for stock control
          </p>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="items">All Items</TabsTrigger>
          <TabsTrigger value="stock">Stock</TabsTrigger>
          <TabsTrigger value="valuation">Valuation</TabsTrigger>
          <TabsTrigger value="categories">Categories</TabsTrigger>
          <TabsTrigger value="warehouses">Warehouses &amp; Units</TabsTrigger>
        </TabsList>

        <TabsContent value="items" className="mt-6">
          <ItemsPanel canCreate={canCreate('inventory')} canEdit={canEdit('inventory')} />
        </TabsContent>
        <TabsContent value="stock" className="mt-6">
          <StockTab
            canPost={
              hasPermission('inventory:receive') ||
              hasPermission('inventory:issue') ||
              hasPermission('inventory:transfer')
            }
            canAdjust={hasPermission('inventory:adjust')}
            canApprove={hasPermission('inventory:approve')}
          />
        </TabsContent>
        <TabsContent value="valuation" className="mt-6">
          <ValuationTab />
        </TabsContent>
        <TabsContent value="categories" className="mt-6">
          <CategoriesPanel canCreate={canCreate('inventory')} canEdit={canEdit('inventory')} />
        </TabsContent>
        <TabsContent value="warehouses" className="mt-6">
          <div className="space-y-6">
            <WarehousesPanel canCreate={canCreate('inventory')} canEdit={canEdit('inventory')} />
            <UnitsPanel canCreate={canCreate('inventory')} canEdit={canEdit('inventory')} />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ── Items ────────────────────────────────────────────────────────────────────

function ItemsPanel({ canCreate, canEdit }: { canCreate: boolean; canEdit: boolean }) {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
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
      setItems(data?.data?.map(normalizeItem) ?? []);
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

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search by name, code, part number, brand…"
            className="pl-8"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          />
        </div>
        <Select value={categoryFilter} onValueChange={(v) => { setCategoryFilter(v === ALL ? '' : v); setPage(1); }}>
          <SelectTrigger className="w-[180px]"><SelectValue placeholder="Category" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All categories</SelectItem>
            {categories.map((c) => (
              <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={natureFilter || ALL} onValueChange={(v) => { setNatureFilter(v === ALL ? '' : v); setPage(1); }}>
          <SelectTrigger className="w-[160px]"><SelectValue placeholder="Nature" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All natures</SelectItem>
            {INVENTORY_NATURES.map((n) => (
              <SelectItem key={n} value={n}>{INVENTORY_NATURE_LABELS[n]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={useAreaFilter || ALL} onValueChange={(v) => { setUseAreaFilter(v === ALL ? '' : v); setPage(1); }}>
          <SelectTrigger className="w-[170px]"><SelectValue placeholder="Use area" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All areas</SelectItem>
            {INVENTORY_USE_AREAS.map((a) => (
              <SelectItem key={a} value={a}>{USE_AREA_LABELS[a]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {canCreate && (
          <Button
            onClick={() => { setEditing(null); setDialogOpen(true); }}
            className="flex items-center gap-2"
          >
            <Plus className="h-4 w-4" /> New Item
          </Button>
        )}
      </div>

      <Card>
        <CardContent className="p-0">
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
                <TableHead className="w-10"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={8} className="h-24 text-center">
                    <Loader2 className="h-5 w-5 animate-spin mx-auto" />
                  </TableCell>
                </TableRow>
              ) : items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="h-24 text-center text-muted-foreground">
                    No items found
                  </TableCell>
                </TableRow>
              ) : (
                items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="font-mono text-xs">{item.itemCode}</TableCell>
                    <TableCell className="font-medium">
                      {item.name}
                      {!item.isActive && (
                        <Badge variant="outline" className="ml-2 text-muted-foreground">Inactive</Badge>
                      )}
                    </TableCell>
                    <TableCell>{item.category?.name ?? '—'}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{INVENTORY_NATURE_LABELS[item.nature]}</Badge>
                    </TableCell>
                    <TableCell className="text-xs">{ACCOUNTING_TREATMENT_LABELS[item.accountingTreatment]}</TableCell>
                    <TableCell>{item.baseUom?.code ?? '—'}</TableCell>
                    <TableCell className="text-xs">{item.useArea ? USE_AREA_LABELS[item.useArea] : '—'}</TableCell>
                    <TableCell>
                      {canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => { setEditing(item); setDialogOpen(true); }}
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
        </CardContent>
      </Card>

      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>{total} item{total === 1 ? '' : 's'}</span>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Previous
          </Button>
          <span>Page {page} / {totalPages}</span>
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

const ALL = '__all__';

/** Server may return dates as ISO strings; keep the shape consistent for the form. */
function normalizeItem(item: InventoryItem): InventoryItem {
  return item;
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
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Parent</TableHead>
                <TableHead>Default nature</TableHead>
                <TableHead>Items</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-10"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={7} className="h-24 text-center">
                    <Loader2 className="h-5 w-5 animate-spin mx-auto" />
                  </TableCell>
                </TableRow>
              ) : categories.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="h-24 text-center text-muted-foreground">
                    No categories yet
                  </TableCell>
                </TableRow>
              ) : (
                categories.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="font-mono text-xs">{c.code}</TableCell>
                    <TableCell className="font-medium">
                      <span style={{ paddingLeft: c.parentId ? 18 : 0 }}>
                        {c.name}
                      </span>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{c.parent?.name ?? '—'}</TableCell>
                    <TableCell className="text-xs">
                      {c.defaultNature ? INVENTORY_NATURE_LABELS[c.defaultNature] : '—'}
                    </TableCell>
                    <TableCell>{c._count?.items ?? 0}</TableCell>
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
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <WarehouseIcon className="h-4 w-4" /> Warehouses
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Location</TableHead>
                <TableHead>Project</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-10"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={7} className="h-24 text-center">
                    <Loader2 className="h-5 w-5 animate-spin mx-auto" />
                  </TableCell>
                </TableRow>
              ) : warehouses.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="h-24 text-center text-muted-foreground">
                    No warehouses yet
                  </TableCell>
                </TableRow>
              ) : (
                warehouses.map((w) => (
                  <TableRow key={w.id}>
                    <TableCell className="font-mono text-xs">{w.code}</TableCell>
                    <TableCell className="font-medium">{w.name}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{WAREHOUSE_TYPE_LABELS[w.warehouseType]}</Badge>
                    </TableCell>
                    <TableCell>{w.location ?? '—'}</TableCell>
                    <TableCell>{w.projectName ?? '—'}</TableCell>
                    <TableCell>
                      <Badge variant={w.isActive ? 'secondary' : 'outline'}>
                        {w.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => { setEditing(w); setDialogOpen(true); }}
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
        </CardContent>
      </Card>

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
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Decimal precision</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-10"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={5} className="h-24 text-center">
                    <Loader2 className="h-5 w-5 animate-spin mx-auto" />
                  </TableCell>
                </TableRow>
              ) : units.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="h-24 text-center text-muted-foreground">
                    No units yet
                  </TableCell>
                </TableRow>
              ) : (
                units.map((u) => (
                  <TableRow key={u.id}>
                    <TableCell className="font-mono text-xs">{u.code}</TableCell>
                    <TableCell className="font-medium">{u.name}</TableCell>
                    <TableCell>{u.precision}</TableCell>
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
