'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Panel, SectionEmpty } from '@/components/contractor/contractor-ui';
import { IdCaptureDialog } from '@/components/common/id-capture-dialog';
import { useContractorStore } from '@/hooks/use-contractor-store';
import { usePermissions } from '@/hooks/use-permissions';
import { rotateCanvas } from '@/lib/image-utils';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import {
  CreditCard,
  ImageIcon,
  Upload,
  Camera,
  X,
  Loader2,
  RotateCw,
  RotateCcw,
  Download,
  Eye,
} from 'lucide-react';
import type { Contractor } from '@/types/contractor';

type Side = 'front' | 'back';

/**
 * Identity documents: the two ID scans captured on the contractor record.
 * Capture → rotate → upload, mirroring the employee flow but against
 * `/api/contractors/upload`.
 */
export function ContractorIdDocumentsTab({
  contractor,
  onChanged,
}: {
  contractor: Contractor;
  onChanged: () => void;
}) {
  const { canEdit } = usePermissions();
  const editable = canEdit('contractors');
  const updateContractor = useContractorStore((s) => s.updateContractor);

  const [pendingFile, setPendingFile] = React.useState<File | null>(null);
  const [side, setSide] = React.useState<Side>('front');
  const [rotation, setRotation] = React.useState(0);
  const [uploadDialogOpen, setUploadDialogOpen] = React.useState(false);
  const [captureOpen, setCaptureOpen] = React.useState(false);
  const [preview, setPreview] = React.useState<{ src: string; label: string } | null>(null);
  const [busySide, setBusySide] = React.useState<Side | null>(null);
  const [removingSide, setRemovingSide] = React.useState<Side | null>(null);

  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const openDialog = (target: Side) => {
    setSide(target);
    setPendingFile(null);
    setRotation(0);
    setUploadDialogOpen(true);
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPendingFile(file);
    setRotation(0);
    setUploadDialogOpen(true);
  };

  const handleCaptured = (file: File) => {
    setPendingFile(file);
    setRotation(0);
    setCaptureOpen(false);
    setUploadDialogOpen(true);
  };

  const upload = async () => {
    if (!pendingFile || !contractor.id) return;
    setBusySide(side);
    try {
      const rotated = await rotateCanvas(pendingFile, rotation);
      const token = typeof window !== 'undefined' ? localStorage.getItem('auth_token') : null;
      const form = new FormData();
      form.append(side, rotated);
      form.append('contractorId', contractor.id);

      const res = await fetch('/api/contractors/upload', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      const body = await res.json();
      const path = body?.data?.[side];
      if (!body.success || !path) throw new Error(body.error || 'Upload failed');

      await updateContractor(
        contractor.id,
        side === 'front' ? { idImageFront: path } : { idImageBack: path }
      );
      toast.success(`${labelFor(side)} uploaded`);
      setUploadDialogOpen(false);
      setPendingFile(null);
      setRotation(0);
      onChanged();
    } catch (err: any) {
      console.error('ID upload failed:', err);
      toast.error(err?.message ?? 'Failed to upload the ID image');
    } finally {
      setBusySide(null);
    }
  };

  const remove = async (target: Side) => {
    if (!contractor.id) return;
    setRemovingSide(target);
    try {
      await updateContractor(
        contractor.id,
        target === 'front' ? { idImageFront: null } : { idImageBack: null }
      );
      toast.success(`${labelFor(target)} removed`);
      onChanged();
    } catch (err: any) {
      console.error('ID removal failed:', err);
      toast.error(err?.message ?? 'Failed to remove the ID image');
    } finally {
      setRemovingSide(null);
    }
  };

  const download = (src: string, name: string) => {
    const link = document.createElement('a');
    link.href = src;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <Panel
      title="Identity Documents"
      icon={CreditCard}
      description="Front and back of the contractor ID — capture with camera or upload a JPEG/PNG up to 10MB"
    >
      <div className="grid gap-5 md:grid-cols-2">
        {(['front', 'back'] as Side[]).map((s) => {
          const src = s === 'front' ? contractor.idImageFront : contractor.idImageBack;
          const busy = busySide === s;
          return (
            <div key={s} className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium">{labelFor(s)}</p>
                {src && (
                  <Badge
                    variant="outline"
                    className="border-emerald-200 bg-emerald-600/10 text-emerald-700 dark:border-emerald-800 dark:text-emerald-400"
                  >
                    On file
                  </Badge>
                )}
              </div>

              <button
                type="button"
                onClick={() => (src ? setPreview({ src, label: labelFor(s) }) : editable && openDialog(s))}
                className={cn(
                  'flex h-44 w-full items-center justify-center overflow-hidden rounded-lg border transition-colors',
                  src
                    ? 'border-border bg-muted/40 hover:bg-muted/70'
                    : 'border-dashed bg-muted/20 hover:bg-muted/40',
                  !editable && !src && 'cursor-default'
                )}
              >
                {src ? (
                  <img src={src} alt={`${labelFor(s)} scan`} className="h-full w-full object-contain" />
                ) : busy ? (
                  <span className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-6 w-6 animate-spin text-emerald-600" />
                    Uploading…
                  </span>
                ) : (
                  <span className="flex flex-col items-center gap-1.5 text-sm text-muted-foreground">
                    <ImageIcon className="h-7 w-7" />
                    {editable ? `Upload ${s} side` : `No ${s} scan on file`}
                    {editable && <span className="text-xs">Camera or gallery</span>}
                  </span>
                )}
              </button>

              {src && editable && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => openDialog(s)}>
                    <Upload className="mr-2 h-4 w-4" />
                    Replace
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setPreview({ src, label: labelFor(s) })}>
                    <Eye className="mr-2 h-4 w-4" />
                    Preview
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => download(src, `${contractor.contractorName.replace(/\s+/g, '-').toLowerCase()}-${s}.jpg`)}
                  >
                    <Download className="mr-2 h-4 w-4" />
                    Save
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={() => remove(s)}
                    disabled={removingSide === s}
                  >
                    {removingSide === s ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="mr-2 h-4 w-4" />}
                    Remove
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <input ref={fileInputRef} type="file" accept="image/jpeg,image/png" className="hidden" onChange={handleFile} />

      {/* Capture / adjust dialog */}
      <Dialog
        open={uploadDialogOpen}
        onOpenChange={(open) => {
          setUploadDialogOpen(open);
          if (!open) {
            setPendingFile(null);
            setRotation(0);
          }
        }}
      >
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>{`${labelFor(side)} — upload`}</DialogTitle>
            <DialogDescription>
              Take a photo or choose an image, then correct the rotation before saving.
            </DialogDescription>
          </DialogHeader>

          {!pendingFile ? (
            <div className="flex flex-col gap-3 py-2">
              <Button
                className="w-full bg-emerald-600 text-white hover:bg-emerald-700"
                onClick={() => {
                  setUploadDialogOpen(false);
                  setCaptureOpen(true);
                }}
              >
                <Camera className="mr-2 h-4 w-4" />
                Take Photo
              </Button>
              <Button variant="outline" className="w-full" onClick={() => fileInputRef.current?.click()}>
                <ImageIcon className="mr-2 h-4 w-4" />
                Choose from Gallery
              </Button>
              <p className="text-center text-xs text-muted-foreground">JPEG or PNG · max 10MB</p>
            </div>
          ) : (
            <div className="flex flex-col gap-3 py-2">
              <div className="flex h-48 items-center justify-center overflow-hidden rounded-lg border bg-muted">
                <img
                  src={URL.createObjectURL(pendingFile)}
                  alt="Selected ID preview"
                  className="max-h-full max-w-full object-contain transition-transform duration-200"
                  style={{ transform: `rotate(${rotation}deg)` }}
                />
              </div>
              <div className="flex items-center justify-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setRotation((r) => (r - 90 + 360) % 360)}
                  disabled={busySide === side}
                >
                  <RotateCcw className="mr-1 h-4 w-4" />
                  Left
                </Button>
                <span className="w-12 text-center text-xs tabular-nums text-muted-foreground">{rotation}°</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                  disabled={busySide === side}
                >
                  <RotateCw className="mr-1 h-4 w-4" />
                  Right
                </Button>
              </div>
              <button
                type="button"
                className="text-xs text-emerald-600 hover:underline dark:text-emerald-400"
                onClick={() => fileInputRef.current?.click()}
              >
                Choose a different image
              </button>
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setUploadDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={upload}
              disabled={!pendingFile || busySide === side}
              className="bg-emerald-600 text-white hover:bg-emerald-700"
            >
              {busySide === side ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
              Upload
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <IdCaptureDialog
        open={captureOpen}
        onOpenChange={(open) => {
          setCaptureOpen(open);
          if (!open) setUploadDialogOpen(true);
        }}
        onCaptured={handleCaptured}
      />

      {/* Full-size preview */}
      <Dialog open={!!preview} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent className="max-h-[90vh] max-w-[90vw] border-none bg-transparent p-0 shadow-none">
          <DialogHeader>
            <DialogTitle className="sr-only">{preview?.label}</DialogTitle>
            <DialogDescription className="sr-only">{preview?.label} full size</DialogDescription>
          </DialogHeader>
          {preview && (
            <img src={preview.src} alt={preview.label} className="max-h-[80vh] w-full rounded-lg border object-contain" />
          )}
          <DialogFooter className="absolute inset-x-0 bottom-0 justify-end gap-2 bg-background/90 p-4 backdrop-blur">
            <Button variant="outline" size="sm" onClick={() => setPreview(null)}>
              <X className="mr-2 h-4 w-4" />
              Close
            </Button>
            {preview && (
              <Button
                size="sm"
                className="bg-emerald-600 text-white hover:bg-emerald-700"
                onClick={() => download(preview.src, `${preview.label.toLowerCase().replace(/\s+/g, '-')}.jpg`)}
              >
                <Download className="mr-2 h-4 w-4" />
                Download
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {!editable && !contractor.idImageFront && !contractor.idImageBack && (
        <div className="mt-4">
          <SectionEmpty icon={CreditCard} title="Nothing on file" description="Ask an admin to capture the ID scans." />
        </div>
      )}
    </Panel>
  );
}

function labelFor(side: Side): string {
  return side === 'front' ? 'ID Front Side' : 'ID Back Side';
}
