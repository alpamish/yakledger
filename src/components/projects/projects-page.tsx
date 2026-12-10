"use client";
import * as React from "react";
import { toast } from "sonner";
import { FolderKanban, Plus, RefreshCw, Save, Users, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { usePermissions } from "@/hooks/use-permissions";
import { costCentersApi, projectsApi, usersApi, type CompanyUserListItem, type RustManagedCostCenter, type RustProject, type RustProjectMember } from "@/services/api";

const STATUSES = ["PLANNED", "ACTIVE", "SUSPENDED", "COMPLETED", "CLOSED", "CANCELLED"] as const;
const ROLES = ["MANAGER", "ENGINEER", "FINANCE", "VIEWER"] as const;
type FormState = { code: string; name: string; status: typeof STATUSES[number]; start_date: string; end_date: string; manager_id: string; contract_value: string; currency: string; default_cost_center_id: string; description: string };
const EMPTY: FormState = { code: "", name: "", status: "PLANNED", start_date: "", end_date: "", manager_id: "", contract_value: "0", currency: "AFN", default_cost_center_id: "", description: "" };
const moneyMinor = (value: string): number | null => {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value.trim())) return null;
  const [whole, fraction = ""] = value.trim().split(".");
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(result) ? result : null;
};
const money = (minor: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 2 }).format(minor / 100);
const errorText = (error: unknown) => error instanceof Error ? error.message : "The project request failed.";
const asForm = (p: RustProject): FormState => ({ code: p.code, name: p.name, status: p.status as FormState["status"], start_date: p.start_date ?? "", end_date: p.end_date ?? "", manager_id: p.manager_id ?? "", contract_value: (p.contract_value_minor / 100).toFixed(2), currency: p.currency, default_cost_center_id: p.default_cost_center_id ?? "", description: p.description ?? "" });

export function ProjectsPage() {
  const { hasPermission } = usePermissions();
  const canView = hasPermission("projects:view"), canCreate = hasPermission("projects:create"), canEdit = hasPermission("projects:edit");
  const canManageMembers = hasPermission("projects:members:manage"), canViewUsers = hasPermission("users:view");
  const [projects, setProjects] = React.useState<RustProject[]>([]);
  const [centers, setCenters] = React.useState<RustManagedCostCenter[]>([]);
  const [users, setUsers] = React.useState<CompanyUserListItem[]>([]);
  const [members, setMembers] = React.useState<RustProjectMember[]>([]);
  const [selectedId, setSelectedId] = React.useState("");
  const [form, setForm] = React.useState<FormState>(EMPTY);
  const [editing, setEditing] = React.useState<RustProject | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [loading, setLoading] = React.useState(true), [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null), [dimensionError, setDimensionError] = React.useState<string | null>(null);
  const [memberUserId, setMemberUserId] = React.useState(""), [memberRole, setMemberRole] = React.useState<typeof ROLES[number]>("VIEWER");
  const selected = projects.find(p => p.id === selectedId) ?? null;
  const activeUsers = users.filter(u => u.status === "ACTIVE" && !u.is_super_admin);
  const activeLeaves = centers.filter(c => !c.is_group && c.status === "ACTIVE");

  const loadProjects = React.useCallback(async () => {
    if (!canView) { setLoading(false); return; }
    setLoading(true); setError(null);
    try {
      const rows = await projectsApi.list();
      setProjects(rows);
      setSelectedId(current => rows.some(p => p.id === current) ? current : rows[0]?.id ?? "");
    } catch (e) { setError(errorText(e)); } finally { setLoading(false); }
  }, [canView]);
  const loadMembers = React.useCallback(async (id: string) => {
    try { setMembers(await projectsApi.listMembers(id)); }
    catch (e) { setMembers([]); toast.error("Could not load project members: " + errorText(e)); }
  }, []);
  React.useEffect(() => { void loadProjects(); }, [loadProjects]);
  React.useEffect(() => {
    if (!canView) return;
    let cancelled = false;
    void (async () => {
      try {
        const rows = await costCentersApi.list();
        if (!cancelled) { setCenters(rows); setDimensionError(null); }
      } catch (e) {
        if (!cancelled) setDimensionError(errorText(e));
      }
    })();
    return () => { cancelled = true; };
  }, [canView]);
  React.useEffect(() => { if (canViewUsers) void usersApi.getAll().then(setUsers).catch(e => toast.error("Could not load company users: " + errorText(e))); }, [canViewUsers]);
  React.useEffect(() => { if (selectedId) void loadMembers(selectedId); else setMembers([]); }, [selectedId, loadMembers]);

  const closeForm = () => { setEditing(null); setCreating(false); setForm(EMPTY); };
  const startCreate = () => { setEditing(null); setForm(EMPTY); setCreating(true); };
  const startEdit = (p: RustProject) => { setCreating(false); setEditing(p); setForm(asForm(p)); };

  async function saveProject(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.name.trim()) return toast.error("Enter a project name.");
    const amount = moneyMinor(form.contract_value);
    if (amount === null) return toast.error("Contract value must be a non-negative amount with up to two decimals.");
    if (form.start_date && form.end_date && form.end_date < form.start_date) return toast.error("End date must be on or after start date.");
    if (!/^[A-Za-z]{3}$/.test(form.currency.trim())) return toast.error("Currency must be a three-letter ISO code.");
    if (form.status === "ACTIVE" && (!form.manager_id || !form.default_cost_center_id)) return toast.error("An active project requires a manager and an active default cost-center leaf.");
    setSaving(true);
    try {
      if (editing) {
        const updated = await projectsApi.update(editing.id, { name: form.name.trim(), status: form.status, start_date: form.start_date || null, end_date: form.end_date || null, manager_id: form.manager_id || null, contract_value_minor: amount, default_cost_center_id: form.default_cost_center_id || null, description: form.description.trim() || null });
        setProjects(rows => rows.map(p => p.id === updated.id ? updated : p)); toast.success("Project updated.");
      } else {
        const created = await projectsApi.create({ ...(form.code.trim() ? { code: form.code.trim() } : {}), name: form.name.trim(), status: form.status, start_date: form.start_date || null, end_date: form.end_date || null, manager_id: form.manager_id || null, contract_value_minor: amount, currency: form.currency.trim().toUpperCase(), default_cost_center_id: form.default_cost_center_id || null, description: form.description.trim() || null });
        setProjects(rows => [...rows, created].sort((a,b) => a.code.localeCompare(b.code))); setSelectedId(created.id); toast.success("Project created.");
      }
      closeForm();
    } catch (e) { toast.error(errorText(e)); await loadProjects(); } finally { setSaving(false); }
  }
  async function saveMember(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !memberUserId) return toast.error("Select a company user.");
    setSaving(true);
    try { await projectsApi.upsertMember(selected.id, { user_id: memberUserId, role: memberRole }); toast.success("Project membership saved."); setMemberUserId(""); await loadMembers(selected.id); }
    catch (e) { toast.error(errorText(e)); } finally { setSaving(false); }
  }
  async function removeMember(member: RustProjectMember) {
    if (!selected || !window.confirm(`Remove ${member.full_name} from ${selected.name}?`)) return;
    setSaving(true);
    try { await projectsApi.removeMember(selected.id, member.user_id); toast.success("Project member removed."); await loadMembers(selected.id); }
    catch (e) { toast.error(errorText(e)); } finally { setSaving(false); }
  }

  if (!canView) return <Card><CardContent className="p-6 text-sm text-muted-foreground">You do not have permission to view projects.</CardContent></Card>;
  return <div className="space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-semibold tracking-tight">Projects</h1><p className="mt-1 text-sm text-muted-foreground">Manage project records, default cost centers, and project membership.</p></div><div className="flex gap-2"><Button type="button" variant="outline" onClick={() => { void loadProjects(); }} disabled={loading || saving}><RefreshCw className={`mr-2 size-4 ${loading ? "animate-spin" : ""}`} />Refresh</Button>{canCreate && <Button type="button" onClick={startCreate} disabled={saving}><Plus className="mr-2 size-4"/>New project</Button>}</div></div>
    {error && <Card><CardContent className="p-4"><p className="font-medium text-destructive">Could not load projects</p><p className="mt-1 text-sm text-muted-foreground">{error}</p><Button className="mt-3" size="sm" variant="outline" onClick={() => void loadProjects()}>Retry</Button></CardContent></Card>}
    {(creating || editing) && <Card><CardHeader><CardTitle>{editing ? `Edit ${editing.code}` : "Create project"}</CardTitle><CardDescription>{editing ? "Project code and currency cannot be changed after creation." : "Leave code blank to generate the next PRJ sequence. New projects default to AFN."}</CardDescription></CardHeader><CardContent><form onSubmit={saveProject} className="grid gap-4 md:grid-cols-2">
      {!editing && <div className="space-y-2"><Label htmlFor="project-code">Code (optional)</Label><Input id="project-code" value={form.code} maxLength={64} placeholder="Auto-generated" onChange={e => setForm(v => ({...v,code:e.target.value}))}/></div>}
      <div className="space-y-2"><Label htmlFor="project-name">Project name</Label><Input id="project-name" required value={form.name} onChange={e => setForm(v => ({...v,name:e.target.value}))}/></div>
      <div className="space-y-2"><Label htmlFor="project-status">Status</Label><select id="project-status" className="h-9 w-full rounded-md border bg-background px-3 text-sm" value={form.status} onChange={e => setForm(v => ({...v,status:e.target.value as FormState["status"]}))}>{STATUSES.map(s => <option key={s}>{s}</option>)}</select></div>
      <div className="space-y-2"><Label htmlFor="project-start">Start date</Label><Input id="project-start" type="date" value={form.start_date} onChange={e => setForm(v => ({...v,start_date:e.target.value}))}/></div>
      <div className="space-y-2"><Label htmlFor="project-end">End date</Label><Input id="project-end" type="date" value={form.end_date} onChange={e => setForm(v => ({...v,end_date:e.target.value}))}/></div>
      <div className="space-y-2"><Label htmlFor="project-manager">Project manager</Label><select id="project-manager" className="h-9 w-full rounded-md border bg-background px-3 text-sm" value={form.manager_id} disabled={!canViewUsers} onChange={e => setForm(v => ({...v,manager_id:e.target.value}))}><option value="">No manager assigned</option>{activeUsers.map(u => <option key={u.id} value={u.id}>{u.full_name} · {u.email}</option>)}</select>{!canViewUsers && <p className="text-xs text-muted-foreground">users:view permission is required to choose a manager.</p>}</div>
      <div className="space-y-2"><Label htmlFor="project-cost-center">Default cost-center leaf</Label><select id="project-cost-center" className="h-9 w-full rounded-md border bg-background px-3 text-sm" value={form.default_cost_center_id} disabled={Boolean(dimensionError)} onChange={e => setForm(v => ({...v,default_cost_center_id:e.target.value}))}><option value="">No default cost center</option>{activeLeaves.map(c => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}</select>{dimensionError && <p className="text-xs text-destructive">Cost-center list unavailable: {dimensionError}</p>}</div>
      {!editing && <div className="space-y-2"><Label htmlFor="project-currency">Currency</Label><Input id="project-currency" maxLength={3} value={form.currency} onChange={e => setForm(v => ({...v,currency:e.target.value.toUpperCase()}))}/></div>}
      <div className="space-y-2"><Label htmlFor="project-contract">Contract value</Label><Input id="project-contract" inputMode="decimal" value={form.contract_value} onChange={e => setForm(v => ({...v,contract_value:e.target.value}))}/></div>
      <div className="space-y-2 md:col-span-2"><Label htmlFor="project-description">Description</Label><Textarea id="project-description" rows={3} value={form.description} onChange={e => setForm(v => ({...v,description:e.target.value}))}/></div>
      <p className="text-xs text-muted-foreground md:col-span-2">The backend validates status transitions, active same-company managers, active leaf cost centers, and requires both a manager and default cost center before a project can become ACTIVE.</p>
      <div className="flex gap-2 md:col-span-2"><Button type="submit" disabled={saving}>{saving ? "Saving…" : <><Save className="mr-2 size-4"/>{editing ? "Save changes" : "Create project"}</>}</Button><Button type="button" variant="outline" onClick={closeForm} disabled={saving}><X className="mr-2 size-4"/>Cancel</Button></div>
    </form></CardContent></Card>}
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.2fr)_minmax(360px,0.8fr)]">
      <Card><CardHeader><CardTitle className="flex items-center gap-2"><FolderKanban className="size-5"/>Project register</CardTitle><CardDescription>{projects.length} project(s) · select a project to view its members.</CardDescription></CardHeader><CardContent>{loading ? <p className="py-8 text-center text-sm text-muted-foreground">Loading projects…</p> : projects.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No projects found.</p> : <div className="space-y-2">{projects.map(p => <button key={p.id} type="button" onClick={() => {setSelectedId(p.id);closeForm();}} className={`w-full rounded-lg border p-3 text-left ${selectedId===p.id ? "border-primary bg-primary/5" : "hover:bg-muted/40"}`}><div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{p.code} — {p.name}</span><Badge variant={p.status==="ACTIVE" ? "default" : "secondary"}>{p.status}</Badge></div><div className="mt-1 flex flex-wrap gap-4 text-xs text-muted-foreground"><span>{p.currency}</span><span>Contract: {money(p.contract_value_minor,p.currency)}</span><span>Version {p.version}</span></div></button>)}</div>}</CardContent></Card>
      <div className="space-y-6">{selected ? <>
        <Card><CardHeader><CardTitle>{selected.code} · {selected.name}</CardTitle><CardDescription>Project details and fiscal dimension.</CardDescription></CardHeader><CardContent className="space-y-3 text-sm">
          <div className="flex justify-between gap-3"><span className="text-muted-foreground">Status</span><Badge>{selected.status}</Badge></div>
          <div className="flex justify-between gap-3"><span className="text-muted-foreground">Contract value</span><span>{money(selected.contract_value_minor,selected.currency)}</span></div>
          <div className="flex justify-between gap-3"><span className="text-muted-foreground">Manager</span><span>{users.find(u=>u.id===selected.manager_id)?.full_name ?? "Not assigned"}</span></div>
          <div className="flex justify-between gap-3"><span className="text-muted-foreground">Default cost center</span><span>{centers.find(c=>c.id===selected.default_cost_center_id)?.name ?? "Not assigned"}</span></div>
          <div className="flex justify-between gap-3"><span className="text-muted-foreground">Dates</span><span>{selected.start_date ?? "—"} to {selected.end_date ?? "—"}</span></div>
          {selected.description && <p className="border-t pt-3 text-muted-foreground">{selected.description}</p>}
          {canEdit && <Button className="w-full" variant="outline" onClick={()=>startEdit(selected)} disabled={saving}>Edit project</Button>}
        </CardContent></Card>
        <Card><CardHeader><CardTitle className="flex items-center gap-2"><Users className="size-5"/>Project members</CardTitle><CardDescription>Assign active company users and manage their project role.</CardDescription></CardHeader><CardContent className="space-y-4">
          {canManageMembers && canViewUsers ? <form onSubmit={saveMember} className="space-y-3"><div className="space-y-2"><Label htmlFor="member-user">Company user</Label><select id="member-user" className="h-9 w-full rounded-md border bg-background px-3 text-sm" value={memberUserId} onChange={e=>setMemberUserId(e.target.value)}><option value="">Select a user</option>{activeUsers.map(u=><option key={u.id} value={u.id}>{u.full_name} · {u.email}</option>)}</select></div><div className="space-y-2"><Label htmlFor="member-role">Project role</Label><select id="member-role" className="h-9 w-full rounded-md border bg-background px-3 text-sm" value={memberRole} onChange={e=>setMemberRole(e.target.value as typeof memberRole)}>{ROLES.map(r=><option key={r}>{r}</option>)}</select></div><Button type="submit" className="w-full" disabled={saving || !memberUserId}><Plus className="mr-2 size-4"/>Assign / update role</Button></form> : <p className="text-sm text-muted-foreground">Membership management requires projects:members:manage and users:view. Backend authorization remains authoritative.</p>}
          <div className="space-y-2">{members.length===0 ? <p className="py-4 text-center text-sm text-muted-foreground">No members assigned.</p> : members.map(m=><div key={m.user_id} className="flex items-center justify-between gap-3 rounded-md border p-3"><div className="min-w-0"><p className="truncate text-sm font-medium">{m.full_name}</p><p className="truncate text-xs text-muted-foreground">{m.email}</p><div className="mt-1 flex gap-2"><Badge variant="outline">{m.role}</Badge>{m.user_status!=="ACTIVE" && <Badge variant="destructive">{m.user_status}</Badge>}</div></div>{canManageMembers && <Button type="button" size="sm" variant="ghost" className="text-destructive" disabled={saving} onClick={()=>void removeMember(m)}>Remove</Button>}</div>)}</div>
        </CardContent></Card>
      </> : <Card><CardContent className="p-6 text-sm text-muted-foreground">Select a project to view its details and members.</CardContent></Card>}</div>
    </div>
  </div>;
}
