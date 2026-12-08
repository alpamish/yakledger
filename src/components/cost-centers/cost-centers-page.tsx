"use client";

import * as React from "react";
import { toast } from "sonner";
import { Archive, FolderTree, Pencil, Plus, RefreshCw, Save, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePermissions } from "@/hooks/use-permissions";
import { costCentersApi, type RustManagedCostCenter } from "@/services/api";

interface CostCenterFormState {
  code: string;
  name: string;
  parent_id: string;
  is_group: boolean;
  status: "ACTIVE" | "INACTIVE";
}

const emptyForm: CostCenterFormState = {
  code: "",
  name: "",
  parent_id: "",
  is_group: false,
  status: "ACTIVE",
};

function depthOf(row: RustManagedCostCenter, rows: RustManagedCostCenter[]): number {
  const byId = new Map(rows.map((item) => [item.id, item]));
  const visited = new Set<string>([row.id]);
  let depth = 0;
  let parentId = row.parent_id;
  while (parentId && depth < 20) {
    if (visited.has(parentId)) break;
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    depth += 1;
    parentId = parent.parent_id;
  }
  return depth;
}

function hierarchyOrder(rows: RustManagedCostCenter[]): RustManagedCostCenter[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const children = new Map<string | null, RustManagedCostCenter[]>();
  for (const row of rows) {
    const parent = row.parent_id && byId.has(row.parent_id) ? row.parent_id : null;
    const siblings = children.get(parent) ?? [];
    siblings.push(row);
    children.set(parent, siblings);
  }
  for (const siblings of children.values()) {
    siblings.sort((a, b) => a.code.localeCompare(b.code));
  }
  const ordered: RustManagedCostCenter[] = [];
  const visited = new Set<string>();
  const visit = (row: RustManagedCostCenter) => {
    if (visited.has(row.id)) return;
    visited.add(row.id);
    ordered.push(row);
    for (const child of children.get(row.id) ?? []) visit(child);
  };
  for (const root of children.get(null) ?? []) visit(root);
  // Keep malformed legacy/cyclic rows visible rather than silently dropping them.
  for (const row of [...rows].sort((a, b) => a.code.localeCompare(b.code))) visit(row);
  return ordered;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The cost-center request failed.";
}

export function CostCentersPage() {
  const { hasPermission } = usePermissions();
  const canView = hasPermission("projects:view");
  const canCreate = hasPermission("projects:costCenters:create");
  const canEdit = hasPermission("projects:costCenters:edit");
  const canArchive = hasPermission("projects:costCenters:archive");

  const [rows, setRows] = React.useState<RustManagedCostCenter[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [form, setForm] = React.useState<CostCenterFormState>(emptyForm);
  const [editing, setEditing] = React.useState<RustManagedCostCenter | null>(null);
  const [showCreate, setShowCreate] = React.useState(false);

  const load = React.useCallback(async () => {
    if (!canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await costCentersApi.list();
      setRows(result);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [canView]);

  React.useEffect(() => { void load(); }, [load]);

  const orderedRows = React.useMemo(() => hierarchyOrder(rows), [rows]);

  const activeGroups = React.useMemo(
    () => rows.filter((row) => row.is_group && row.status === "ACTIVE"),
    [rows],
  );

  function startCreate() {
    setEditing(null);
    setForm(emptyForm);
    setShowCreate(true);
  }

  function startEdit(row: RustManagedCostCenter) {
    setShowCreate(false);
    setEditing(row);
    setForm({
      code: row.code,
      name: row.name,
      parent_id: row.parent_id ?? "",
      is_group: row.is_group,
      status: row.status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
    });
  }

  function cancelForm() {
    setEditing(null);
    setShowCreate(false);
    setForm(emptyForm);
  }

  async function submitForm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.name.trim()) {
      toast.error("Enter a cost-center name.");
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        await costCentersApi.update(editing.id, {
          expected_version: editing.version,
          name: form.name.trim(),
          parent_id: form.parent_id || null,
          is_group: form.is_group,
          status: form.status,
        });
        toast.success("Cost center updated.");
      } else {
        await costCentersApi.create({
          ...(form.code.trim() ? { code: form.code.trim() } : {}),
          name: form.name.trim(),
          parent_id: form.parent_id || null,
          is_group: form.is_group,
        });
        toast.success("Cost center created.");
      }
      cancelForm();
      await load();
    } catch (cause) {
      toast.error(errorMessage(cause));
      if (errorMessage(cause).toLowerCase().includes("stale cost center version")) {
        await load();
      }
    } finally {
      setSaving(false);
    }
  }

  async function archive(row: RustManagedCostCenter) {
    const accepted = window.confirm(
      `Archive ${row.code} — ${row.name}? This is allowed only when it has no non-archived children and is not referenced by project defaults or budget lines.`,
    );
    if (!accepted) return;
    setSaving(true);
    try {
      await costCentersApi.archive(row.id, row.version);
      toast.success("Cost center archived.");
      if (editing?.id === row.id) cancelForm();
      await load();
    } catch (cause) {
      toast.error(errorMessage(cause));
      if (errorMessage(cause).toLowerCase().includes("stale cost center version")) {
        await load();
      }
    } finally {
      setSaving(false);
    }
  }

  if (!canView) {
    return <Card><CardContent className="p-6 text-sm text-muted-foreground">You do not have permission to view cost centers.</CardContent></Card>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Cost centers</h1>
          <p className="mt-1 text-sm text-muted-foreground">Manage the company-wide cost-center hierarchy used by projects, expenses, and budgets.</p>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={() => void load()} disabled={loading || saving}>
            <RefreshCw className={`mr-2 size-4 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
          {canCreate && <Button type="button" onClick={startCreate} disabled={saving}><Plus className="mr-2 size-4" /> New cost center</Button>}
        </div>
      </div>

      {error && (
        <Card><CardContent className="p-4">
          <p className="font-medium text-destructive">Could not load cost centers</p>
          <p className="mt-1 text-sm text-muted-foreground">{error}</p>
          <p className="mt-2 text-xs text-muted-foreground">The Rust endpoint requires company-wide project scope. Project-scoped users cannot browse the full company dimension catalogue.</p>
          <Button className="mt-3" size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </CardContent></Card>
      )}

      {(showCreate || editing) && (
        <Card>
          <CardHeader>
            <CardTitle>{editing ? `Edit ${editing.code}` : "Create cost center"}</CardTitle>
            <CardDescription>{editing ? `Update this record using version ${editing.version}. The code is immutable after creation.` : "Codes are generated automatically when left blank. Choose whether this node is a group or a posting leaf."}</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={submitForm} className="grid gap-4 md:grid-cols-2">
              {!editing && <div className="space-y-2">
                <Label htmlFor="cost-center-code">Code (optional)</Label>
                <Input id="cost-center-code" value={form.code} onChange={(e) => setForm((v) => ({ ...v, code: e.target.value }))} maxLength={64} placeholder="Auto-generated" />
              </div>}
              <div className="space-y-2">
                <Label htmlFor="cost-center-name">Name</Label>
                <Input id="cost-center-name" value={form.name} onChange={(e) => setForm((v) => ({ ...v, name: e.target.value }))} required maxLength={160} autoFocus />
              </div>
              <div className="space-y-2">
                <Label htmlFor="cost-center-parent">Parent group</Label>
                <select id="cost-center-parent" className="h-9 w-full rounded-md border bg-background px-3 text-sm" value={form.parent_id} onChange={(e) => setForm((v) => ({ ...v, parent_id: e.target.value }))}>
                  <option value="">Top level</option>
                  {editing?.parent_id && !activeGroups.some((row) => row.id === editing.parent_id) && (
                    <option value={editing.parent_id} disabled>
                      {rows.find((row) => row.id === editing.parent_id)?.code ?? "Unknown"} — current parent is not active
                    </option>
                  )}
                  {activeGroups.filter((row) => row.id !== editing?.id).map((row) => (
                    <option key={row.id} value={row.id}>{row.code} — {row.name}</option>
                  ))}
                </select>
              </div>
              <div className="flex flex-wrap items-end gap-5">
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.is_group} onChange={(e) => setForm((v) => ({ ...v, is_group: e.target.checked }))} /> Group node (not a posting leaf)</label>
                {editing && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.status === "ACTIVE"} onChange={(e) => setForm((v) => ({ ...v, status: e.target.checked ? "ACTIVE" : "INACTIVE" }))} /> Active</label>}
              </div>
              {editing && <p className="text-xs text-muted-foreground md:col-span-2">The API prevents hierarchy cycles, turning a group with children into a leaf, deactivating parents with active children, and deactivating a cost center used as an active project default.</p>}
              <div className="flex gap-2 md:col-span-2">
                <Button type="submit" disabled={saving}>{saving ? "Saving…" : <><Save className="mr-2 size-4" />{editing ? "Save changes" : "Create cost center"}</>}</Button>
                <Button type="button" variant="outline" onClick={cancelForm} disabled={saving}><X className="mr-2 size-4" /> Cancel</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><FolderTree className="size-5" /> Company hierarchy</CardTitle>
          <CardDescription>{rows.length} cost center{rows.length === 1 ? "" : "s"} · indentation reflects parent relationships · archived rows remain visible for historical reference.</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? <p className="py-8 text-center text-sm text-muted-foreground">Loading cost centers…</p> :
            rows.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No cost centers found. Create a top-level group to begin the hierarchy.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b text-left text-muted-foreground">
                    <th className="px-3 py-3 font-medium">Code / name</th><th className="px-3 py-3 font-medium">Type</th><th className="px-3 py-3 font-medium">Status</th><th className="px-3 py-3 font-medium">Version</th><th className="px-3 py-3 text-right font-medium">Actions</th>
                  </tr></thead>
                  <tbody>
                    {orderedRows.map((row) => (
                      <tr key={row.id} className="border-b last:border-0 hover:bg-muted/30">
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-2" style={{ paddingInlineStart: `${depthOf(row, rows) * 22}px` }}>
                            {row.is_group ? <FolderTree className="size-4 shrink-0 text-muted-foreground" /> : <span className="w-4" />}
                            <span><span className="font-medium">{row.code}</span><span className="ml-2 text-muted-foreground">{row.name}</span></span>
                          </div>
                        </td>
                        <td className="px-3 py-3">{row.is_group ? "Group" : "Posting leaf"}</td>
                        <td className="px-3 py-3"><Badge variant={row.status === "ACTIVE" ? "default" : "secondary"}>{row.status}</Badge></td>
                        <td className="px-3 py-3 tabular-nums">{row.version}</td>
                        <td className="px-3 py-3">
                          <div className="flex justify-end gap-1">
                            {canEdit && row.status !== "ARCHIVED" && <Button type="button" size="sm" variant="outline" onClick={() => startEdit(row)} disabled={saving}><Pencil className="mr-1 size-3.5" /> Edit</Button>}
                            {canArchive && row.status !== "ARCHIVED" && <Button type="button" size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => void archive(row)} disabled={saving}><Archive className="mr-1 size-3.5" /> Archive</Button>}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </CardContent>
      </Card>
    </div>
  );
}
