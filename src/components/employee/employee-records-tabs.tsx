'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Panel, SectionEmpty } from '@/components/employee/employee-ui';
import { employeesApi } from '@/services/employee-api';
import { getToken } from '@/services/api';
import { formatMinor } from '@/lib/money';
import { toast } from 'sonner';
import { Download, FileText, IdCard, Plus, Upload } from 'lucide-react';

const CONTRACT_TYPES = [
  { value: 'FIXED_TERM', label: 'Fixed Term' },
  { value: 'PERMANENT', label: 'Permanent' },
  { value: 'CONTRACTUAL', label: 'Contractual' },
  { value: 'TEMPORARY', label: 'Temporary' },
  { value: 'INTERN', label: 'Intern' },
];

const DOCUMENT_TYPES = [
  { value: 'ID_CARD', label: 'ID Card / Tazkira' },
  { value: 'PASSPORT', label: 'Passport' },
  { value: 'DRIVERS_LICENSE', label: "Driver's License" },
  { value: 'WORK_PERMIT', label: 'Work Permit' },
  { value: 'EDUCATION_CERTIFICATE', label: 'Education Certificate' },
  { value: 'OTHER', label: 'Other' },
];

/** Shared list shell: header with an optional action, empty state or table. */
function RecordList({
  title,
  icon,
  description,
  action,
  rows,
  columns,
  emptyTitle,
  emptyDescription,
  renderRow,
}: {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  description: string;
  action?: React.ReactNode;
  rows: any[];
  columns: string[];
  emptyTitle: string;
  emptyDescription: string;
  renderRow: (row: any) => React.ReactNode;
}) {
  return (
    <Panel
      title={title}
      icon={icon}
      description={description}
      bodyClassName="p-0"
      action={
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="border-border/70">
            {rows.length}
          </Badge>
          {action}
        </div>
      }
    >
      {rows.length === 0 ? (
        <div className="p-5">
          <SectionEmpty icon={icon} title={emptyTitle} description={emptyDescription} />
        </div>
      ) : (
        <div className="overflow-x-auto">
          <Table className="min-w-[720px]">
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                {columns.map((c) => (
                  <TableHead
                    key={c}
                    className="whitespace-nowrap text-[11px] font-semibold uppercase tracking-wide"
                  >
                    {c}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} className="transition-colors">
                  {renderRow(row)}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Panel>
  );
}

/* ─── Contracts ──────────────────────────────────────────────────── */

export function EmployeeContractsTab({
  rows,
  canManage,
  onChanged,
  employeeId,
}: {
  rows: any[];
  canManage: boolean;
  onChanged: () => void;
  employeeId: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [form, setForm] = React.useState<any>({ contractType: 'FIXED_TERM', status: 'ACTIVE' });
  const [file, setFile] = React.useState<File | null>(null);
  const [fileKey, setFileKey] = React.useState(0);
  const [saving, setSaving] = React.useState(false);

  const set = (k: string, v: string) => setForm((f: any) => ({ ...f, [k]: v }));

  const reset = () => {
    setForm({ contractType: 'FIXED_TERM', status: 'ACTIVE' });
    setFile(null);
    setFileKey((k) => k + 1);
  };

  async function save() {
    if (!form.contractNumber || !form.startDate) {
      toast.error('Contract number and start date are required');
      return;
    }
    setSaving(true);
    try {
      let fileUrl: string | null = null;
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        const up = await fetch(`/api/employees/${employeeId}/contracts/upload`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${getToken()}` },
          body: fd,
        });
        const upBody = await up.json();
        if (!upBody.success) throw new Error(upBody.error || 'Upload failed');
        fileUrl = upBody.data.fileUrl;
      }

      await employeesApi.createContract(employeeId, {
        contractNumber: form.contractNumber,
        contractType: form.contractType || 'FIXED_TERM',
        startDate: form.startDate,
        endDate: form.endDate || null,
        position: form.position,
        department: form.department,
        // The API converts major units to minor units itself.
        salaryMinor: form.salaryMinor ? parseFloat(form.salaryMinor) : 0,
        status: form.status || 'ACTIVE',
        fileUrl,
        notes: form.notes,
      });
      toast.success('Contract created');
      setOpen(false);
      reset();
      onChanged();
    } catch (e: any) {
      toast.error(e?.message || 'Failed to create contract');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <RecordList
        title="Contracts"
        icon={FileText}
        description="Employment agreements filed for this employee"
        rows={rows}
        columns={['Number', 'Type', 'Start', 'End', 'Salary', 'Status', 'File']}
        emptyTitle="No contracts"
        emptyDescription="No contract records yet."
        action={
          canManage && (
            <Button size="sm" onClick={() => setOpen(true)} className="gap-1.5">
              <Plus className="h-4 w-4" />
              Add Contract
            </Button>
          )
        }
        renderRow={(c: any) => (
          <>
            <TableCell className="font-mono text-xs">{c.contractNumber}</TableCell>
            <TableCell>{c.contractType}</TableCell>
            <TableCell>{fmtDate(c.startDate)}</TableCell>
            <TableCell>{fmtDate(c.endDate)}</TableCell>
            <TableCell className="font-mono tabular-nums">
              {formatMinor(c.salaryMinor, c.currency)}
            </TableCell>
            <TableCell>
              <Badge variant={c.status === 'ACTIVE' ? 'default' : 'secondary'}>{c.status}</Badge>
            </TableCell>
            <TableCell>
              {c.fileUrl ? (
                <a
                  href={c.fileUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                >
                  <Download className="h-3 w-3" />
                  View
                </a>
              ) : (
                <span className="text-muted-foreground/60">—</span>
              )}
            </TableCell>
          </>
        )}
      />

      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) reset();
        }}
      >
        <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-[560px]">
          <DialogHeader>
            <DialogTitle>Add Contract</DialogTitle>
            <DialogDescription>
              Contract numbers are unique — once saved, a contract is kept as history.
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Contract Number *">
              <Input value={form.contractNumber || ''} onChange={(e) => set('contractNumber', e.target.value)} />
            </Field>
            <Field label="Type">
              <SelectValue
                value={form.contractType || 'FIXED_TERM'}
                onChange={(v) => set('contractType', v)}
                options={CONTRACT_TYPES}
              />
            </Field>
            <Field label="Start Date *">
              <Input type="date" value={form.startDate || ''} onChange={(e) => set('startDate', e.target.value)} />
            </Field>
            <Field label="End Date">
              <Input type="date" value={form.endDate || ''} onChange={(e) => set('endDate', e.target.value)} />
            </Field>
            <Field label="Position">
              <Input value={form.position || ''} onChange={(e) => set('position', e.target.value)} />
            </Field>
            <Field label="Department">
              <Input value={form.department || ''} onChange={(e) => set('department', e.target.value)} />
            </Field>
            <Field label="Salary (AFN)">
              <Input type="number" min="0" value={form.salaryMinor || ''} onChange={(e) => set('salaryMinor', e.target.value)} />
            </Field>
            <Field label="Status">
              <SelectValue
                value={form.status || 'ACTIVE'}
                onChange={(v) => set('status', v)}
                options={[
                  { value: 'ACTIVE', label: 'Active' },
                  { value: 'EXPIRED', label: 'Expired' },
                  { value: 'TERMINATED', label: 'Terminated' },
                ]}
              />
            </Field>
            <div className="col-span-2 space-y-1.5">
              <Label>Contract File</Label>
              <Input
                key={fileKey}
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.webp,.gif"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              {file && (
                <p className="text-xs text-muted-foreground">
                  {file.name} ({(file.size / 1024).toFixed(1)} KB)
                </p>
              )}
            </div>
            <div className="col-span-2 space-y-1.5">
              <Label>Notes</Label>
              <Textarea value={form.notes || ''} onChange={(e) => set('notes', e.target.value)} />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={saving} className="gap-1.5 bg-emerald-600 text-white hover:bg-emerald-700">
              <Upload className="h-4 w-4" />
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ─── Documents ──────────────────────────────────────────────────── */

export function EmployeeDocumentsTab({
  rows,
  canManage,
  onChanged,
  employeeId,
}: {
  rows: any[];
  canManage: boolean;
  onChanged: () => void;
  employeeId: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [form, setForm] = React.useState<any>({});
  const [file, setFile] = React.useState<File | null>(null);
  const [fileKey, setFileKey] = React.useState(0);
  const [saving, setSaving] = React.useState(false);

  const set = (k: string, v: string) => setForm((f: any) => ({ ...f, [k]: v }));

  const reset = () => {
    setForm({});
    setFile(null);
    setFileKey((k) => k + 1);
  };

  async function save() {
    if (!form.documentType) {
      toast.error('Document type is required');
      return;
    }
    if (!file) {
      toast.error('Please select a file to upload');
      return;
    }
    setSaving(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const up = await fetch(`/api/employees/${employeeId}/documents/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${getToken()}` },
        body: fd,
      });
      const upBody = await up.json();
      if (!upBody.success) throw new Error(upBody.error || 'Upload failed');

      await employeesApi.createDocument(employeeId, {
        documentType: form.documentType,
        documentNumber: form.documentNumber,
        issueDate: form.issueDate || null,
        expiryDate: form.expiryDate || null,
        fileUrl: upBody.data.fileUrl,
        notes: form.notes,
      });
      toast.success('Document added');
      setOpen(false);
      reset();
      onChanged();
    } catch (e: any) {
      toast.error(e?.message || 'Failed to add document');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <RecordList
        title="Documents"
        icon={IdCard}
        description="Certificates, permits and IDs with expiry tracking"
        rows={rows}
        columns={['Type', 'Number', 'Issued', 'Expires', 'Notes', 'File']}
        emptyTitle="No documents"
        emptyDescription="No documents uploaded."
        action={
          canManage && (
            <Button size="sm" onClick={() => setOpen(true)} className="gap-1.5">
              <Upload className="h-4 w-4" />
              Upload Document
            </Button>
          )
        }
        renderRow={(d: any) => {
          const expired = d.expiryDate ? new Date(d.expiryDate) < new Date() : false;
          return (
            <>
              <TableCell className="font-medium">{d.documentType}</TableCell>
              <TableCell className="font-mono text-xs">{d.documentNumber || '—'}</TableCell>
              <TableCell>{fmtDate(d.issueDate)}</TableCell>
              <TableCell className={expired ? 'font-medium text-rose-600 dark:text-rose-400' : ''}>
                {fmtDate(d.expiryDate)}
                {expired && (
                  <Badge variant="destructive" className="ml-2">
                    Expired
                  </Badge>
                )}
              </TableCell>
              <TableCell className="max-w-[220px] truncate text-xs text-muted-foreground">{d.notes || '—'}</TableCell>
              <TableCell>
                {d.fileUrl ? (
                  <a
                    href={d.fileUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  >
                    <Download className="h-3 w-3" />
                    View
                  </a>
                ) : (
                  <span className="text-muted-foreground/60">—</span>
                )}
              </TableCell>
            </>
          );
        }}
      />

      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) reset();
        }}
      >
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Upload Document</DialogTitle>
            <DialogDescription>The file is stored against this employee record.</DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2 space-y-1.5">
              <Label>Document Type *</Label>
              <SelectValue
                value={form.documentType || ''}
                onChange={(v) => set('documentType', v)}
                options={DOCUMENT_TYPES}
                placeholder="— Select —"
              />
            </div>
            <Field label="Document Number">
              <Input value={form.documentNumber || ''} onChange={(e) => set('documentNumber', e.target.value)} />
            </Field>
            <Field label="Issue Date">
              <Input type="date" value={form.issueDate || ''} onChange={(e) => set('issueDate', e.target.value)} />
            </Field>
            <Field label="Expiry Date">
              <Input type="date" value={form.expiryDate || ''} onChange={(e) => set('expiryDate', e.target.value)} />
            </Field>
            <div className="col-span-2 space-y-1.5">
              <Label>File *</Label>
              <Input
                key={fileKey}
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.webp,.gif"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              {file && (
                <p className="text-xs text-muted-foreground">
                  {file.name} ({(file.size / 1024).toFixed(1)} KB)
                </p>
              )}
            </div>
            <div className="col-span-2 space-y-1.5">
              <Label>Notes</Label>
              <Textarea value={form.notes || ''} onChange={(e) => set('notes', e.target.value)} />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={save}
              disabled={saving}
              className="gap-1.5 bg-emerald-600 text-white hover:bg-emerald-700"
            >
              <Upload className="h-4 w-4" />
              {saving ? 'Uploading…' : 'Upload'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ─── Leave ──────────────────────────────────────────────────────── */

export function EmployeeLeaveTab({
  rows,
  leaveTypes,
  canManage,
  onChanged,
  employeeId,
}: {
  rows: any[];
  leaveTypes: any[];
  canManage: boolean;
  onChanged: () => void;
  employeeId: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [form, setForm] = React.useState<any>({});
  const [saving, setSaving] = React.useState(false);

  const set = (k: string, v: string) => setForm((f: any) => ({ ...f, [k]: v }));

  async function save() {
    if (!form.startDate || !form.endDate) {
      toast.error('Start and end dates are required');
      return;
    }
    setSaving(true);
    try {
      await employeesApi.createLeave(employeeId, {
        leaveTypeId: form.leaveTypeId || null,
        startDate: form.startDate,
        endDate: form.endDate,
        reason: form.reason,
      });
      toast.success('Leave request created');
      setOpen(false);
      setForm({});
      onChanged();
    } catch (e: any) {
      toast.error(e?.message || 'Failed to create leave request');
    } finally {
      setSaving(false);
    }
  }

  async function decide(id: string, status: 'APPROVED' | 'REJECTED') {
    try {
      await employeesApi.approveLeave(employeeId, id, status);
      toast.success(`Leave ${status.toLowerCase()}`);
      onChanged();
    } catch (e: any) {
      toast.error(e?.message || 'Failed');
    }
  }

  const columns = [
    'Type',
    'Start',
    'End',
    'Days',
    'Status',
    ...(canManage ? ['Actions'] : ['Reason']),
  ];

  return (
    <>
      <RecordList
        title="Leave"
        icon={FileText}
        description="Requests, approvals and remaining balance per type"
        rows={rows}
        columns={columns}
        emptyTitle="No leave records"
        emptyDescription="No leave requests."
        action={
          canManage && (
            <Button size="sm" onClick={() => setOpen(true)} className="gap-1.5">
              <Plus className="h-4 w-4" />
              Request Leave
            </Button>
          )
        }
        renderRow={(l: any) => (
          <>
            <TableCell className="font-medium">{l.leaveType?.name || '—'}</TableCell>
            <TableCell>{fmtDate(l.startDate)}</TableCell>
            <TableCell>{fmtDate(l.endDate)}</TableCell>
            <TableCell className="tabular-nums">{l.days}</TableCell>
            <TableCell>
              <Badge
                variant={
                  l.status === 'APPROVED' ? 'default' : l.status === 'REJECTED' ? 'destructive' : 'secondary'
                }
              >
                {l.status}
              </Badge>
            </TableCell>
            {canManage ? (
              <TableCell>
                {l.status === 'PENDING' && (
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => decide(l.id, 'APPROVED')}>
                      Approve
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => decide(l.id, 'REJECTED')}>
                      Reject
                    </Button>
                  </div>
                )}
              </TableCell>
            ) : (
              <TableCell className="max-w-[240px] truncate text-xs text-muted-foreground">
                {l.reason || '—'}
              </TableCell>
            )}
          </>
        )}
      />

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Request Leave</DialogTitle>
            <DialogDescription>Creates a pending request for an HR admin to approve.</DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2 space-y-1.5">
              <Label>Leave Type</Label>
              <SelectValue
                value={form.leaveTypeId || ''}
                onChange={(v) => set('leaveTypeId', v)}
                options={(leaveTypes ?? []).map((t: any) => ({ value: t.id, label: t.name }))}
                placeholder="— Select —"
              />
            </div>
            <Field label="Start Date *">
              <Input type="date" value={form.startDate || ''} onChange={(e) => set('startDate', e.target.value)} />
            </Field>
            <Field label="End Date *">
              <Input type="date" value={form.endDate || ''} onChange={(e) => set('endDate', e.target.value)} />
            </Field>
            <div className="col-span-2 space-y-1.5">
              <Label>Reason</Label>
              <Textarea value={form.reason || ''} onChange={(e) => set('reason', e.target.value)} />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={saving} className="bg-emerald-600 text-white hover:bg-emerald-700">
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ─── Assignments ────────────────────────────────────────────────── */

export function EmployeeAssignmentsTab({
  rows,
  canManage,
  onChanged,
  employeeId,
}: {
  rows: any[];
  canManage: boolean;
  onChanged: () => void;
  employeeId: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [form, setForm] = React.useState<any>({});
  const [saving, setSaving] = React.useState(false);

  const set = (k: string, v: string) => setForm((f: any) => ({ ...f, [k]: v }));

  async function save() {
    if (!form.project || !form.startDate) {
      toast.error('Project and start date are required');
      return;
    }
    setSaving(true);
    try {
      await employeesApi.createAssignment(employeeId, {
        project: form.project,
        position: form.position,
        startDate: form.startDate,
        endDate: form.endDate || null,
        notes: form.notes,
      });
      toast.success('Assignment created');
      setOpen(false);
      setForm({});
      onChanged();
    } catch (e: any) {
      toast.error(e?.message || 'Failed to create assignment');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <RecordList
        title="Project Assignments"
        icon={FileText}
        description="Where this employee has been deployed"
        rows={rows}
        columns={['Project', 'Position', 'Start', 'End', 'Notes']}
        emptyTitle="No assignments"
        emptyDescription="No project assignments recorded."
        action={
          canManage && (
            <Button size="sm" onClick={() => setOpen(true)} className="gap-1.5">
              <Plus className="h-4 w-4" />
              Add Assignment
            </Button>
          )
        }
        renderRow={(a: any) => (
          <>
            <TableCell className="font-medium">{a.project}</TableCell>
            <TableCell>{a.position || '—'}</TableCell>
            <TableCell>{fmtDate(a.startDate)}</TableCell>
            <TableCell>{fmtDate(a.endDate)}</TableCell>
            <TableCell className="max-w-[240px] truncate text-xs text-muted-foreground">{a.notes || '—'}</TableCell>
          </>
        )}
      />

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Add Assignment</DialogTitle>
            <DialogDescription>Record the project this employee is deployed to.</DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Project *">
              <Input value={form.project || ''} onChange={(e) => set('project', e.target.value)} />
            </Field>
            <Field label="Position">
              <Input value={form.position || ''} onChange={(e) => set('position', e.target.value)} />
            </Field>
            <Field label="Start Date *">
              <Input type="date" value={form.startDate || ''} onChange={(e) => set('startDate', e.target.value)} />
            </Field>
            <Field label="End Date">
              <Input type="date" value={form.endDate || ''} onChange={(e) => set('endDate', e.target.value)} />
            </Field>
            <div className="col-span-2 space-y-1.5">
              <Label>Notes</Label>
              <Textarea value={form.notes || ''} onChange={(e) => set('notes', e.target.value)} />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={saving} className="bg-emerald-600 text-white hover:bg-emerald-700">
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ─── Activity ───────────────────────────────────────────────────── */

export function EmployeeActivityTab({ rows }: { rows: any[] }) {
  return (
    <RecordList
      title="Activity History"
      icon={FileText}
      description="Audit trail of changes to this record"
      rows={rows}
      columns={['When', 'Action', 'Details', 'By']}
      emptyTitle="No activity"
      emptyDescription="No audit events recorded."
      renderRow={(a: any) => (
        <>
          <TableCell className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
            {fmtDateTime(a.createdAt)}
          </TableCell>
          <TableCell>
            <Badge variant="outline">{String(a.action).replace(/_/g, ' ')}</Badge>
          </TableCell>
          <TableCell className="max-w-[320px] truncate text-xs">
            {a.previousValue && a.newValue
              ? `${a.previousValue} → ${a.newValue}`
              : a.reason || a.newValue || '—'}
          </TableCell>
          <TableCell className="text-xs">{a.performedBy?.name || '—'}</TableCell>
        </>
      )}
    />
  );
}

/* ─── Shared bits ────────────────────────────────────────────────── */

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
    </div>
  );
}

/** Native select styled to match the module's inputs. */
function SelectValue({
  value,
  onChange,
  options,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {placeholder && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function fmtDate(value?: string | Date | null): string {
  if (!value) return '—';
  try {
    return new Date(value).toLocaleDateString('en-US', {
      month: 'short',
      day: '2-digit',
      year: 'numeric',
    });
  } catch {
    return String(value);
  }
}

function fmtDateTime(value?: string | Date | null): string {
  if (!value) return '—';
  try {
    return new Date(value).toLocaleString('en-US', {
      month: 'short',
      day: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(value);
  }
}
