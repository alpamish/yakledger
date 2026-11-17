'use client';

import * as React from 'react';
import { pdf } from '@react-pdf/renderer';
import { format } from 'date-fns';
import { afn } from '@/lib/money';
import { useContractorStore } from '@/hooks/use-contractor-store';
import { usePermissions } from '@/hooks/use-permissions';
import { SimpleDataTable } from '@/components/common/simple-data-table';
import { Panel, StatTile } from '@/components/contractor/contractor-ui';
import ContractorPDFDocument from '@/components/pdf/contractor-pdf-document';
import ContractorFinancialSummaryPDFDocument from '@/components/pdf/contractor-financial-summary-pdf-document';
import ContractorFinancialSummaryFarsiPDFDocument from '@/components/pdf/contractor-financial-summary-farsi-pdf-document';
import {
  CATEGORY_LABELS as EXP_CATEGORY_LABELS,
  CATEGORY_COLORS as EXP_CATEGORY_COLORS,
} from '@/types/expense';
import type { Category } from '@/types/expense';
import type { Contractor } from '@/types/contractor';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Calculator,
  Calendar,
  Download,
  Fuel,
  Loader2,
  Receipt,
  Timer,
  TrendingDown,
  TrendingUp,
  Truck,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  findRateTier,
  resolveHourlyRate,
  resolveTimesheetHourlyRate,
  computeTimesheetRevenue,
} from '@/lib/contractor-rate';

/**
 * Overview-report PDF (timesheets + fuel with a date window). Reads the
 * lazily-loaded profile data straight from the store so it works even when
 * the user clicks before opening the ops tabs.
 */
export function useContractorReportPdf(contractor: Contractor) {
  const ensureProfileData = useContractorStore((s) => s.ensureProfileData);
  const [isGenerating, setIsGenerating] = React.useState(false);

  const download = React.useCallback(
    async (opts?: { dateFrom?: string; dateTo?: string }) => {
      if (!contractor.id) return;
      setIsGenerating(true);
      try {
        // No-op when already loaded; guards a fast click before lazy fetch.
        await ensureProfileData(contractor.id);
        let ts = useContractorStore.getState().timesheets;
        let fu = useContractorStore.getState().fuelUsages;
        if (opts?.dateFrom) {
          ts = ts.filter((x) => x.date >= opts.dateFrom!);
          fu = fu.filter((x) => x.date >= opts.dateFrom!);
        }
        if (opts?.dateTo) {
          ts = ts.filter((x) => x.date <= opts.dateTo!);
          fu = fu.filter((x) => x.date <= opts.dateTo!);
        }

        const blob = await pdf(
          <ContractorPDFDocument
            contractor={contractor}
            timesheets={ts}
            fuelUsages={fu}
            filters={{ dateFrom: opts?.dateFrom || undefined, dateTo: opts?.dateTo || undefined }}
          />
        ).toBlob();

        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `contractor-report-${contractor.contractorName.replace(/\s+/g, '-').toLowerCase()}-${format(new Date(), 'yyyy-MM-dd')}.pdf`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        toast.success('Contractor report PDF downloaded');
      } catch (err) {
        console.error('Failed to generate PDF:', err);
        toast.error('Failed to generate contractor report PDF');
      } finally {
        setIsGenerating(false);
      }
    },
    [contractor, ensureProfileData]
  );

  return { download, isGenerating };
}

/**
 * Financial summary: hours × effective rate tiers → revenue, minus fuel and
 * expenses paid. All heavy data is the lazily-loaded timesheet/fuel set, so
 * the tab renders a loader until `profileDataLoadedFor` matches.
 */
export function ContractorFinancialTab({ contractor }: { contractor: Contractor }) {
  const { hasPermission } = usePermissions();
  const canPdf = hasPermission('reports:generatePdf');

  const timesheets = useContractorStore((s) => s.timesheets);
  const fuelUsages = useContractorStore((s) => s.fuelUsages);
  const profileDataLoadedFor = useContractorStore((s) => s.profileDataLoadedFor);
  const ensureProfileData = useContractorStore((s) => s.ensureProfileData);

  const [dateFrom, setDateFrom] = React.useState('');
  const [dateTo, setDateTo] = React.useState('');
  const [isEnGenerating, setIsEnGenerating] = React.useState(false);
  const [isFaGenerating, setIsFaGenerating] = React.useState(false);

  React.useEffect(() => {
    void ensureProfileData(contractor.id);
  }, [contractor.id, ensureProfileData]);

  const dataReady = profileDataLoadedFor === contractor.id;

  const machineryList = React.useMemo(() => contractor.machinery ?? [], [contractor.machinery]);
  const allMachineryRates = React.useMemo(() => contractor.machineryRates ?? [], [contractor.machineryRates]);

  const finTs = React.useMemo(
    () =>
      timesheets.filter((ts) => {
        if (dateFrom && ts.date < dateFrom) return false;
        if (dateTo && ts.date > dateTo) return false;
        return true;
      }),
    [timesheets, dateFrom, dateTo]
  );
  const finFuel = React.useMemo(
    () =>
      fuelUsages.filter((fu) => {
        if (dateFrom && fu.date < dateFrom) return false;
        if (dateTo && fu.date > dateTo) return false;
        return true;
      }),
    [fuelUsages, dateFrom, dateTo]
  );

  const finTotalHours = finTs.reduce((sum, ts) => sum + ts.totalHours, 0);
  const finTotalOvertime = finTs.reduce((sum, ts) => sum + ts.overtimeHours, 0);
  const finTotalFuelCost = finFuel.reduce((sum, fu) => sum + fu.totalCost, 0);
  const finTotalFuelQty = finFuel.reduce((sum, fu) => sum + fu.quantity, 0);

  // Expenses: the profile payload carries every brief row, so the date filter
  // applies client-side over that server-provided list (no derived math).
  const allExpenses = React.useMemo(() => (contractor.expensesPaidTo ?? []).filter(Boolean), [contractor.expensesPaidTo]);
  const finExpenses = React.useMemo(
    () =>
      allExpenses.filter((exp) => {
        if (dateFrom && exp.expenseDate < dateFrom) return false;
        if (dateTo && exp.expenseDate > dateTo) return false;
        return true;
      }),
    [allExpenses, dateFrom, dateTo]
  );
  const finTotalExpenses = dateFrom || dateTo ? finExpenses.reduce((s, e) => s + e.amount, 0) : contractor.totalExpensesPaid ?? 0;

  const timesheetRevenue = React.useMemo(
    () =>
      finTs.reduce((sum, ts) => {
        if (!ts.machineryId) return sum;
        const machine = machineryList.find((m) => m.id === ts.machineryId);
        const hourlyRate = resolveTimesheetHourlyRate(ts, allMachineryRates, machine);
        return sum + computeTimesheetRevenue(ts.totalHours, hourlyRate);
      }, 0),
    [finTs, machineryList, allMachineryRates]
  );

  const totalCosts = finTotalFuelCost + finTotalExpenses;
  const netFinancial = timesheetRevenue - totalCosts;
  const isProfitable = netFinancial >= 0;
  const netWithoutFuel = timesheetRevenue - finTotalExpenses;
  const isNetWithoutFuelPositive = netWithoutFuel >= 0;

  // Rate tiers per machine (fallback to the machine's own rates).
  const rateTierRows = React.useMemo(() => {
    const rows: Array<{
      machineryName: string;
      machineryType: string;
      driverName: string;
      plateNumber: string;
      rateName: string;
      hourlyRate: number;
      dailyRate: number;
      monthlyRate: number;
      isDefault: boolean;
    }> = [];
    for (const machine of machineryList) {
      const machineRates = allMachineryRates.filter((r) => r.machineryId === machine.id);
      if (machineRates.length > 0) {
        for (const r of machineRates) {
          rows.push({
            machineryName: machine.machineryName,
            machineryType: machine.machineryType,
            driverName: machine.driverName ?? '',
            plateNumber: machine.plateNumber ?? '',
            rateName: r.rateName,
            hourlyRate: r.hourlyRate,
            dailyRate: r.dailyRate,
            monthlyRate: r.monthlyRate,
            isDefault: r.isDefault,
          });
        }
      } else {
        rows.push({
          machineryName: machine.machineryName,
          machineryType: machine.machineryType,
          driverName: machine.driverName ?? '',
          plateNumber: machine.plateNumber ?? '',
          rateName: 'Base Rate',
          hourlyRate: machine.hourlyRate,
          dailyRate: machine.dailyRate,
          monthlyRate: machine.monthlyRate,
          isDefault: true,
        });
      }
    }
    return rows;
  }, [machineryList, allMachineryRates]);

  // Monthly × plate × rate-tier breakdown with per-month TOTAL rows.
  const monthlyRateEntries = React.useMemo(() => {
    type Entry = { month: string; machineryName: string; plateNumber: string; machineryType: string; rateLabel: string; hours: number; revenue: number; hourlyRate: number; defaultRate: number; isTotal?: boolean };
    const monthMap = new Map<string, Map<string, { hours: number; revenue: number; machineryName: string; plateNumber: string; machineryType: string; rateLabel: string; hourlyRate: number; defaultRate: number }>>();
    for (const ts of finTs) {
      const month = ts.date.substring(0, 7);
      if (!monthMap.has(month)) monthMap.set(month, new Map());
      const rateMap = monthMap.get(month)!;

      const machineryName = ts.machinery?.machineryName ?? machineryList.find((m) => m.id === ts.machineryId)?.machineryName ?? 'Unknown';
      const plateNumber = ts.machinery?.plateNumber ?? machineryList.find((m) => m.id === ts.machineryId)?.plateNumber ?? 'N/A';
      const machineryType = ts.machinery?.machineryType ?? machineryList.find((m) => m.id === ts.machineryId)?.machineryType ?? 'Unknown';

      const machine = machineryList.find((m) => m.id === ts.machineryId);
      const machDefaultRate = allMachineryRates.find((r) => r.machineryId === ts.machineryId && r.isDefault);
      const defaultRateVal = machDefaultRate ? resolveHourlyRate({ rateTier: machDefaultRate, machinery: machine }) : 0;
      const rateTier = findRateTier(ts, allMachineryRates);
      const hourlyRate = resolveHourlyRate({ rateTier, machinery: machine });
      const rateLabel = rateTier ? rateTier.rateName : machineryName === 'Unknown' ? 'Unknown' : `Default (${machineryName})`;

      const key = `${plateNumber}||${machineryType}||${rateLabel}`;
      if (!rateMap.has(key)) {
        rateMap.set(key, { hours: 0, revenue: 0, machineryName, plateNumber, machineryType, rateLabel, hourlyRate, defaultRate: defaultRateVal });
      }
      const entry = rateMap.get(key)!;
      entry.hours += ts.totalHours;
      entry.revenue += computeTimesheetRevenue(ts.totalHours, hourlyRate);
    }

    const entries: Entry[] = [];
    for (const month of Array.from(monthMap.keys()).sort()) {
      const rateMap = monthMap.get(month)!;
      const sortedKeys = Array.from(rateMap.keys()).sort();
      for (const key of sortedKeys) {
        const d = rateMap.get(key)!;
        entries.push({ month, machineryName: d.machineryName, plateNumber: d.plateNumber, machineryType: d.machineryType, rateLabel: d.rateLabel, hours: d.hours, revenue: d.revenue, hourlyRate: d.hourlyRate, defaultRate: d.defaultRate });
      }
      const total = sortedKeys.reduce(
        (acc, key) => {
          const d = rateMap.get(key)!;
          return { hours: acc.hours + d.hours, revenue: acc.revenue + d.revenue };
        },
        { hours: 0, revenue: 0 }
      );
      entries.push({ month, machineryName: '', plateNumber: '', machineryType: '', rateLabel: 'TOTAL', hours: total.hours, revenue: total.revenue, hourlyRate: 0, defaultRate: 0, isTotal: true });
    }
    return entries;
  }, [finTs, allMachineryRates, machineryList]);

  const generateFinancialPdf = async (farsi: boolean) => {
    if (!contractor.id) return;
    const setBusy = farsi ? setIsFaGenerating : setIsEnGenerating;
    setBusy(true);
    try {
      // No-op when already loaded; guards a fast click before lazy fetch.
      await ensureProfileData(contractor.id);
      const blob = await pdf(
        farsi ? (
          <ContractorFinancialSummaryFarsiPDFDocument
            contractorName={contractor.contractorName}
            dateFrom={dateFrom || undefined}
            dateTo={dateTo || undefined}
            totalHours={finTotalHours}
            totalOvertime={finTotalOvertime}
            timesheetRevenue={timesheetRevenue}
            totalExpenses={finTotalExpenses}
            totalFuelCost={finTotalFuelCost}
            totalFuelQty={finTotalFuelQty}
            netFinancial={netFinancial}
            netWithoutFuel={netWithoutFuel}
            rateTierRows={rateTierRows}
            monthlyEntries={monthlyRateEntries}
            expenses={finExpenses}
          />
        ) : (
          <ContractorFinancialSummaryPDFDocument
            contractorName={contractor.contractorName}
            dateFrom={dateFrom || undefined}
            dateTo={dateTo || undefined}
            totalHours={finTotalHours}
            totalOvertime={finTotalOvertime}
            timesheetRevenue={timesheetRevenue}
            totalExpenses={finTotalExpenses}
            totalFuelCost={finTotalFuelCost}
            totalFuelQty={finTotalFuelQty}
            netFinancial={netFinancial}
            netWithoutFuel={netWithoutFuel}
            rateTierRows={rateTierRows}
            monthlyEntries={monthlyRateEntries}
            expenses={finExpenses}
          />
        )
      ).toBlob();

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `financial-summary-${farsi ? 'fa-' : ''}${contractor.contractorName.replace(/\s+/g, '-').toLowerCase()}-${format(new Date(), 'yyyy-MM-dd')}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      toast.success(farsi ? 'خلاصه مالی (فارسی) دانلود شد' : 'Financial summary PDF downloaded');
    } catch (err) {
      console.error('Failed to generate financial summary PDF:', err);
      toast.error('Failed to generate financial summary PDF');
    } finally {
      setBusy(false);
    }
  };

  if (!dataReady) {
    return (
      <div className="flex h-40 items-center justify-center gap-2 rounded-xl border bg-card text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading financial data...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Date window + exports */}
      <div className="flex flex-wrap items-center gap-2">
        <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="h-8 w-[140px] text-xs" />
        <span className="text-xs text-muted-foreground">to</span>
        <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="h-8 w-[140px] text-xs" />
        {(dateFrom || dateTo) && (
          <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => { setDateFrom(''); setDateTo(''); }}>
            Clear
          </Button>
        )}
        <span className="text-xs text-muted-foreground">
          {finTs.length} timesheet(s), {finFuel.length} fuel record(s)
        </span>
        {canPdf && (
          <div className="ml-auto flex items-center gap-2">
            <Button variant="outline" size="sm" className="h-8" onClick={() => void generateFinancialPdf(false)} disabled={isEnGenerating}>
              {isEnGenerating ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1 h-3.5 w-3.5" />}
              {isEnGenerating ? 'Generating...' : 'Download PDF'}
            </Button>
            <Button variant="outline" size="sm" className="h-8" onClick={() => void generateFinancialPdf(true)} disabled={isFaGenerating}>
              {isFaGenerating ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1 h-3.5 w-3.5" />}
              {isFaGenerating ? 'در حال تولید...' : 'دانلود PDF (فارسی)'}
            </Button>
          </div>
        )}
      </div>

      {/* KPI grid */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        <StatTile
          label="Total Work Hours"
          value={`${finTotalHours.toFixed(2)} hrs`}
          icon={Timer}
          tone="sky"
          hint={finTotalOvertime > 0 ? `${finTotalOvertime.toFixed(2)} OT hrs` : undefined}
        />
        <StatTile
          label="Estimated Revenue"
          value={afn(timesheetRevenue, { decimals: 2 })}
          icon={TrendingUp}
          hint={`Based on ${finTotalHours.toFixed(1)} hrs × effective hourly rates`}
        />
        <StatTile
          label="Total Expenses Paid"
          value={afn(finTotalExpenses, { decimals: 2 })}
          icon={Receipt}
          tone="rose"
          hint={`${contractor._count?.expensesPaidTo ?? finExpenses.length} expense(s)`}
        />
        <StatTile
          label="Total Fuel Cost"
          value={afn(finTotalFuelCost, { decimals: 2 })}
          icon={Fuel}
          tone="amber"
          hint={`${finTotalFuelQty.toFixed(2)} L total`}
        />
        <StatTile
          label="Net (Revenue − All Costs)"
          value={afn(Math.abs(netFinancial), { decimals: 2 })}
          icon={isProfitable ? TrendingUp : TrendingDown}
          tone={isProfitable ? 'emerald' : 'rose'}
          hint={`${isProfitable ? 'Surplus' : 'Deficit'} (incl. fuel)`}
        />
        <StatTile
          label="Net (Revenue − Expenses)"
          value={afn(Math.abs(netWithoutFuel), { decimals: 2 })}
          icon={isNetWithoutFuelPositive ? TrendingUp : TrendingDown}
          tone={isNetWithoutFuelPositive ? 'emerald' : 'rose'}
          hint={`${isNetWithoutFuelPositive ? 'Surplus' : 'Deficit'} (excl. fuel)`}
        />
      </div>

      {/* Rate tiers */}
      {rateTierRows.length > 0 && (
        <Panel title="Rate Tiers Overview" icon={Truck} description="Rate tiers per machine with hourly, daily, and monthly rates" bodyClassName="p-0">
          <div className="overflow-x-auto">
            <Table className="min-w-[560px]">
              <TableHeader className="bg-muted/40">
                <TableRow className="hover:bg-transparent">
                  <TableHead>Machine</TableHead>
                  <TableHead>Rate Tier</TableHead>
                  <TableHead className="text-right">Hourly</TableHead>
                  <TableHead className="text-right">Daily</TableHead>
                  <TableHead className="text-right">Monthly</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rateTierRows.map((r, i) => (
                  <TableRow key={i}>
                    <TableCell className="font-medium">{r.machineryName}</TableCell>
                    <TableCell>
                      <span className="text-xs">
                        {r.rateName}
                        {r.isDefault && (
                          <span className="ml-1 text-amber-500" title="Default">
                            ★
                          </span>
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{afn(r.hourlyRate, { decimals: 2 })}</TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{afn(r.dailyRate, { decimals: 2 })}</TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{afn(r.monthlyRate, { decimals: 2 })}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Panel>
      )}

      {/* Monthly breakdown */}
      {monthlyRateEntries.length > 0 && (
        <Panel title="Monthly Breakdown" icon={Calendar} description="Hours, revenue, and rates by month, machinery, and rate tier" bodyClassName="p-0">
          <div className="overflow-x-auto">
            <Table className="min-w-[860px]">
              <TableHeader className="bg-muted/40">
                <TableRow className="hover:bg-transparent">
                  <TableHead>Month</TableHead>
                  <TableHead>Machinery</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Rate Tier</TableHead>
                  <TableHead className="text-right">Hours</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                  <TableHead className="text-right">Selected Rate</TableHead>
                  <TableHead className="text-right">Default Rate</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(() => {
                  let lastMonth = '';
                  return monthlyRateEntries.map((r, i) => {
                    const showMonth = r.month !== lastMonth;
                    lastMonth = r.month;
                    const monthLabel = showMonth ? format(new Date(r.month + '-01'), 'MMM yyyy') : '';
                    return (
                      <TableRow key={i} className={r.isTotal ? 'bg-emerald-50 dark:bg-emerald-950/20' : ''}>
                        <TableCell className={r.isTotal ? 'font-bold' : 'font-medium'}>{monthLabel}</TableCell>
                        <TableCell className={r.isTotal ? 'font-bold' : ''}>{r.isTotal ? '' : `${r.machineryName} (${r.plateNumber})`}</TableCell>
                        <TableCell className={r.isTotal ? 'font-bold' : ''}>{r.isTotal ? '' : r.machineryType}</TableCell>
                        <TableCell className={r.isTotal ? 'font-bold' : ''}>{r.rateLabel}</TableCell>
                        <TableCell className={`text-right font-mono tabular-nums ${r.isTotal ? 'font-bold' : ''}`}>{r.hours.toFixed(1)}</TableCell>
                        <TableCell className={`text-right font-mono tabular-nums ${r.isTotal ? 'font-bold' : ''}`}>{afn(r.revenue, { decimals: 2 })}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{r.isTotal ? '' : afn(r.hourlyRate, { decimals: 2 })}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                          {r.isTotal ? '' : r.defaultRate > 0 ? afn(r.defaultRate, { decimals: 2 }) : '—'}
                        </TableCell>
                      </TableRow>
                    );
                  });
                })()}
              </TableBody>
            </Table>
          </div>
        </Panel>
      )}

      {/* Expenses detail */}
      {finExpenses.length > 0 && (
        <Panel title="Expenses" icon={Receipt} description="Filtered expense records" bodyClassName="p-0">
          <SimpleDataTable
            columns={[
              { key: 'title', header: 'Title', className: 'font-medium max-w-[150px] truncate', render: (exp: any) => exp.title },
              {
                key: 'notes',
                header: 'Notes',
                className: 'max-w-[150px] truncate whitespace-pre-wrap text-xs text-muted-foreground',
                render: (exp: any) => exp.notes ?? '—',
              },
              {
                key: 'category',
                header: 'Category',
                render: (exp: any) => {
                  const catColor = EXP_CATEGORY_COLORS[exp.category as Category] ?? '#78716c';
                  return (
                    <Badge variant="outline" className="border-0 px-1.5 py-0 text-[10px]" style={{ backgroundColor: `${catColor}18`, color: catColor }}>
                      {EXP_CATEGORY_LABELS[exp.category as Category] ?? exp.category}
                    </Badge>
                  );
                },
              },
              { key: 'amount', header: 'Amount', className: 'text-right font-mono tabular-nums', render: (exp: any) => afn(exp.amount, { decimals: 2 }) },
              {
                key: 'date',
                header: 'Date',
                className: 'text-muted-foreground',
                render: (exp: any) => format(new Date(exp.expenseDate), 'MMM dd, yyyy'),
              },
              { key: 'method', header: 'Payment Method', className: 'text-muted-foreground', render: (exp: any) => exp.paymentMethod ?? '—' },
            ]}
            rows={finExpenses}
            rowKey={(exp: any) => exp.id}
            emptyTitle="No expenses"
            emptyIcon={Receipt}
          />
        </Panel>
      )}

      {finTs.length === 0 && finFuel.length === 0 && (
        <div className="rounded-xl border bg-card">
          <div className="py-12 text-center">
            <Calculator className="mx-auto mb-3 h-10 w-10 text-muted-foreground/40" />
            <p className="text-sm text-muted-foreground">
              {dateFrom || dateTo
                ? 'No financial data matches the selected date range'
                : 'No financial data recorded for this contractor'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
