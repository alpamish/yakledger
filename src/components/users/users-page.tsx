"use client";

import { useState, useEffect, useCallback } from "react";
import { toast } from "sonner";
import {
  Users,
  Plus,
  Loader2,
  Shield,
  ShieldCheck,
  ShieldOff,
  MoreHorizontal,
  ChevronDown,
  ChevronRight,
  X,
  Check,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { LoadingSpinner } from "@/components/common/loading-spinner";
import { usePermissions } from "@/hooks/use-permissions";
import { useExpenseStore } from "@/hooks/use-expense-store";
import { getToken } from "@/services/api";
import type { Role } from "@/types/expense";
import { ROLES, ROLE_LABELS } from "@/types/expense";

interface PermissionItem {
  id: string;
  name: string;
  label: string;
  description: string | null;
  module: string;
  granted: boolean | null;
  roleGranted: boolean;
}

interface ProjectOption {
  id: string;
  code: string;
  name: string;
}

interface LegacyUserCandidate {
  id: string;
  email: string;
  name: string;
  role: string;
}

interface UserItem {
  id: string;
  email: string;
  name: string;
  role: Role;
  avatar: string | null;
  createdAt: string;
  updatedAt: string;
  legacyUserId: string | null;
  isSuperAdmin: boolean;
  userPermissions?: { id: string; permission: { name: string }; granted: boolean }[];
}

const MODULE_LABELS: Record<string, string> = {
  dashboard: "Dashboard",
  projectCost: "Project Cost",
  expenses: "Expenses",
  employees: "Employees",
  contractors: "Contractors",
  timesheets: "Timesheets",
  fuelUsage: "Fuel Usage",
  machinery: "Machinery",
  assets: "Assets",
  cashAdvance: "Cash & Advances",
  wallets: "Wallets",
  reports: "Reports",
  settings: "Settings",
  users: "Users",
  content: "Reference Lists",
  accounting: "Accounting",
  company: "Company",
  procurement: "Procurement",
  suppliers: "Suppliers",
  projects: "Projects",
  contracts: "Contracts",
};

function getRoleColor(role: string): string {
  switch (role) {
    case "ADMIN": return "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400";
    case "MANAGER": return "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400";
    case "WATCHER": return "bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-400";
    case "TIMESHEET_USER": return "bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-400";
    case "EXPENSE_USER": return "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400";
    case "DATA_ENTRY": return "bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-400";
    default: return "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400";
  }
}

export function UsersPage() {
  const { canView, canCreate, canManagePermissions } = usePermissions();
  const currentUser = useExpenseStore((state) => state.user);
  const isSuperAdmin = currentUser?.role === "ADMIN";

  if (!canView('users')) return null;
  const [users, setUsers] = useState<UserItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [mappingOpen, setMappingOpen] = useState(false);
  const [legacyCandidates, setLegacyCandidates] = useState<LegacyUserCandidate[]>([]);
  const [selectedLegacyId, setSelectedLegacyId] = useState("");
  const [selectedRustId, setSelectedRustId] = useState("");
  const [loadingLegacyCandidates, setLoadingLegacyCandidates] = useState(false);
  const [mappingBusy, setMappingBusy] = useState(false);
  const [permUser, setPermUser] = useState<UserItem | null>(null);
  const [permissions, setPermissions] = useState<PermissionItem[]>([]);
  const [loadingPerms, setLoadingPerms] = useState(false);
  const [expandedModules, setExpandedModules] = useState<Set<string>>(new Set());

  // Create form
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<Role>("USER");
  const [projectOptions, setProjectOptions] = useState<ProjectOption[]>([]);
  const [newProjectIds, setNewProjectIds] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);

  const fetchUsers = useCallback(async () => {
    try {
      const res = await fetch("/api/bff/admin/users", { cache: "no-store" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.error(body.error ?? "Failed to load users");
        return;
      }
      const body = await res.json();
      const items = Array.isArray(body) ? body : Array.isArray(body.data) ? body.data : [];
      setUsers(items.map((item: {
        id: string;
        email: string;
        full_name: string;
        role_code: string | null;
        is_super_admin: boolean;
        legacy_user_id: string | null;
        created_at: string;
      }) => ({
        id: item.id,
        email: item.email,
        name: item.full_name,
        role: (item.is_super_admin ? "ADMIN" : item.role_code ?? "USER") as Role,
        avatar: null,
        createdAt: item.created_at,
        updatedAt: item.created_at,
        legacyUserId: item.legacy_user_id,
        isSuperAdmin: item.is_super_admin,
      })));
    } catch {
      toast.error("Failed to load users");
    } finally {
      setIsLoading(false);
    }
  }, []);

  const fetchProjects = useCallback(async () => {
    try {
      const res = await fetch("/api/bff/projects", { cache: "no-store" });
      if (!res.ok) return;
      const body = await res.json();
      const items = Array.isArray(body) ? body : Array.isArray(body.data) ? body.data : [];
      setProjectOptions(items.map((project: { id: string; code: string; name: string }) => ({
        id: project.id,
        code: project.code,
        name: project.name,
      })));
    } catch {
      // Project selection is optional; the backend still enforces company scope.
    }
  }, []);

  const fetchLegacyCandidates = useCallback(async () => {
    setLoadingLegacyCandidates(true);
    try {
      const res = await fetch("/api/bff/admin/identity-mappings", { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(body.error ?? "Failed to load legacy accounts");
        return;
      }
      setLegacyCandidates(body.legacy_users ?? []);
    } catch {
      toast.error("Failed to load legacy accounts");
    } finally {
      setLoadingLegacyCandidates(false);
    }
  }, []);

  const handleLinkLegacyIdentity = async () => {
    if (!selectedLegacyId || !selectedRustId) {
      toast.error("Select both a legacy account and a canonical Rust user");
      return;
    }
    setMappingBusy(true);
    try {
      const res = await fetch("/api/bff/admin/identity-mappings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          legacy_user_id: selectedLegacyId,
          rust_user_id: selectedRustId,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(body.error ?? "Failed to link identity");
        return;
      }
      toast.success("Legacy identity linked; permission overrides were migrated");
      setMappingOpen(false);
      setSelectedLegacyId("");
      setSelectedRustId("");
      await Promise.all([fetchUsers(), fetchLegacyCandidates()]);
    } catch {
      toast.error("Failed to link identity");
    } finally {
      setMappingBusy(false);
    }
  };


  useEffect(() => {
    fetchUsers();
    fetchProjects();
  }, [fetchUsers, fetchProjects]);

  useEffect(() => {
    if (isSuperAdmin) fetchLegacyCandidates();
  }, [isSuperAdmin, fetchLegacyCandidates]);

  const resetCreateForm = () => {
    setNewName("");
    setNewEmail("");
    setNewPassword("");
    setNewRole("USER");
    setNewProjectIds([]);
  };

  const handleCreate = async () => {
    if (!newName || !newEmail || !newPassword) {
      toast.error("Please fill all fields");
      return;
    }
    if (newPassword.length < 12) {
      toast.error("Password must contain at least 12 characters");
      return;
    }
    setCreating(true);
    try {
      const res = await fetch("/api/bff/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: newName,
          email: newEmail,
          password: newPassword,
          role_code: newRole,
          project_ids: newProjectIds,
          project_role: "VIEWER",
        }),
      });
      const body = await res.json();
      if (res.ok) {
        toast.success("User created in the canonical Rust account store");
        setCreateOpen(false);
        resetCreateForm();
        fetchUsers();
      } else {
        toast.error(body.error ?? "Failed to create user");
      }
    } catch {
      toast.error("Failed to create user");
    } finally {
      setCreating(false);
    }
  };

  const openPermissions = async (user: UserItem) => {
    if (user.isSuperAdmin) {
      toast.info("Super administrators have all permissions.");
      return;
    }
    setPermUser(user);
    setLoadingPerms(true);
    try {
      const legacyUrl = user.legacyUserId
        ? `/api/users/${user.legacyUserId}/permissions`
        : null;
      const token = legacyUrl ? getToken() : null;
      const url = legacyUrl ?? `/api/bff/admin/users/${user.id}/permissions`;
      const res = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        cache: "no-store",
      });
      if (res.ok) {
        const body = await res.json();
        const items = Array.isArray(body) ? body : body.data ?? [];
        setPermissions(items.map((item: {
          id?: string;
          code?: string;
          name?: string;
          label: string;
          description?: string | null;
          module: string;
          granted: boolean | null;
          roleGranted?: boolean;
          role_granted?: boolean;
        }) => ({
          id: item.id ?? item.code ?? item.name ?? "",
          name: item.name ?? item.code ?? "",
          label: item.label,
          description: item.description ?? null,
          module: item.module,
          granted: item.granted,
          roleGranted: item.roleGranted ?? item.role_granted ?? false,
        })));
      } else {
        const body = await res.json().catch(() => ({}));
        toast.error(body.error ?? "Failed to load permissions");
      }
    } catch {
      toast.error("Failed to load permissions");
    } finally {
      setLoadingPerms(false);
    }
  };

  const togglePermission = async (perm: PermissionItem) => {
    if (!permUser) return;

    let newGranted: boolean | null;
    let method: "PUT" | "DELETE" = "PUT";
    if (perm.granted === null) {
      // Override the inherited role value with its inverse.
      newGranted = !perm.roleGranted;
    } else if (perm.granted === true) {
      newGranted = false;
    } else {
      // Remove an explicit DENY and return to the role default.
      newGranted = null;
      method = "DELETE";
    }

    setPermissions((prev) =>
      prev.map((p) => (p.id === perm.id ? { ...p, granted: newGranted } : p))
    );

    try {
      const legacyUrl = permUser.legacyUserId
        ? `/api/users/${permUser.legacyUserId}/permissions`
        : null;
      const token = legacyUrl ? getToken() : null;
      const url = legacyUrl ?? `/api/bff/admin/users/${permUser.id}/permissions`;
      const canonicalBody = method === "DELETE"
        ? { permission_code: perm.name }
        : { permission_code: perm.name, granted: newGranted };
      const requestBody = legacyUrl
        ? (method === "DELETE"
            ? { permissionName: perm.name }
            : { permissionName: perm.name, granted: newGranted })
        : canonicalBody;
      const res = await fetch(url, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(requestBody),
      });
      if (!res.ok) {
        setPermissions((prev) =>
          prev.map((p) => (p.id === perm.id ? { ...p, granted: perm.granted } : p))
        );
        const err = await res.json().catch(() => ({}));
        toast.error(err.error ?? "Failed to update permission");
      }
    } catch {
      setPermissions((prev) =>
        prev.map((p) => (p.id === perm.id ? { ...p, granted: perm.granted } : p))
      );
      toast.error("Failed to update permission");
    }
  };

  const toggleModule = (module: string) => {
    setExpandedModules((prev) => {
      const next = new Set(prev);
      if (next.has(module)) next.delete(module);
      else next.add(module);
      return next;
    });
  };

  const modules = [...new Set(permissions.map((p) => p.module))];

  if (isLoading) return <LoadingSpinner />;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Users className="h-6 w-6" />
            User Management
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Create canonical company users and manage role-based access. Editing and deletion are temporarily restricted during the identity migration.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isSuperAdmin && (
            <Dialog open={mappingOpen} onOpenChange={(open) => {
              setMappingOpen(open);
              if (open) fetchLegacyCandidates();
              if (!open) {
                setSelectedLegacyId("");
                setSelectedRustId("");
              }
            }}>
              <DialogTrigger asChild>
                <Button variant="outline">Link legacy account</Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Link existing legacy identity</DialogTitle>
                  <DialogDescription>
                    Choose the existing legacy account and its matching Rust user. Email addresses are not used to auto-link accounts. Roles must match exactly.
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-4 py-4">
                  <div className="space-y-2">
                    <Label>Legacy account</Label>
                    <Select value={selectedLegacyId} onValueChange={(value) => {
                      setSelectedLegacyId(value);
                      setSelectedRustId("");
                    }}>
                      <SelectTrigger><SelectValue placeholder="Select legacy account" /></SelectTrigger>
                      <SelectContent>
                        {legacyCandidates.map((candidate) => (
                          <SelectItem key={candidate.id} value={candidate.id}>
                            {candidate.email} — {candidate.name} ({candidate.role})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {loadingLegacyCandidates && <p className="text-xs text-muted-foreground">Loading legacy accounts…</p>}
                    {!loadingLegacyCandidates && legacyCandidates.length === 0 && (
                      <p className="text-xs text-muted-foreground">No unmapped legacy accounts were found.</p>
                    )}
                  </div>
                  <div className="space-y-2">
                    <Label>Canonical Rust user</Label>
                    <Select value={selectedRustId} onValueChange={setSelectedRustId} disabled={!selectedLegacyId}>
                      <SelectTrigger><SelectValue placeholder="Select matching Rust user" /></SelectTrigger>
                      <SelectContent>
                        {users.filter((candidate) =>
                          !candidate.legacyUserId &&
                          candidate.role === legacyCandidates.find((legacy) => legacy.id === selectedLegacyId)?.role
                        ).map((candidate) => (
                          <SelectItem key={candidate.id} value={candidate.id}>
                            {candidate.email} — {candidate.name} ({candidate.role})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setMappingOpen(false)}>Cancel</Button>
                  <Button onClick={handleLinkLegacyIdentity} disabled={mappingBusy || !selectedLegacyId || !selectedRustId}>
                    {mappingBusy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Link identity
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}
          {canCreate("users") && (
            <Dialog open={createOpen} onOpenChange={(open) => { setCreateOpen(open); if (!open) resetCreateForm(); }}>
              <DialogTrigger asChild>
                <Button>
                  <Plus className="mr-2 h-4 w-4" />
                  Add User
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Create User</DialogTitle>
                  <DialogDescription>Add a new user to the system</DialogDescription>
                </DialogHeader>
                <div className="space-y-4 py-4">
                  <div className="space-y-2">
                    <Label>Name</Label>
                    <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Full name" />
                  </div>
                  <div className="space-y-2">
                    <Label>Email</Label>
                    <Input value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="email@example.com" type="email" />
                  </div>
                  <div className="space-y-2">
                    <Label>Password</Label>
                    <Input value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="At least 12 characters" type="password" />
                  </div>
                  <div className="space-y-2">
                    <Label>Role</Label>
                    <Select value={newRole} onValueChange={(v) => setNewRole(v as Role)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {ROLES.filter((r) => r !== "ADMIN").map((r) => (
                          <SelectItem key={r} value={r}>{ROLE_LABELS[r]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>Project access</Label>
                    <p className="text-xs text-muted-foreground">
                      Select the projects this user may access. Leave empty for no project membership.
                    </p>
                    <div className="max-h-36 space-y-2 overflow-y-auto rounded-md border p-3">
                      {projectOptions.length === 0 ? (
                        <p className="text-xs text-muted-foreground">No accessible projects were returned.</p>
                      ) : projectOptions.map((project) => (
                        <label key={project.id} className="flex items-center gap-2 text-sm">
                          <Checkbox
                            checked={newProjectIds.includes(project.id)}
                            onCheckedChange={(checked) => setNewProjectIds((current) =>
                              checked ? [...current, project.id] : current.filter((id) => id !== project.id)
                            )}
                          />
                          <span>{project.code} — {project.name}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
                  <Button onClick={handleCreate} disabled={creating}>
                    {creating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Create
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}
        </div>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">Users</CardTitle>
          <CardDescription>{users.length} user(s) registered</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Auth</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="w-[100px]">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground py-8">
                    No users found
                  </TableCell>
                </TableRow>
              )}
              {users.map((user) => (
                <TableRow key={user.id}>
                  <TableCell className="font-medium">{user.name}</TableCell>
                  <TableCell className="text-muted-foreground">{user.email}</TableCell>
                  <TableCell>
                    <Badge className={getRoleColor(user.role)} variant="secondary">
                      {ROLE_LABELS[user.role] ?? user.role}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary">{user.legacyUserId ? "Legacy linked" : "Rust only"}</Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-sm">
                    {new Date(user.createdAt).toLocaleDateString()}
                  </TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon">
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuLabel>Actions</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        {canManagePermissions("users") && !user.isSuperAdmin && (
                          <DropdownMenuItem onClick={() => openPermissions(user)}>
                            <Shield className="mr-2 h-4 w-4" />
                            Permissions
                          </DropdownMenuItem>
                        )}
                        {user.isSuperAdmin && (
                          <DropdownMenuItem disabled>
                            Super administrator — all permissions
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Permissions Dialog */}
      <Dialog open={!!permUser} onOpenChange={(open) => { if (!open) setPermUser(null); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5" />
              Permissions for {permUser?.name}
            </DialogTitle>
            <DialogDescription>
              Configure granular permissions. Green = granted, Red = denied, Gray = inherits role default.
              Click to cycle through states.
            </DialogDescription>
          </DialogHeader>
          {loadingPerms ? (
            <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin" /></div>
          ) : (
            <ScrollArea className="max-h-[60vh]">
              <div className="space-y-2 py-2">
                {modules.map((module) => (
                  <div key={module} className="border rounded-lg">
                    <button
                      onClick={() => toggleModule(module)}
                      className="flex items-center justify-between w-full px-4 py-2.5 hover:bg-muted/50 text-left font-medium text-sm"
                    >
                      <span>{MODULE_LABELS[module] ?? module}</span>
                      {expandedModules.has(module) ? (
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                      )}
                    </button>
                    {expandedModules.has(module) && (
                      <div className="px-4 pb-2 space-y-1">
                        {permissions
                          .filter((p) => p.module === module)
                          .map((perm) => (
                            <button
                              key={perm.id}
                              onClick={() => togglePermission(perm)}
                              className="flex items-center gap-3 w-full px-3 py-2 rounded-md hover:bg-muted/50 text-sm"
                            >
                              {perm.granted === true ? (
                                <ShieldCheck className="h-4 w-4 text-emerald-500 shrink-0" />
                              ) : perm.granted === false ? (
                                <ShieldOff className="h-4 w-4 text-red-500 shrink-0" />
                              ) : (
                                <Shield className="h-4 w-4 text-muted-foreground shrink-0" />
                              )}
                              <span className="flex-1 text-left">{perm.label}</span>
                              <code className="text-xs text-muted-foreground">{perm.name}</code>
                              {perm.granted === true && (
                                <Badge variant="secondary" className="bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400 text-[10px] px-1.5 py-0">Granted</Badge>
                              )}
                              {perm.granted === false && (
                                <Badge variant="secondary" className="bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400 text-[10px] px-1.5 py-0">Denied</Badge>
                              )}
                              {perm.granted === null && perm.roleGranted && (
                                <Badge variant="secondary" className="bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400 text-[10px] px-1.5 py-0">By Role</Badge>
                              )}
                              {perm.granted === null && !perm.roleGranted && (
                                <Badge variant="secondary" className="text-[10px] px-1.5 py-0">Default</Badge>
                              )}
                            </button>
                          ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </ScrollArea>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
