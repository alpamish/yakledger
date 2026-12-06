"use client";

// Read-only timesheet history for one machine (View Machinery modal).
// Lists the machine's Timesheet records newest-first with hours, rate tier,
// and approval status; creation stays in the Timesheet flow on the
// Timesheets page.
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/common/loading-spinner";
import { timesheetsApi } from "@/services/contractor-api";
import type { Machinery, Timesheet } from "@/types/contractor";
import { CalendarClock, ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";

const PAGE_SIZE = 20;

function formatDate(value?: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

const STATUS_STYLES: Record<string, string> = {
  APPROVED: "bg-emerald-500",
  PENDING: "bg-amber-500",
  REJECTED: "bg-rose-500",
};

interface Props {
  machinery: Machinery;
}

export function TimesheetsTab({ machinery }: Props) {
  const [rows, setRows] = useState<Timesheet[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const res = await timesheetsApi.getAll({
        machineryId: machinery.id,
        page,
        pageSize: PAGE_SIZE,
        sortBy: "date",
        sortOrder: "desc",
      });
      if (res.success && res.data) {
        setRows(res.data.data);
        setTotal(res.data.total);
      } else {
        toast.error(res.error ?? "Failed to load timesheets");
      }
    } catch {
      toast.error("Failed to load timesheets");
    } finally {
      setLoading(false);
    }
  }, [machinery.id, page]);

  useEffect(() => {
    load();
  }, [load]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageHours = rows.reduce((s, t) => s + (t.totalHours || 0), 0);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between flex-wrap gap-2">
        <CardTitle className="text-base flex items-center gap-2">
          <CalendarClock className="size-4" />
          Timesheets
        </CardTitle>
        <span className="text-xs text-muted-foreground">
          {total} record{total === 1 ? "" : "s"} · this page {pageHours.toFixed(1)}h
        </span>
      </CardHeader>
      <CardContent className="space-y-3">
        {loading ? (
          <div className="flex justify-center py-6">
            <LoadingSpinner />
          </div>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4">
            No timesheets recorded for this machinery yet.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/40 text-left text-xs uppercase text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Date</th>
                  <th className="px-3 py-2 font-medium">Operator</th>
                  <th className="px-3 py-2 font-medium">Work Site</th>
                  <th className="px-3 py-2 font-medium text-right">Hours</th>
                  <th className="px-3 py-2 font-medium text-right">OT</th>
                  <th className="px-3 py-2 font-medium">Rate Tier</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((ts) => {
                  const status = ts.approvalStatus ?? "PENDING";
                  return (
                    <tr key={ts.id} className="border-b last:border-0 hover:bg-muted/50">
                      <td className="px-3 py-2 whitespace-nowrap">{formatDate(ts.date)}</td>
                      <td className="px-3 py-2">{ts.operatorName || "—"}</td>
                      <td className="px-3 py-2 max-w-[180px] truncate">
                        {ts.workSite || "—"}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {(ts.totalHours || 0).toFixed(1)}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {(ts.overtimeHours || 0).toFixed(1)}
                      </td>
                      <td className="px-3 py-2">
                        {ts.rateLabel || ts.machineryRate?.rateName || "Default"}
                      </td>
                      <td className="px-3 py-2">
                        <Badge
                          className={`text-white border-0 text-xs ${
                            STATUS_STYLES[status] ?? "bg-slate-500"
                          }`}
                        >
                          {status}
                        </Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-between pt-2">
            <Button
              size="sm"
              variant="outline"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              <ChevronLeft className="size-4 mr-1" />
              Previous
            </Button>
            <span className="text-xs text-muted-foreground">
              Page {page} of {totalPages}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
              <ChevronRight className="size-4 ml-1" />
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
