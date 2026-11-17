'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useContractorStore } from '@/hooks/use-contractor-store';
import { ContractorDashboard } from '@/components/contractor/contractor-dashboard';
import { ContractorTable } from '@/components/contractor/contractor-table';
import { ContractorForm } from '@/components/contractor/contractor-form';
import { ContractorProfileView } from '@/components/contractor/contractor-profile-view';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { Contractor } from '@/types/contractor';
import {
  Plus,
  HardHat,
  LayoutDashboard,
  List,
  ChevronRight,
} from 'lucide-react';
import { toast } from 'sonner';
import { usePermissions } from '@/hooks/use-permissions';

type ContractorView = 'dashboard' | 'list';

const VIEWS: { value: ContractorView; label: string; icon: typeof List }[] = [
  { value: 'dashboard', label: 'Overview', icon: LayoutDashboard },
  { value: 'list', label: 'Contractors', icon: List },
];

export function ContractorPage() {
  const { canView, canCreate, canEdit, canDelete } = usePermissions();

  const openForm = useContractorStore((s) => s.openForm);
  const deleteContractor = useContractorStore((s) => s.deleteContractor);
  const bulkAction = useContractorStore((s) => s.bulkAction);
  const selectedContractorIds = useContractorStore((s) => s.selectedContractorIds);
  const selectedContractor = useContractorStore((s) => s.selectedContractor);
  const fetchContractorProfile = useContractorStore((s) => s.fetchContractorProfile);
  const clearSelectedContractor = useContractorStore((s) => s.clearSelectedContractor);

  const [view, setView] = useState<ContractorView>('dashboard');
  // Where to return when the profile is closed (also used by browser Back).
  const returnView = useRef<ContractorView>('list');
  // Keeps the header subtitle stable while content swaps in.
  const totalContractors = useContractorStore((s) => s.pagination.total);

  // Delete confirmation state
  const [deleteConfirm, setDeleteConfirm] = useState<{
    open: boolean;
    contractor: Contractor | null;
  }>({ open: false, contractor: null });

  // Bulk action confirmation state
  const [bulkConfirm, setBulkConfirm] = useState<{
    open: boolean;
    action: 'delete' | 'activate' | 'suspend';
  }>({ open: false, action: 'delete' });

  // Keyboard shortcut: Alt+N to open Add Contractor form
  useEffect(() => {
    if (!canCreate('contractors')) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key === 'n') {
        const target = e.target as HTMLElement;
        if (
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable
        )
          return;
        e.preventDefault();
        openForm();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [openForm, canCreate]);

  const profileActive = !!selectedContractor;
  // True while a row click / quick-search is still resolving the full
  // profile (a partial record arrives first from quick-search).
  const profileLoading = !selectedContractor || !selectedContractor.createdAt;

  const handleViewProfile = useCallback(
    (contractor: Contractor) => {
      returnView.current = view;
      void fetchContractorProfile(contractor.id);
    },
    [fetchContractorProfile, view]
  );

  const handleBackFromProfile = useCallback(() => {
    clearSelectedContractor();
    setView(returnView.current);
  }, [clearSelectedContractor]);

  // Browser back closes the profile instead of leaving the module.
  useEffect(() => {
    if (!profileActive) return;
    const onPop = () => {
      clearSelectedContractor();
      setView(returnView.current);
    };
    window.history.pushState({ contractorProfile: true }, '');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [profileActive, clearSelectedContractor]);

  const handleChangeView = useCallback(
    (next: ContractorView) => {
      returnView.current = next;
      setView(next);
      if (profileActive) clearSelectedContractor();
    },
    [clearSelectedContractor, profileActive]
  );

  const handleEdit = useCallback(
    (contractor: Contractor) => {
      if (!canEdit('contractors')) return;
      openForm(contractor);
    },
    [openForm, canEdit]
  );

  const handleDelete = useCallback(
    (contractor: Contractor) => {
      if (!canDelete('contractors')) return;
      setDeleteConfirm({ open: true, contractor });
    },
    [canDelete]
  );

  const handleDeleteConfirm = useCallback(async () => {
    if (deleteConfirm.contractor) {
      await deleteContractor(deleteConfirm.contractor.id);
    }
    setDeleteConfirm({ open: false, contractor: null });
  }, [deleteConfirm.contractor, deleteContractor]);

  const handleBulkAction = useCallback((action: 'delete' | 'activate' | 'suspend') => {
    setBulkConfirm({ open: true, action });
  }, []);

  const handleBulkConfirm = useCallback(async () => {
    await bulkAction(bulkConfirm.action);
    setBulkConfirm({ open: false, action: 'delete' });
    toast.success(`Bulk ${bulkConfirm.action} completed successfully`);
  }, [bulkAction, bulkConfirm.action]);

  // Permission gate stays after every hook so the hook order never changes.
  if (!canView('contractors')) return null;

  if (profileActive) {
    return (
      <div className="space-y-4">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-sm">
          <button
            type="button"
            onClick={handleBackFromProfile}
            className="flex items-center gap-1.5 rounded-md px-1.5 py-1 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <HardHat className="h-3.5 w-3.5" />
            Contractors
          </button>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/50" />
          <span className="truncate font-medium text-foreground">
            {selectedContractor?.contractorName ?? (profileLoading ? 'Loading…' : 'Profile')}
          </span>
        </nav>

        {profileLoading && !selectedContractor ? (
          <SkeletonScreen />
        ) : (
          <ContractorProfileView
            contractor={selectedContractor}
            onBack={handleBackFromProfile}
          />
        )}

        <ContractorForm />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <HardHat className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
            Contractors
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {totalContractors > 0
              ? `${totalContractors} contractor record${totalContractors === 1 ? '' : 's'} — contracts, claims, payments and machinery`
              : 'Manage contractors, timesheets, fuel usage, and machinery'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-lg border bg-card p-1 shadow-sm">
            {VIEWS.map(({ value, label, icon: Icon }) => (
              <button
                key={value}
                type="button"
                onClick={() => handleChangeView(value)}
                aria-pressed={view === value}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                  view === value
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
          </div>

          {canCreate('contractors') && (
            <Button
              onClick={() => openForm()}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <Plus className="mr-2 h-4 w-4" />
              Add Contractor
            </Button>
          )}
        </div>
      </div>

      {view === 'dashboard' && <ContractorDashboard onViewProfile={handleViewProfile} />}

      {view === 'list' && (
        <ContractorTable
          onEdit={handleEdit}
          onDelete={handleDelete}
          onViewProfile={handleViewProfile}
          onBulkAction={handleBulkAction}
        />
      )}

      {/* Contractor Form Dialog */}
      <ContractorForm />

      {/* Single Delete Confirmation */}
      <ConfirmDialog
        open={deleteConfirm.open}
        onOpenChange={(open) => setDeleteConfirm({ open, contractor: open ? deleteConfirm.contractor : null })}
        title="Delete Contractor"
        description={
          deleteConfirm.contractor
            ? `Are you sure you want to delete "${deleteConfirm.contractor.contractorName}"? This action cannot be undone.`
            : 'Are you sure you want to delete this contractor?'
        }
        onConfirm={handleDeleteConfirm}
        confirmText="Delete"
        variant="destructive"
      />

      {/* Bulk Action Confirmation */}
      <ConfirmDialog
        open={bulkConfirm.open}
        onOpenChange={(open) => setBulkConfirm({ open, action: bulkConfirm.action })}
        title={
          bulkConfirm.action === 'delete'
            ? 'Delete Selected Contractors'
            : bulkConfirm.action === 'activate'
            ? 'Activate Selected Contractors'
            : 'Suspend Selected Contractors'
        }
        description={
          bulkConfirm.action === 'delete'
            ? `Are you sure you want to delete ${selectedContractorIds.size} selected contractor${selectedContractorIds.size > 1 ? 's' : ''}? This action cannot be undone.`
            : `Are you sure you want to ${bulkConfirm.action} ${selectedContractorIds.size} selected contractor${selectedContractorIds.size > 1 ? 's' : ''}?`
        }
        onConfirm={handleBulkConfirm}
        confirmText={bulkConfirm.action === 'delete' ? 'Delete All' : bulkConfirm.action === 'activate' ? 'Activate' : 'Suspend'}
        variant={bulkConfirm.action === 'delete' ? 'destructive' : 'default'}
      />
    </div>
  );
}

function SkeletonScreen() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-28 w-full rounded-xl" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-24 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>
  );
}
