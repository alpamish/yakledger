'use client';

import * as React from 'react';
import { ClipboardList, Loader2, RefreshCw, Search, X } from 'lucide-react';
import { equipmentIssuesApi, type EquipmentIssue } from '@/services/equipment-issues-api';
import { usePermissions } from '@/hooks/use-permissions';
import { useTranslations } from 'next-intl';

function formatMoney(minor: number): string {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'AFN', maximumFractionDigits: 2 }).format(minor / 100);
}

export function EquipmentIssuesPage() {
  const t = useTranslations('equipmentIssues');
  const { hasPermission } = usePermissions();
  const [items, setItems] = React.useState<EquipmentIssue[]>([]);
  const [from, setFrom] = React.useState('');
  const [to, setTo] = React.useState('');
  const [assetId, setAssetId] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const rows = await equipmentIssuesApi.list({
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(assetId.trim() ? { fixed_asset_id: assetId.trim() } : {}),
        limit: 500,
      });
      setItems(rows);
    } catch {
      setError(true);
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [from, to, assetId]);

  React.useEffect(() => {
    if (hasPermission('inventory:view')) void load();
    else setLoading(false);
  }, [hasPermission, load]);

  if (!hasPermission('inventory:view')) return null;

  const usageLabel = (item: EquipmentIssue) => {
    if (item.usage_reading === null) return t('none');
    const unit = item.usage_kind === 'HOURS' ? t('hours') : item.usage_kind === 'ODOMETER' ? t('odometer') : item.usage_kind === 'CYCLES' ? t('cycles') : '';
    return unit ? `${item.usage_reading} ${unit}` : String(item.usage_reading);
  };
  const settlementLabel = (mode: EquipmentIssue['settlement_mode']) => ({
    PROJECT_COST: t('projectCost'),
    CONTRACTOR_DEDUCTION: t('contractorDeduction'),
    FREE_ISSUE: t('freeIssue'),
  })[mode];

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <ClipboardList className="size-6 text-emerald-600" />{t('title')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-accent disabled:opacity-50">
          <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />{t('refresh')}
        </button>
      </div>

      <form onSubmit={(event) => { event.preventDefault(); void load(); }} className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-2 lg:grid-cols-4">
        <label className="grid gap-1 text-sm"><span className="text-muted-foreground">{t('from')}</span><input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} className="h-9 rounded-md border bg-background px-3" /></label>
        <label className="grid gap-1 text-sm"><span className="text-muted-foreground">{t('to')}</span><input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} className="h-9 rounded-md border bg-background px-3" /></label>
        <label className="grid gap-1 text-sm sm:col-span-2"><span className="text-muted-foreground">{t('assetId')}</span><input value={assetId} onChange={(event) => setAssetId(event.target.value)} placeholder={t('assetPlaceholder')} className="h-9 rounded-md border bg-background px-3" /></label>
        <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4">
          <button type="submit" disabled={loading} className="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"><Search className="size-4" />{t('refresh')}</button>
          <button type="button" onClick={() => { setFrom(''); setTo(''); setAssetId(''); }} className="inline-flex h-9 items-center gap-2 rounded-md border px-3 text-sm hover:bg-accent"><X className="size-4" />{t('clear')}</button>
        </div>
      </form>

      <div className="overflow-hidden rounded-lg border bg-card">
        {loading ? <div className="flex items-center justify-center gap-2 p-12 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{t('loading')}</div>
        : error ? <div role="alert" className="p-8 text-center text-sm text-destructive">{t('loadFailed')}</div>
        : items.length === 0 ? <div className="p-12 text-center text-sm text-muted-foreground">{t('empty')}</div>
        : <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-start text-sm">
          <thead className="bg-muted/60 text-muted-foreground"><tr>
            {[t('date'),t('asset'),t('usage'),t('settlement'),t('recoverable'),t('claim'),t('notes')].map((label) => <th key={label} className="px-4 py-3 text-start font-medium">{label}</th>)}
          </tr></thead>
          <tbody className="divide-y">{items.map((item) => <tr key={item.id} className="align-top hover:bg-muted/30">
            <td className="whitespace-nowrap px-4 py-3 tabular-nums">{item.issue_date}</td>
            <td className="px-4 py-3"><span className="font-mono text-xs">{item.fixed_asset_id}</span></td>
            <td className="px-4 py-3">{usageLabel(item)}{item.usage_delta !== null && <span className="block text-xs text-muted-foreground">Δ {item.usage_delta}</span>}</td>
            <td className="px-4 py-3">{settlementLabel(item.settlement_mode)}</td>
            <td className="whitespace-nowrap px-4 py-3 tabular-nums">{formatMoney(item.recoverable_minor)}</td>
            <td className="px-4 py-3">{item.settled_claim_id ? <span className="text-emerald-700 dark:text-emerald-400">{t('settled')}</span> : t('unsettled')}</td>
            <td className="max-w-xs px-4 py-3 text-muted-foreground">{item.notes || '—'}</td>
          </tr>)}</tbody>
        </table></div>}
      </div>
      <p className="text-xs text-muted-foreground">{items.length} / 500</p>
    </section>
  );
}
