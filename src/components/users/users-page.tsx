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
  Pencil,
  UserCheck,
  UserX,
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
import { usersApi, projectsApi } from "@/services/api";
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
  status: "ACTIVE" | "DISABLED" | "LOCKED";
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
  const { canView, canCreate, canEdit, canManagePermissions } = usePermissions();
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
  const [editingUser, setEditingUser] = useState<UserItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editRole, setEditRole] = useState<Role>("USER");
  const [savingUser, setSavingUser] = useState(false);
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
      const items = await usersApi.getAll();
      setUsers(items.map((item) => ({
        id: item.id,
        email: item.email,
        name: item.full_name,
        role: (item.is_super_admin ? "ADMIN" : item.role_code ?? "USER") as Role,
        avatar: null,
        createdAt: item.created_at,
        updatedAt: item.created_at,
        legacyUserId: item.legacy_user_id,
        isSuperAdmin: item.is_super_admin,
        status: item.status,
      })));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to load users");
    } finally {
      setIsLoading(false);
    }
  }, []);;

  const fetchProjects = useCallback(async () => {
    try {
      const items = await projectsApi.list();
      setProjectOptions(items);
    } catch {
      // Project selection is optional; the backend still enforces company scope.
    }
  }, []);;

  const fetchLegacyCandidates = useCallback(async () => {
    setLoadingLegacyCandidates(true);
    try {
      const body = await usersApi.getLegacyCandidates();
      setLegacyCandidates(body.legacy_users ?? []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to load legacy accounts");
    } finally {
      setLoadingLegacyCandidates(false);
    }
  }, []);;

  const handleLinkLegacyIdentity = async () => {
    if (!selectedLegacyId || !selectedRustId) {
      toast.error("Select both a legacy account and a canonical Rust user");
      return;
    }
    setMappingBusy(true);
    try {
      await usersApi.linkLegacyIdentity({
        legacy_user_id: selectedLegacyId,
        rust_user_id: selectedRustId,
      });
      toast.success("Legacy identity linked; permission overrides were migrated");
      setMappingOpen(false);
      setSelectedLegacyId("");
      setSelectedRustId("");
      await Promise.all([fetchUsers(), fetchLegacyCandidates()]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to link identity");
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

  const openEditUser = (user: UserItem) => {
    setEditingUser(user);
    setEditName(user.name);
    setEditRole(user.role === "ADMIN" ? "USER" : user.role);
  };

  const handleUpdateUser = async () => {
    if (!editingUser) return;
    setSavingUser(true);
    try {
      const res = await fetch(`/api/bff/admin/users/${editingUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: editName,
          role_code: editRole,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(body.error ?? "Failed to update user");
        return;
      }
      toast.success("User updated");
      setEditingUser(null);
      await fetchUsers();
    } catch {
      toast.error("Failed to update user");
    } finally {
      setSavingUser(false);
    }
  };

  const handleToggleUserStatus = async (user: UserItem) => {
    const nextStatus = user.status === "ACTIVE" ? "DISABLED" : "ACTIVE";
    try {
      const res = await fetch(`/api/bff/admin/users/${user.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(body.error ?? "Failed to update account status");
        return;
      }
      toast.success(nextStatus === "DISABLED" ? "User disabled and sessions revoked" : "User reactivated");
      await fetchUsers();
    } catch {
      toast.error("Failed to update account status");
    }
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
      await usersApi.create({
        full_name: newName,
        email: newEmail,
        password: newPassword,
        role_code: newRole,
        project_ids: newProjectIds,
        project_role: "VIEWER",
      });
      toast.success("User created in the canonical Rust account store");
      setCreateOpen(false);
      resetCreateForm();
      fetchUsers();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to create user");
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
      const items = await usersApi.getPermissions(user.id, user.legacyUserId);
      setPermissions(items.map((item) => ({
        id: item.id ?? item.code ?? item.name ?? "",
        name: item.name ?? item.code ?? "",
        label: item.label,
        description: item.description ?? null,
        module: item.module,
        granted: item.granted,
        roleGranted: item.roleGranted ?? item.role_granted ?? false,
      })));
      setPermOpen(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to load permissions");
    } finally {
      setLoadingPerms(false);
    }
  };


  const togglePermission = async (perm: PermissionItem) => {
    if (!permUser) return;

    let newGranted: boolean | null;
    if (perm.granted === null) {
      newGranted = !perm.roleGranted;
    } else if (perm.granted === true) {
      newGranted = false;
    } else {
      newGranted = null;
    }

    setPermissions((prev) =>
      prev.map((p) => (p.id === perm.id ? { ...p, granted: newGranted } : p))
    );

    try {
      if (newGranted === null) {
        await usersApi.clearPermission(
          permUser.id,
          perm.name,
          permUser.legacyUserId,
        );
      } else {
        await usersApi.setPermission(
          permUser.id,
          perm.name,
          newGranted,
          permUser.legacyUserId,
        );
      }
    } catch (error) {
      setPermissions((prev) =>
        prev.map((p) => (p.id === perm.id ? { ...p, granted: perm.granted } : p))
      );
      toast.error(error instanceof Error ? error.message : "Failed to update permission");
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
                <TableHead>Status</TableHead>
                <TableHead>Auth</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="w-[100px]">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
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
                    <Badge variant="secondary" className={user.status === "ACTIVE" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400" : "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400"}>
                      {user.status}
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
                        {canEdit("users") && !user.isSuperAdmin && (
                          <DropdownMenuItem onClick={() => openEditUser(user)}>
                            <Pencil className="mr-2 h-4 w-4" />
                            Edit user
                          </DropdownMenuItem>
                        )}
                        {canEdit("users") && !user.isSuperAdmin && user.id !== currentUser?.id && (
                          <DropdownMenuItem onClick={() => handleToggleUserStatus(user)}>
                            {user.status === "ACTIVE" ? (
                              <UserX className="mr-2 h-4 w-4" />
                            ) : (
                              <UserCheck className="mr-2 h-4 w-4" />
                            )}
                            {user.status === "ACTIVE" ? "Disable account" : "Reactivate account"}
                          </DropdownMenuItem>
                        )}
                        {canManagePermissions("users") && !user.isSuperAdmin && (
                          <DropdownMenuItem onClick={() => openPermissions(user)}>
                            <Shield className="mr-2 h-4 w-4" />
                            Permissions
                          </DropdownMenuItem>
                        )}
                        {user.isSuperAdmin && (
                          <DropdownMenuItem disabled>
                            Super administrator — protected account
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

      {/* Edit User Dialog */}
      <Dialog open={!!editingUser} onOpenChange={(open) => { if (!open) setEditingUser(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit user</DialogTitle>
            <DialogDescription>Update the canonical user's profile and company role.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Full name</Label>
              <Input value={editName} onChange={(event) => setEditName(event.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Role</Label>
              <Select value={editRole} onValueChange={(value) => setEditRole(value as Role)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ROLES.filter((role) => role !== "ADMIN").map((role) => (
                    <SelectItem key={role} value={role}>{ROLE_LABELS[role]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingUser(null)}>Cancel</Button>
            <Button onClick={handleUpdateUser} disabled={savingUser || editName.trim().length < 2}>
              {savingUser && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
