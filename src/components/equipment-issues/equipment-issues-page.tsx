'use client';

import * as React from 'react';
import { ClipboardList, Loader2, RefreshCw, Search, X, Plus, CheckCircle2, Download } from 'lucide-react';
import { equipmentIssuesApi, type EquipmentIssue, type EquipmentAssetOption, type EquipmentStockMoveOption, type EquipmentContractorOption, type EquipmentIssueReportRow, type EquipmentIssueReportTotals, type EquipmentUsageKind, type EquipmentSettlementMode } from '@/services/equipment-issues-api';
import { usePermissions } from '@/hooks/use-permissions';
import { useLocale, useTranslations } from 'next-intl';
import * as XLSX from 'xlsx';
import { buildEquipmentIssueReportCsv, buildEquipmentIssueReportWorkbook, buildEquipmentIssueReportPrintHtml } from '@/lib/equipment-issues-report';

const EQUIPMENT_ISSUE_PAGE_SIZE = 200;

function formatMoney(minor: number): string {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'AFN', maximumFractionDigits: 2 }).format(minor / 100);
}

export function EquipmentIssuesPage() {
  const t = useTranslations('equipmentIssues');
  const locale = useLocale();
  const { hasPermission } = usePermissions();
  const [items, setItems] = React.useState<EquipmentIssue[]>([]);
  const [reportRows, setReportRows] = React.useState<EquipmentIssueReportRow[]>([]);
  const [reportTotals, setReportTotals] = React.useState<EquipmentIssueReportTotals>({ issue_count: 0, issued_cost_minor: 0, project_cost_minor: 0, recoverable_minor: 0, recovered_minor: 0, usage_delta: 0 });
  const [reportTotalCount, setReportTotalCount] = React.useState(0);
  const [reportLoadingMore, setReportLoadingMore] = React.useState(false);
  const [reportLoadMoreError, setReportLoadMoreError] = React.useState(false);
  const [assets, setAssets] = React.useState<EquipmentAssetOption[]>([]);
  const [moves, setMoves] = React.useState<EquipmentStockMoveOption[]>([]);
  const [contractors, setContractors] = React.useState<EquipmentContractorOption[]>([]);
  const [from, setFrom] = React.useState('');
  const [to, setTo] = React.useState('');
  const [assetId, setAssetId] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [loadMoreError, setLoadMoreError] = React.useState(false);
  const [hasMore, setHasMore] = React.useState(false);
  const [optionsLoading, setOptionsLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState(false);
  const [exportError, setExportError] = React.useState(false);
  const [exportLoadError, setExportLoadError] = React.useState(false);
  const [formError, setFormError] = React.useState('');
  const [success, setSuccess] = React.useState(false);
  const [stockMoveId, setStockMoveId] = React.useState('');
  const [fixedAssetId, setFixedAssetId] = React.useState('');
  const [usageKind, setUsageKind] = React.useState<EquipmentUsageKind>('NONE');
  const [usageReading, setUsageReading] = React.useState('');
  const [settlementMode, setSettlementMode] = React.useState<EquipmentSettlementMode>('PROJECT_COST');
  const [contractorId, setContractorId] = React.useState('');
  const [recoverableAfn, setRecoverableAfn] = React.useState('');
  const [notes, setNotes] = React.useState('');

  const load = React.useCallback(async () => {
    setLoading(true); setError(false); setLoadMoreError(false);
    try {
      const filters = {
        ...(from ? { from } : {}), ...(to ? { to } : {}),
        ...(assetId.trim() ? { fixed_asset_id: assetId.trim() } : {}),
        limit: EQUIPMENT_ISSUE_PAGE_SIZE, offset: 0,
      };
      const [rows, totals] = await Promise.all([
        equipmentIssuesApi.list(filters),
        equipmentIssuesApi.report(filters),
      ]);
      setItems(rows);
      setHasMore(rows.length === EQUIPMENT_ISSUE_PAGE_SIZE);
      setReportRows(totals.rows);
      setReportTotals(totals.totals);
      setReportTotalCount(totals.total_count);
      setReportLoadMoreError(false);
    } catch { setError(true); setItems([]); setHasMore(false); setReportRows([]); setReportTotalCount(0); setReportTotals({ issue_count: 0, issued_cost_minor: 0, project_cost_minor: 0, recoverable_minor: 0, recovered_minor: 0, usage_delta: 0 }); }
    finally { setLoading(false); }
  }, [from, to, assetId]);

  const loadMoreReport = React.useCallback(async () => {
    if (loading || reportLoadingMore || reportRows.length >= reportTotalCount) return;
    setReportLoadingMore(true);
    try {
      const page = await equipmentIssuesApi.report({
        ...(from ? { from } : {}), ...(to ? { to } : {}),
        ...(assetId.trim() ? { fixed_asset_id: assetId.trim() } : {}),
        limit: EQUIPMENT_ISSUE_PAGE_SIZE, offset: reportRows.length,
      });
      setReportRows((current) => [...current, ...page.rows]);
      setReportTotals(page.totals);
      setReportTotalCount(page.total_count);
      setReportLoadMoreError(false);
    } catch {
      setReportLoadMoreError(true);
    } finally {
      setReportLoadingMore(false);
    }
  }, [loading, reportLoadingMore, reportRows.length, reportTotalCount, from, to, assetId]);

  const reportFilters = React.useCallback(() => ({
    ...(from ? { from } : {}), ...(to ? { to } : {}),
    ...(assetId.trim() ? { fixed_asset_id: assetId.trim() } : {}),
  }), [from, to, assetId]);

  const fetchCompleteReport = React.useCallback(() => equipmentIssuesApi.reportAll(reportFilters()), [reportFilters]);

  const loadMore = React.useCallback(async () => {
    if (loading || loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const rows = await equipmentIssuesApi.list({
        ...(from ? { from } : {}), ...(to ? { to } : {}),
        ...(assetId.trim() ? { fixed_asset_id: assetId.trim() } : {}),
        limit: EQUIPMENT_ISSUE_PAGE_SIZE, offset: items.length,
      });
      setItems((current) => [...current, ...rows]);
      setHasMore(rows.length === EQUIPMENT_ISSUE_PAGE_SIZE);
      setLoadMoreError(false);
    } catch {
      setLoadMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  }, [loading, loadingMore, hasMore, from, to, assetId, items.length]);

  const loadOptions = React.useCallback(async () => {
    setOptionsLoading(true);
    const results = await Promise.allSettled([
      hasPermission('assets:view') ? equipmentIssuesApi.listAssets() : Promise.resolve([]),
      hasPermission('inventory:view') ? equipmentIssuesApi.listStockMoves({ ...(from ? { from } : {}), ...(to ? { to } : {}), limit: 500 }) : Promise.resolve([]),
      hasPermission('contractors:view') ? equipmentIssuesApi.listContractors() : Promise.resolve([]),
    ]);
    if (results[0].status === 'fulfilled') {
      // The create endpoint accepts ACTIVE assets only; do not offer IN_USE
      // assets that the server will reject.
      const rows = (results[0].value as EquipmentAssetOption[]).filter((a) => a.status === 'ACTIVE');
      setAssets(rows);
      setFixedAssetId((current) => rows.some((a) => a.id === current) ? current : (rows[0]?.id ?? ''));
    } else {
      // Never leave stale identifiers selectable after an options refresh fails.
      setAssets([]);
      setFixedAssetId('');
    }
    if (results[1].status === 'fulfilled') {
      const rows = (results[1].value as EquipmentStockMoveOption[]).filter((m) =>
        m.movement_type === 'ISSUE' && Number(m.quantity) < 0 && m.value_minor < 0 && Boolean(m.journal_id));
      setMoves(rows);
      setStockMoveId((current) => rows.some((m) => m.id === current) ? current : (rows[0]?.id ?? ''));
    } else {
      setMoves([]);
      setStockMoveId('');
    }
    if (results[2].status === 'fulfilled') {
      const rows = (results[2].value as EquipmentContractorOption[]).filter((c) => c.status === 'ACTIVE');
      setContractors(rows);
      setContractorId((current) => rows.some((c) => c.id === current) ? current : '');
    } else {
      setContractors([]);
      setContractorId('');
    }
    setOptionsLoading(false);
  }, [hasPermission, fixedAssetId, stockMoveId, from, to]);

  React.useEffect(() => { if (hasPermission('inventory:view')) void load(); else setLoading(false); }, [hasPermission, load]);
  React.useEffect(() => { if (hasPermission('inventory:view')) void loadOptions(); }, [hasPermission, loadOptions]);

  const report = React.useMemo(() => reportRows.reduce((totals, row) => ({
    totalCost: totals.totalCost + row.issued_cost_minor,
    projectCost: totals.projectCost + row.project_cost_minor,
    contractorRecoverable: totals.contractorRecoverable + row.recoverable_minor,
    settledRecoverable: totals.settledRecoverable + row.recovered_minor,
    grouped: [...totals.grouped, {
      key: [row.fixed_asset_id, row.project_id ?? 'no-project', row.contractor_id ?? 'no-contractor'].join(':'),
      asset: row.asset_no,
      project: row.project_code ? `${row.project_code} — ${row.project_name ?? ''}` : '—',
      contractor: row.contractor_code ? `${row.contractor_code} — ${row.contractor_name ?? ''}` : '—',
      count: row.issue_count,
      cost: row.issued_cost_minor,
      recoverable: row.recoverable_minor,
      usageDelta: Number(row.usage_delta),
    }],
  }), {
    totalCost: 0, projectCost: 0, contractorRecoverable: 0, settledRecoverable: 0,
    grouped: [] as Array<{ key: string; asset: string; project: string; contractor: string; count: number; cost: number; recoverable: number; usageDelta: number }>,
  }), [reportRows]);
  if (!hasPermission('inventory:view')) return null;
  const canCreate = hasPermission('inventory:issue') && hasPermission('assets:view');
  const usageLabel = (item: EquipmentIssue) => {
    if (item.usage_reading === null) return t('none');
    const unit = item.usage_kind === 'HOURS' ? t('hours') : item.usage_kind === 'ODOMETER' ? t('odometer') : item.usage_kind === 'CYCLES' ? t('cycles') : '';
    return unit ? String(item.usage_reading) + ' ' + unit : String(item.usage_reading);
  };
  const settlementLabel = (mode: EquipmentIssue['settlement_mode']) => ({
    PROJECT_COST: t('projectCost'), CONTRACTOR_DEDUCTION: t('contractorDeduction'), FREE_ISSUE: t('freeIssue'),
  })[mode];

  async function exportReportCsv() {
    setExportLoadError(false);
    try {
    const allRows = await fetchCompleteReport();
    const csv = buildEquipmentIssueReportCsv(allRows, {
      asset: t('asset'), project: t('project'), contractor: t('contractor'),
      issueCount: t('issueCount'), issuedCostMinor: t('issuedCostMinor'),
      projectCostMinor: t('projectCostMinor'), recoverableMinor: t('recoverableMinor'),
      recoveredMinor: t('recoveredMinor'), usageDelta: t('usageDelta'),
    });
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `equipment-issues-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setExportError(false);
    } catch { setExportLoadError(true); }
  }

  async function exportReportXlsx() {
    setExportLoadError(false);
    try {
    const allRows = await fetchCompleteReport();
    const workbook = buildEquipmentIssueReportWorkbook(allRows, {
      reportTitle: t('reportTitle'), asset: t('asset'), project: t('project'), contractor: t('contractor'),
      issueCount: t('issueCount'), issuedCostMinor: t('issuedCostMinor'),
      projectCostMinor: t('projectCostMinor'), recoverableMinor: t('recoverableMinor'),
      recoveredMinor: t('recoveredMinor'), usageDelta: t('usageDelta'),
    });
    XLSX.writeFile(workbook, `equipment-issues-${new Date().toISOString().slice(0, 10)}.xlsx`);
    setExportError(false);
    } catch { setExportLoadError(true); }
  }

  async function exportReportPdf() {
    setExportLoadError(false);
    const printWindow = window.open('', '_blank');
    if (!printWindow) { setExportError(true); return; }
    try {
      const allRows = await fetchCompleteReport();
      const html = buildEquipmentIssueReportPrintHtml(allRows, {
        reportTitle: t('reportTitle'), asset: t('asset'), project: t('project'), contractor: t('contractor'),
        issueCount: t('issueCount'), issuedCostMinor: t('issuedCostMinor'),
        projectCostMinor: t('projectCostMinor'), recoverableMinor: t('recoverableMinor'),
        recoveredMinor: t('recoveredMinor'), usageDelta: t('usageDelta'),
      }, locale.toLowerCase().startsWith('fa') ? 'rtl' : 'ltr', locale);
      setExportError(false);
      printWindow.document.open();
      printWindow.document.write(html);
      printWindow.document.close();
      printWindow.focus();
      printWindow.onafterprint = () => printWindow.close();
      printWindow.print();
    } catch {
      printWindow.close();
      setExportLoadError(true);
    }
  }

  async function submitIssue(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setFormError(''); setSuccess(false);
    const amount = Number(recoverableAfn);
    const minor = Number.isFinite(amount) ? Math.round(amount * 100) : 0;
    if (!stockMoveId || !fixedAssetId
      || !moves.some((move) => move.id === stockMoveId)
      || !assets.some((asset) => asset.id === fixedAssetId)) {
      setFormError(t('selectRequired'));
      await loadOptions();
      return;
    }
    if (settlementMode === 'CONTRACTOR_DEDUCTION'
      && (!contractorId || !contractors.some((contractor) => contractor.id === contractorId) || minor <= 0)) {
      setFormError(t('contractorAmountRequired'));
      await loadOptions();
      return;
    }
    if (settlementMode !== 'CONTRACTOR_DEDUCTION' && minor !== 0) { setFormError(t('recoverableOnlyForContractor')); return; }
    if (usageKind !== 'NONE' && (!usageReading.trim() || !Number.isFinite(Number(usageReading)) || Number(usageReading) < 0)) { setFormError(t('usageRequired')); return; }
    setSaving(true);
    try {
      await equipmentIssuesApi.create({
        stock_move_id: stockMoveId, fixed_asset_id: fixedAssetId, usage_kind: usageKind,
        ...(usageKind !== 'NONE' ? { usage_reading: Number(usageReading) } : {}),
        settlement_mode: settlementMode,
        ...(settlementMode === 'CONTRACTOR_DEDUCTION' ? { contractor_id: contractorId, recoverable_minor: minor } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      setSuccess(true); setUsageReading(''); setRecoverableAfn(''); setNotes('');
      await load(); await loadOptions();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : t('createFailed'));
      // A selected movement may have been consumed by another operator after
      // the options were loaded; refresh selectors so stale choices disappear.
      await loadOptions();
    }
    finally { setSaving(false); }
  }

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div><h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight"><ClipboardList className="size-6 text-emerald-600" />{t('title')}</h1><p className="mt-1 text-sm text-muted-foreground">{t('subtitle')}</p></div>
        <button type="button" onClick={() => void load()} disabled={loading || loadingMore || reportLoadingMore} className="inline-flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-accent disabled:opacity-50"><RefreshCw className={loading ? 'size-4 animate-spin' : 'size-4'} />{t('refresh')}</button>
      </div>

      {canCreate && <form onSubmit={submitIssue} className="space-y-4 rounded-lg border bg-card p-4">
        <div className="flex items-center gap-2 font-semibold"><Plus className="size-4" />{t('createTitle')}</div>
        {optionsLoading ? <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{t('loadingOptions')}</div> : <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm"><span>{t('selectAsset')}</span><select required value={fixedAssetId} onChange={(e) => setFixedAssetId(e.target.value)} className="h-10 rounded-md border bg-background px-3"><option value="">{t('chooseAsset')}</option>{assets.map((a) => <option key={a.id} value={a.id}>{a.asset_no} — {a.name}</option>)}</select></label>
            <label className="grid gap-1 text-sm"><span>{t('selectStockMove')}</span><select required value={stockMoveId} onChange={(e) => setStockMoveId(e.target.value)} className="h-10 rounded-md border bg-background px-3"><option value="">{t('chooseStockMove')}</option>{moves.map((m) => <option key={m.id} value={m.id}>{m.move_no} — {m.move_date} — {m.item_id.slice(0, 8)}</option>)}</select></label>
            <label className="grid gap-1 text-sm"><span>{t('usageKind')}</span><select value={usageKind} onChange={(e) => setUsageKind(e.target.value as EquipmentUsageKind)} className="h-10 rounded-md border bg-background px-3"><option value="NONE">{t('none')}</option><option value="HOURS">{t('hours')}</option><option value="ODOMETER">{t('odometer')}</option><option value="CYCLES">{t('cycles')}</option></select></label>
            {usageKind !== 'NONE' && <label className="grid gap-1 text-sm"><span>{t('usageReading')}</span><input type="number" min="0" step="0.01" required value={usageReading} onChange={(e) => setUsageReading(e.target.value)} className="h-10 rounded-md border bg-background px-3" /></label>}
            <label className="grid gap-1 text-sm"><span>{t('settlement')}</span><select value={settlementMode} onChange={(e) => setSettlementMode(e.target.value as EquipmentSettlementMode)} className="h-10 rounded-md border bg-background px-3"><option value="PROJECT_COST">{t('projectCost')}</option><option value="CONTRACTOR_DEDUCTION">{t('contractorDeduction')}</option><option value="FREE_ISSUE">{t('freeIssue')}</option></select></label>
            {settlementMode === 'CONTRACTOR_DEDUCTION' && <>
              <label className="grid gap-1 text-sm"><span>{t('contractor')}</span><select required value={contractorId} onChange={(e) => setContractorId(e.target.value)} className="h-10 rounded-md border bg-background px-3"><option value="">{t('chooseContractor')}</option>{contractors.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}</select></label>
              <label className="grid gap-1 text-sm"><span>{t('recoverableAfn')}</span><input type="number" min="0.01" step="0.01" required value={recoverableAfn} onChange={(e) => setRecoverableAfn(e.target.value)} className="h-10 rounded-md border bg-background px-3" /></label>
            </>}
            <label className="grid gap-1 text-sm sm:col-span-2"><span>{t('notes')}</span><input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} className="h-10 rounded-md border bg-background px-3" /></label>
          </div>
          <p className="text-xs text-muted-foreground">{t('postedMoveHint')}</p>
          {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
          {success && <p role="status" className="flex items-center gap-2 text-sm text-emerald-700"><CheckCircle2 className="size-4" />{t('created')}</p>}
          <button type="submit" disabled={saving || !assets.length || !moves.length || (settlementMode === 'CONTRACTOR_DEDUCTION' && !contractors.length)} className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50">{saving && <Loader2 className="size-4 animate-spin" />}{t('createIssue')}</button>
        </>}
      </form>}

      <form onSubmit={(event) => { event.preventDefault(); void load(); }} className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-2 lg:grid-cols-4">
        <label className="grid gap-1 text-sm"><span className="text-muted-foreground">{t('from')}</span><input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} disabled={loadingMore || reportLoadingMore} className="h-9 rounded-md border bg-background px-3 disabled:opacity-50" /></label>
        <label className="grid gap-1 text-sm"><span className="text-muted-foreground">{t('to')}</span><input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} disabled={loadingMore || reportLoadingMore} className="h-9 rounded-md border bg-background px-3 disabled:opacity-50" /></label>
        <label className="grid gap-1 text-sm sm:col-span-2"><span className="text-muted-foreground">{t('assetId')}</span><input value={assetId} onChange={(event) => setAssetId(event.target.value)} placeholder={t('assetPlaceholder')} disabled={loadingMore || reportLoadingMore} className="h-9 rounded-md border bg-background px-3 disabled:opacity-50" /></label>
        <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4"><button type="submit" disabled={loading || loadingMore || reportLoadingMore} className="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"><Search className="size-4" />{t('refresh')}</button><button type="button" onClick={() => { setFrom(''); setTo(''); setAssetId(''); }} disabled={loadingMore || reportLoadingMore} className="inline-flex h-9 items-center gap-2 rounded-md border px-3 text-sm hover:bg-accent disabled:opacity-50"><X className="size-4" />{t('clear')}</button></div>
      </form>
      <section aria-label={t('reportTitle')} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold">{t('reportTitle')}</h2><div className="flex flex-wrap gap-2"><button type="button" onClick={exportReportCsv} disabled={loading || reportTotalCount === 0} className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-accent disabled:opacity-50"><Download className="size-4" />{t('exportCsv')}</button><button type="button" onClick={exportReportXlsx} disabled={loading || reportTotalCount === 0} className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-accent disabled:opacity-50"><Download className="size-4" />{t('exportXlsx')}</button><button type="button" onClick={exportReportPdf} disabled={loading || reportTotalCount === 0} className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-accent disabled:opacity-50"><Download className="size-4" />{t('exportPdf')}</button></div></div>
        {exportError && <p role="alert" className="text-sm text-destructive">{t('exportPopupBlocked')}</p>}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {[[t('issuedValue'), formatMoney(reportTotals.issued_cost_minor)], [t('projectCost'), formatMoney(reportTotals.project_cost_minor)], [t('recoverableTotal'), formatMoney(reportTotals.recoverable_minor)], [t('recovered'), formatMoney(reportTotals.recovered_minor)]].map(([label, value]) => <div key={label} className="rounded-lg border bg-card p-4"><p className="text-sm text-muted-foreground">{label}</p><p className="mt-1 text-xl font-semibold tabular-nums">{value}</p></div>)}
        </div>
        <div className="overflow-x-auto rounded-lg border bg-card"><table className="w-full min-w-[650px] text-start text-sm"><thead className="bg-muted/60 text-muted-foreground"><tr>{[t('asset'), t('project'), t('contractor'), t('issueCount'), t('issuedValue'), t('recoverableTotal'), t('usageDelta')].map((label) => <th key={label} className="px-4 py-3 text-start font-medium">{label}</th>)}</tr></thead><tbody className="divide-y">{report.grouped.map((row) => <tr key={row.key}><td className="px-4 py-3 font-mono text-xs">{row.asset}</td><td className="px-4 py-3">{row.project}</td><td className="px-4 py-3">{row.contractor}</td><td className="px-4 py-3 tabular-nums">{row.count}</td><td className="px-4 py-3 tabular-nums">{formatMoney(row.cost)}</td><td className="px-4 py-3 tabular-nums">{formatMoney(row.recoverable)}</td><td className="px-4 py-3 tabular-nums">{row.usageDelta.toLocaleString()}</td></tr>)}</tbody></table></div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">{reportRows.length} / {reportTotalCount}</p>
          {reportLoadMoreError && <span role="alert" className="text-xs text-destructive">{t('loadMoreFailed')}</span>}
          {reportRows.length < reportTotalCount && <button type="button" onClick={() => void loadMoreReport()} disabled={reportLoadingMore || loading} className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-accent disabled:opacity-50">
            {reportLoadingMore && <Loader2 className="size-4 animate-spin" />}{t('loadMore')}
          </button>}
        </div>
        <p className="text-xs text-muted-foreground">{t('reportBasis')}</p>
      </section>
      <div className="overflow-hidden rounded-lg border bg-card">
        {loading ? <div className="flex items-center justify-center gap-2 p-12 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{t('loading')}</div>
        : error ? <div role="alert" className="p-8 text-center text-sm text-destructive">{t('loadFailed')}</div>
        : items.length === 0 ? <div className="p-12 text-center text-sm text-muted-foreground">{t('empty')}</div>
        : <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-start text-sm"><thead className="bg-muted/60 text-muted-foreground"><tr>{[t('date'),t('asset'),t('usage'),t('settlement'),t('recoverable'),t('claim'),t('notes')].map((label) => <th key={label} className="px-4 py-3 text-start font-medium">{label}</th>)}</tr></thead><tbody className="divide-y">{items.map((item) => <tr key={item.id} className="align-top hover:bg-muted/30"><td className="whitespace-nowrap px-4 py-3 tabular-nums">{item.issue_date}</td><td className="px-4 py-3"><span className="font-mono text-xs">{assets.find((a) => a.id === item.fixed_asset_id)?.asset_no ?? item.fixed_asset_id}</span></td><td className="px-4 py-3">{usageLabel(item)}{item.usage_delta !== null && <span className="block text-xs text-muted-foreground">Δ {item.usage_delta}</span>}</td><td className="px-4 py-3">{settlementLabel(item.settlement_mode)}</td><td className="whitespace-nowrap px-4 py-3 tabular-nums">{formatMoney(item.recoverable_minor)}</td><td className="px-4 py-3">{item.settled_claim_id ? <span className="text-emerald-700 dark:text-emerald-400">{t('settled')}</span> : t('unsettled')}</td><td className="max-w-xs px-4 py-3 text-muted-foreground">{item.notes || '—'}</td></tr>)}</tbody></table></div>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">{t('showingIssues', { count: items.length })}</p>
        {hasMore && <div className="flex flex-wrap items-center gap-2">
          {loadMoreError && <span role="alert" className="text-xs text-destructive">{t('loadMoreFailed')}</span>}
          <button type="button" onClick={() => void loadMore()} disabled={loadingMore || loading} className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-accent disabled:opacity-50">
            {loadingMore && <Loader2 className="size-4 animate-spin" />}{t('loadMore')}
          </button>
        </div>}
      </div>
    </section>
  );
}
