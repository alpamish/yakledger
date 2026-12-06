"use client";

// Financial report for a single machine: date range → server-aggregated
// payload → PDF preview with Print / Download. All money math happens in
// GET /api/machinery/[id]/financial-report; this component only renders it.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pdf } from "@react-pdf/renderer";
import { format } from "date-fns";
import { Calendar, Download, FileText, Loader2, Printer, X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePermissions } from "@/hooks/use-permissions";
import { machineryApi } from "@/services/contractor-api";
import { settingsApi } from "@/services/settings-api";
import type { Machinery } from "@/types/contractor";
import MachineryFinancialReportPDFDocument from "@/components/pdf/machinery-financial-report-pdf-document";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  machinery: Machinery | null;
}

export function MachineryFinancialReportDialog({ open, onOpenChange, machinery }: Props) {
  const { hasPermission } = usePermissions();
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [companyName, setCompanyName] = useState("YakhshiLedger");
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prevUrlRef = useRef<string | null>(null);

  const revokePrev = useCallback(() => {
    if (prevUrlRef.current) {
      URL.revokeObjectURL(prevUrlRef.current);
      prevUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    settingsApi
      .get()
      .then((res) => {
        if (res.data?.companyName) setCompanyName(res.data.companyName);
      })
      .catch(() => {});
  }, []);

  // Reset the preview whenever the modal closes so a reopened dialog never
  // shows a stale machine's report.
  useEffect(() => {
    if (!open) {
      revokePrev();
      setPdfUrl(null);
      setError(null);
    }
  }, [open, revokePrev]);

  const handleGenerate = useCallback(async () => {
    if (!machinery) return;
    setIsGenerating(true);
    setError(null);
    try {
      const res = await machineryApi.getFinancialReport(machinery.id, {
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
      });
      if (!res.success || !res.data) throw new Error(res.error ?? "Failed to load report");
      const report = res.data;

      const blob = await pdf(
        <MachineryFinancialReportPDFDocument report={report} companyName={companyName} />
      ).toBlob();

      revokePrev();
      const url = URL.createObjectURL(blob);
      prevUrlRef.current = url;
      setPdfUrl(url);
    } catch (err) {
      console.error("Failed to generate machinery financial report:", err);
      setError(err instanceof Error ? err.message : "Failed to generate the report.");
    } finally {
      setIsGenerating(false);
    }
  }, [machinery, dateFrom, dateTo, companyName, revokePrev]);

  // Generate automatically when the dialog opens with a machine selected.
  useEffect(() => {
    if (open && machinery) void handleGenerate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, machinery]);

  useEffect(() => revokePrev, [revokePrev]);

  const filename = useMemo(
    () =>
      `machinery-financial-report-${
        machinery?.machineryName.replace(/\s+/g, "-").toLowerCase() ?? "machine"
      }-${format(new Date(), "yyyy-MM-dd")}.pdf`,
    [machinery]
  );

  const handleDownload = useCallback(() => {
    if (!pdfUrl) return;
    const link = document.createElement("a");
    link.href = pdfUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, [pdfUrl, filename]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="size-5 text-emerald-600" />
            Financial Report — {machinery?.machineryName ?? "Machinery"}
          </DialogTitle>
          <DialogDescription>
            Monthly work revenue, timesheet records, and fuel cost for this machine.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="mfr-date-from" className="text-xs">
              From
            </Label>
            <Input
              id="mfr-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="h-8 w-40"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="mfr-date-to" className="text-xs">
              To
            </Label>
            <Input
              id="mfr-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="h-8 w-40"
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleGenerate()}
            disabled={isGenerating || !machinery}
          >
            {isGenerating ? (
              <Loader2 className="size-4 animate-spin mr-1.5" />
            ) : (
              <Calendar className="size-4 mr-1.5" />
            )}
            {isGenerating ? "Generating..." : "Apply"}
          </Button>
          <span className="text-xs text-muted-foreground pb-2">
            Leave dates empty for all time.
          </span>
        </div>

        <div className="flex-1 min-h-0 border rounded-md overflow-hidden bg-muted/30">
          {isGenerating && (
            <div className="flex flex-col items-center justify-center h-80 gap-3">
              <Loader2 className="size-8 animate-spin text-emerald-600" />
              <p className="text-sm text-muted-foreground">Generating report...</p>
            </div>
          )}

          {!isGenerating && error && (
            <div className="flex flex-col items-center justify-center h-80 gap-3">
              <p className="text-sm text-destructive">{error}</p>
            </div>
          )}

          {!isGenerating && !error && pdfUrl && (
            <iframe
              src={pdfUrl}
              className="w-full h-[60vh] border-0"
              title="Machinery Financial Report Preview"
            />
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <div className="flex w-full items-center justify-between gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="size-4 mr-1.5" />
              Close
            </Button>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  if (!pdfUrl) return;
                  const frame = window.open(pdfUrl, "_blank");
                  if (frame) frame.print();
                }}
                disabled={!pdfUrl || isGenerating}
              >
                <Printer className="size-4 mr-1.5" />
                Print
              </Button>
              {hasPermission("reports:generatePdf") && (
                <Button
                  size="sm"
                  onClick={handleDownload}
                  disabled={!pdfUrl || isGenerating}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  {isGenerating ? (
                    <Loader2 className="size-4 animate-spin mr-1.5" />
                  ) : (
                    <Download className="size-4 mr-1.5" />
                  )}
                  Download PDF
                </Button>
              )}
            </div>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
