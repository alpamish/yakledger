'use client';

import * as React from 'react';
import { useEffect, useState } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** Receives the trimmed reason when requireReason is set, otherwise undefined. */
  onConfirm: (reason?: string) => void;
  confirmText?: string;
  cancelText?: string;
  variant?: 'default' | 'destructive';
  /**
   * When set, render a required reason textarea above the buttons and pass
   * the trimmed text to onConfirm. Used for reversals/adjustments where the
   * audit trail demands a written justification (replaces window.prompt).
   */
  requireReason?: { placeholder?: string };
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  onConfirm,
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  variant = 'default',
  requireReason,
}: ConfirmDialogProps) {
  const [reason, setReason] = useState('');
  // Reset whenever the dialog (re)opens so a stale reason never persists.
  useEffect(() => { if (open) setReason(''); }, [open]);
  const reasonMissing = !!requireReason && reason.trim().length === 0;

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {requireReason && (
          <div className="space-y-1.5">
            <Label htmlFor="confirm-reason" className="text-xs">
              Reason <span className="text-destructive">*</span>
            </Label>
            <Textarea
              id="confirm-reason"
              rows={2}
              placeholder={requireReason.placeholder ?? 'Required for the audit trail…'}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{cancelText}</AlertDialogCancel>
          <AlertDialogAction
            disabled={reasonMissing}
            onClick={() => onConfirm(requireReason ? reason.trim() : undefined)}
            className={cn(
              variant === 'destructive' &&
                'bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:bg-destructive/60 dark:focus-visible:ring-destructive/40'
            )}
          >
            {confirmText}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
