'use client';

import * as React from 'react';
import { format } from 'date-fns';
import {
  Badge,
} from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useContractorStore } from '@/hooks/use-contractor-store';
import { usePermissions } from '@/hooks/use-permissions';
import { contractorComplianceApi } from '@/services/contractor-compliance-api';
import type { ContractorComplianceStatus } from '@/types/contractor';
import { CONTRACTOR_TYPE_LABELS } from '@/types/contractor';
import type { ContractorType } from '@/types/contractor';
import {
  Panel,
  StatTile,
  DetailRow,
  ContractorAvatar,
  ContractorStatusPill,
  ContractorTypePill,
  SectionEmpty,
} from '@/components/contractor/contractor-ui';
import { ContractorIdDocumentsTab } from '@/components/contractor/contractor-id-documents-tab';
import { ContractorExpensesTab, ContractorTimesheetsTab, ContractorFuelTab, ContractorMachineryTab } from '@/components/contractor/contractor-ops-tabs';
import { ContractorFinancialTab, useContractorReportPdf } from '@/components/contractor/contractor-financial-tab';
import { ContractorContractsTab } from '@/components/contractor/contractor-contracts-tab';
import { ContractorSuppliesTab } from '@/components/contractor/contractor-supplies-tab';
import { ContractorClaimsTab } from '@/components/contractor/contractor-claims-tab';
import { ContractorAdvancesTab } from '@/components/contractor/contractor-advances-tab';
import { ContractorPaymentsTab } from '@/components/contractor/contractor-payments-tab';
import { ContractorLedgerTab } from '@/components/contractor/contractor-ledger-tab';
import { ContractorComplianceTab } from '@/components/contractor/contractor-compliance-tab';
import { afn } from '@/lib/money';
import {
  AlertTriangle,
  Briefcase,
  Building2,
  Calculator,
  Calendar,
  CreditCard,
  Download,
  FileText,
  Fuel,
  Loader2,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Scale,
  ShieldCheck,
  PackageSearch,
  Truck,
  User,
} from 'lucide-react';
import type { Contractor, MachineryStatus } from '@/types/contractor';
import { MACHINERY_STATUS_LABELS, MACHINERY_STATUS_COLORS } from '@/types/contractor';

/**
 * Contractor drill-down: hero + compliance verdict + KPI band over
 * permission-aware tabs. Money figures come from the profile endpoint's
 * server aggregates; timesheets/fuel load lazily through the store.
 */
export function ContractorProfileView({
  contractor,
  onBack,
}: {
  contractor: Contractor | null;
  onBack: () => void;
}) {
  const { canEdit, hasPermission } = usePermissions();
  const openForm = useContractorStore((s) => s.openForm);
  const fetchContractorProfile = useContractorStore((s) => s.fetchContractorProfile);

  const [compliance, setCompliance] = React.useState<ContractorComplianceStatus | null>(null);
  const [complianceLoading, setComplianceLoading] = React.useState(false);
  const [reportDialogOpen, setReportDialogOpen] = React.useState(false);
  const [reportFrom, setReportFrom] = React.useState('');
  const [reportTo, setReportTo] = React.useState('');

  const reportPdf = useContractorReportPdf(contractor ?? ({ id: '', contractorName: '' } as Contractor));

  const contractorId = contractor?.id;

  React.useEffect(() => {
    if (!contractorId) return;
    let cancelled = false;
    setCompliance(null);
    setComplianceLoading(true);
    contractorComplianceApi
      .getCompliance(contractorId)
      .then((status) => {
        if (!cancelled) setCompliance(status);
      })
      .catch((err) => {
        console.error('Failed to load compliance status:', err);
      })
      .finally(() => {
        if (!cancelled) setComplianceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [contractorId]);

  if (!contractor) return null;
  // Quick-search can land here with a partial record while the full profile
  // fetch is still in flight — the hero formats server-only fields, so hold
  // a skeleton until they arrive. Refetches replace the full object in place
  // and never trip this guard.
  const fullProfile = !!contractor.createdAt;
  const c = contractor;

  const refetch = () => {
    if (contractorId) void fetchContractorProfile(contractorId);
  };

  const machinery = c.machinery ?? [];
  const machineryCount = machinery.length ?? c._count?.machinery ?? 0;

  if (!fullProfile) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-40 w-full rounded-xl" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-10 w-full rounded-lg" />
        <Skeleton className="h-96 w-full rounded-xl" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* ─── Hero ─────────────────────────────────────────────── */}
      <section className="overflow-hidden rounded-xl border bg-card shadow-sm">
        <div className="h-1.5 bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-500" />
        <div className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex min-w-0 items-start gap-4">
            <ContractorAvatar
              name={c.contractorName}
              photo={c.idImageFront}
              contractorType={c.contractorType}
              size="xl"
              className="mt-1"
            />
            <div className="min-w-0">
              <h1 className="truncate text-xl font-bold tracking-tight sm:text-2xl">{c.contractorName}</h1>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-muted-foreground">
                {c.contractorNumber && <span className="font-mono">{c.contractorNumber}</span>}
                {c.companyName && <span>· {c.companyName}</span>}
                {c.fatherName && <span>· s/o {c.fatherName}</span>}
              </p>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <ContractorTypePill type={c.contractorType} />
                <ContractorStatusPill status={c.status} />
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                {c.phoneNumber && (
                  <a href={`tel:${c.phoneNumber}`} className="inline-flex items-center gap-1.5 hover:text-foreground">
                    <Phone className="h-3.5 w-3.5" />
                    <span className="font-mono tabular-nums">{c.phoneNumber}</span>
                  </a>
                )}
                {c.email && (
                  <a href={`mailto:${c.email}`} className="inline-flex items-center gap-1.5 hover:text-foreground">
                    <Mail className="h-3.5 w-3.5" />
                    <span className="truncate">{c.email}</span>
                  </a>
                )}
                <span className="inline-flex items-center gap-1.5">
                  <Calendar className="h-3.5 w-3.5" />
                  Added {format(new Date(c.createdAt), 'MMM dd, yyyy')}
                </span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {hasPermission('reports:generatePdf') && (
              <Button variant="outline" onClick={() => setReportDialogOpen(true)}>
                <Download className="mr-2 h-4 w-4" />
                Report PDF
              </Button>
            )}
            {canEdit('contractors') && (
              <Button
                onClick={() => openForm(c)}
                className="bg-emerald-600 text-white hover:bg-emerald-700"
              >
                <Pencil className="mr-2 h-4 w-4" />
                Edit
              </Button>
            )}
          </div>
        </div>

        {/* Compliance verdict banner */}
        {complianceLoading && (
          <div className="flex items-center gap-2 border-t px-4 py-2.5 text-xs text-muted-foreground sm:px-5">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Checking compliance…
          </div>
        )}
        {!complianceLoading && compliance?.paymentsBlocked && (
          <div className="flex items-start gap-2.5 border-t border-destructive/30 bg-destructive/5 px-4 py-2.5 text-sm text-destructive sm:px-5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              <span className="font-semibold">Payments are blocked.</span>{' '}
              {compliance.blockedReason ?? 'Resolve compliance issues to restore payments.'}
            </p>
          </div>
        )}
        {!complianceLoading && compliance && !compliance.paymentsBlocked && compliance.expiringBlockingDocs.length > 0 && (
          <div className="flex items-start gap-2.5 border-t border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300 sm:px-5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              <span className="font-semibold">Expiring soon:</span>{' '}
              {compliance.expiringBlockingDocs
                .map((d) => `${d.title ?? d.docType} (${d.daysUntilExpiry}d)`)
                .join(', ')}
            </p>
          </div>
        )}
      </section>

      {/* ─── KPI band ─────────────────────────────────────────── */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <StatTile
          label="Total Expenses Paid"
          value={afn(c.totalExpensesPaid ?? 0, { decimals: 2 })}
          icon={Calculator}
          hint={`${c._count?.expensesPaidTo ?? '—'} expense record${c._count?.expensesPaidTo === 1 ? '' : 's'}`}
        />
        <StatTile
          label="Machinery"
          value={machineryCount}
          icon={Truck}
          tone="sky"
          hint={`${c._count?.timesheets ?? 0} timesheet${c._count?.timesheets === 1 ? '' : 's'} logged`}
        />
        <StatTile
          label="Fuel Records"
          value={c._count?.fuelUsages ?? 0}
          icon={Fuel}
          tone="amber"
          hint="Machinery refueling entries"
        />
        <StatTile
          label="Payments"
          value={compliance?.paymentsBlocked ? 'Blocked' : 'Allowed'}
          icon={ShieldCheck}
          tone={compliance?.paymentsBlocked ? 'rose' : 'emerald'}
          loading={complianceLoading}
          hint={compliance?.paymentsBlocked ? 'Compliance gate is active' : 'No compliance blocks'}
        />
        <StatTile
          label="Bank Accounts"
          value={compliance ? `${compliance.activeAuthorizations} auth · ${compliance.unverifiedBankAccounts} unverified` : '—'}
          icon={CreditCard}
          tone="violet"
          loading={complianceLoading}
          hint="Payment authorizations on file"
        />
      </div>

      {/* ─── Tabs ─────────────────────────────────────────────── */}
      <Tabs defaultValue="overview" className="space-y-4">
        <TabsList className="h-auto flex-wrap justify-start gap-1">
          <TabsTrigger value="overview" className="gap-1.5">
            <User className="h-4 w-4" /> Overview
          </TabsTrigger>
          <TabsTrigger value="contracts" className="gap-1.5">
            <FileText className="h-4 w-4" /> Contracts
          </TabsTrigger>
          <TabsTrigger value="claims" className="gap-1.5">
            <Briefcase className="h-4 w-4" /> Claims
          </TabsTrigger>
          <TabsTrigger value="payments" className="gap-1.5">
            <CreditCard className="h-4 w-4" /> Payments
          </TabsTrigger>
          <TabsTrigger value="advances" className="gap-1.5">
            <Download className="h-4 w-4" /> Advances
          </TabsTrigger>
          <TabsTrigger value="ledger" className="gap-1.5">
            <Scale className="h-4 w-4" /> Ledger
          </TabsTrigger>
          <TabsTrigger value="expenses" className="gap-1.5">
            <Calculator className="h-4 w-4" /> Expenses
          </TabsTrigger>
          <TabsTrigger value="timesheets" className="gap-1.5">
            <Calendar className="h-4 w-4" /> Timesheets
          </TabsTrigger>
          <TabsTrigger value="fuel" className="gap-1.5">
            <Fuel className="h-4 w-4" /> Fuel
          </TabsTrigger>
          <TabsTrigger value="machinery" className="gap-1.5">
            <Truck className="h-4 w-4" /> Machinery
          </TabsTrigger>
          {hasPermission('machinerySupplies:view') && (
            <TabsTrigger value="supplies" className="gap-1.5">
              <PackageSearch className="h-4 w-4" /> Supplies
            </TabsTrigger>
          )}
          <TabsTrigger value="financial" className="gap-1.5">
            <Calculator className="h-4 w-4" /> Financial Summary
          </TabsTrigger>
          <TabsTrigger value="compliance" className="gap-1.5">
            <ShieldCheck className="h-4 w-4" /> Compliance
          </TabsTrigger>
          <TabsTrigger value="id" className="gap-1.5">
            <CreditCard className="h-4 w-4" /> ID Documents
          </TabsTrigger>
        </TabsList>

        {/* Overview */}
        <TabsContent value="overview" className="space-y-5">
          <div className="grid gap-5 lg:grid-cols-2">
            <Panel title="Basic Information" icon={User}>
              <div className="grid gap-x-6 sm:grid-cols-2">
                <DetailRow icon={User} label="Contractor Name" value={c.contractorName} />
                <DetailRow icon={FileText} label="Contractor ID" value={c.contractorNumber} mono />
                <DetailRow icon={User} label="Father Name" value={c.fatherName} />
                <DetailRow icon={Building2} label="Company Name" value={c.companyName} />
                <DetailRow icon={CreditCard} label="National ID" value={c.nationalId} mono />
                <DetailRow icon={Briefcase} label="Contractor Type" value={CONTRACTOR_TYPE_LABELS[c.contractorType as ContractorType] ?? c.contractorType} />
              </div>
            </Panel>

            <Panel title="Contact Information" icon={Phone}>
              <div className="grid gap-x-6 sm:grid-cols-2">
                <DetailRow icon={Phone} label="Phone" value={c.phoneNumber} mono href={c.phoneNumber ? `tel:${c.phoneNumber}` : undefined} />
                <DetailRow icon={Phone} label="Alternative Phone" value={c.alternativePhone} mono href={c.alternativePhone ? `tel:${c.alternativePhone}` : undefined} />
                <DetailRow icon={Mail} label="Email" value={c.email} href={c.email ? `mailto:${c.email}` : undefined} />
                <DetailRow icon={MapPin} label="Address" value={c.address} />
              </div>
            </Panel>
          </div>

          <Panel
            title="Assigned Machinery"
            icon={Truck}
            description={`${machineryCount} machine${machineryCount === 1 ? '' : 's'} assigned`}
            bodyClassName="p-3 sm:p-4"
          >
            {machinery.length === 0 ? (
              <SectionEmpty icon={Truck} title="No machinery assigned" description="Machinery assigned to this contractor will appear here." />
            ) : (
              <ul className="grid gap-2 sm:grid-cols-2">
                {machinery.map((m: any) => {
                  const mStatusColor = MACHINERY_STATUS_COLORS[m.status as MachineryStatus] ?? '#78716c';
                  return (
                    <li key={m.id} className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{m.machineryName}</p>
                        <p className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                          {m.machineryType}
                          {m.plateNumber && <span>· {m.plateNumber}</span>}
                        </p>
                      </div>
                      <Badge
                        variant="outline"
                        className="ml-2 shrink-0 border-0 px-1.5 py-0 text-[10px]"
                        style={{ backgroundColor: `${mStatusColor}18`, color: mStatusColor }}
                      >
                        {MACHINERY_STATUS_LABELS[m.status as MachineryStatus] ?? m.status}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>

          {c.notes && (
            <Panel title="Notes" icon={FileText}>
              <p className="whitespace-pre-wrap text-sm">{c.notes}</p>
            </Panel>
          )}
        </TabsContent>

        {/* Supplies */}
        {hasPermission('machinerySupplies:view') && (
          <TabsContent value="supplies">
            <ContractorSuppliesTab
              contractorId={c.id}
              canReverse={hasPermission('machinerySupplies:approve')}
            />
          </TabsContent>
        )}

        {/* Contracts */}
        <TabsContent value="contracts">
          <ContractorContractsTab
            contractorId={c.id}
            canCreate={hasPermission('contracts:create')}
            canEdit={hasPermission('contracts:edit')}
            canDelete={hasPermission('contracts:delete')}
            canApprove={hasPermission('contracts:approve')}
          />
        </TabsContent>

        {/* Claims */}
        <TabsContent value="claims">
          <ContractorClaimsTab
            contractorId={c.id}
            canCreate={hasPermission('contractors:claims:create')}
            canEdit={hasPermission('contractors:claims:edit')}
            canApprove={hasPermission('contractors:claims:approve')}
            canApplySettlement={hasPermission('machinerySupplies:settlement')}
          />
        </TabsContent>

        {/* Payments */}
        <TabsContent value="payments">
          <ContractorPaymentsTab
            contractorId={c.id}
            canCreate={hasPermission('contractors:payments:create')}
            canReverse={hasPermission('contractors:payments:reverse')}
          />
        </TabsContent>

        {/* Advances */}
        <TabsContent value="advances">
          <ContractorAdvancesTab
            contractorId={c.id}
            canCreate={hasPermission('contractors:advances:create')}
            canWriteOff={hasPermission('contractors:advances:writeOff')}
            canReverse={hasPermission('contractors:advances:reverse')}
          />
        </TabsContent>

        {/* Ledger */}
        <TabsContent value="ledger">
          <ContractorLedgerTab contractorId={c.id} />
        </TabsContent>

        {/* Expenses */}
        <TabsContent value="expenses">
          <ContractorExpensesTab contractor={c} />
        </TabsContent>

        {/* Timesheets */}
        <TabsContent value="timesheets">
          <ContractorTimesheetsTab contractorId={c.id} />
        </TabsContent>

        {/* Fuel */}
        <TabsContent value="fuel">
          <ContractorFuelTab contractorId={c.id} />
        </TabsContent>

        {/* Machinery */}
        <TabsContent value="machinery">
          <ContractorMachineryTab contractor={c} />
        </TabsContent>

        {/* Financial summary */}
        <TabsContent value="financial">
          <ContractorFinancialTab contractor={c} />
        </TabsContent>

        {/* Compliance */}
        <TabsContent value="compliance">
          <ContractorComplianceTab
            contractorId={c.id}
            status={c.status}
            suspendedReason={c.suspendedReason}
            blacklistedReason={c.blacklistedReason}
            canEdit={hasPermission('contractors:edit')}
            canAuthorize={hasPermission('contractors:authorize')}
            canSuspend={hasPermission('contractors:suspend')}
            onLifecycleChanged={refetch}
          />
        </TabsContent>

        {/* ID documents */}
        <TabsContent value="id">
          <ContractorIdDocumentsTab contractor={c} onChanged={refetch} />
        </TabsContent>
      </Tabs>

      {/* Report PDF date dialog */}
      <Dialog open={reportDialogOpen} onOpenChange={setReportDialogOpen}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>Contractor Report PDF</DialogTitle>
            <DialogDescription>
              Timesheets and fuel usage for {c.contractorName}. Leave the range empty for all time.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1.5">
                <span className="text-xs font-medium text-muted-foreground">From</span>
                <Input type="date" value={reportFrom} onChange={(e) => setReportFrom(e.target.value)} />
              </label>
              <label className="space-y-1.5">
                <span className="text-xs font-medium text-muted-foreground">To</span>
                <Input type="date" value={reportTo} onChange={(e) => setReportTo(e.target.value)} />
              </label>
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setReportDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              className="bg-emerald-600 text-white hover:bg-emerald-700"
              disabled={reportPdf.isGenerating}
              onClick={async () => {
                await reportPdf.download({ dateFrom: reportFrom || undefined, dateTo: reportTo || undefined });
                setReportDialogOpen(false);
              }}
            >
              {reportPdf.isGenerating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
              {reportPdf.isGenerating ? 'Generating…' : 'Download'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
