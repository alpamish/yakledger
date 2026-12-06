"use client";

// Claims tab (Phase 4): build claims from approved timesheets, manage
// deductions, and drive the submit → verify → finance → approve workflow.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { LoadingSpinner } from "@/components/common/loading-spinner";
import { contractorFinancialsApi } from "@/services/contractor-financials-api";
import { contractsApi } from "@/services/contract-api";
import { timesheetsApi } from "@/services/contractor-api";
import {
  CLAIM_STATUS_LABELS,
  CLAIM_STATUS_COLORS,
  CLAIM_DEDUCTION_TYPES,
  CLAIM_DEDUCTION_TYPE_LABELS,
  type ClaimDeductionType,
  type ClaimStatus,
  type ContractorClaim,
  type ClaimDeduction,
} from "@/types/contractor-financials";
import type { Timesheet as ClaimTimesheet } from "@/types/contractor";
import {
  getContractTypeMeta,
  CONTRACT_TYPE_LABELS,
  PAYMENT_CYCLE_LABELS,
  type ContractorContract,
  type ContractScheduleItem,
} from "@/types/contract";
import { machinerySuppliesApi, type SupplySettlement } from "@/services/inventory-api";
import { fromMinor } from "@/lib/money";
import { format } from "date-fns";
import { toast } from "sonner";

const fmtMoney = (n: number) =>
  new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(n);

const round2 = (n: number) => Math.round(n * 100) / 100;

interface Props {
  contractorId: string;
  canCreate: boolean;
  canEdit: boolean;
  canApprove: boolean;
  canApplySettlement: boolean;
}

function StatusBadge({ status }: { status: string }) {
  const color = CLAIM_STATUS_COLORS[status as ClaimStatus] ?? "#94a3b8";
  const label = CLAIM_STATUS_LABELS[status as ClaimStatus] ?? status;
  return (
    <Badge variant="outline" style={{ color, borderColor: color }}>
      {label}
    </Badge>
  );
}

export function ContractorClaimsTab({ contractorId, canCreate, canEdit, canApprove, canApplySettlement }: Props) {
  const [claims, setClaims] = useState<ContractorClaim[]>([]);
  const [loading, setLoading] = useState(true);

  // Builder state
  const [builderOpen, setBuilderOpen] = useState(false);
  const [contracts, setContracts] = useState<ContractorContract[]>([]);
  const [buildContractId, setBuildContractId] = useState<string>("");
  const [periodStart, setPeriodStart] = useState<string>("");
  const [periodEnd, setPeriodEnd] = useState<string>("");
  const [buildTimesheets, setBuildTimesheets] = useState<ClaimTimesheet[]>([]);
  const [selectedTs, setSelectedTs] = useState<Set<string>>(new Set());
  const [buildLoading, setBuildLoading] = useState(false);
  const [creating, setCreating] = useState(false);

  // Manual/unit billing (construction works, materials, scheduled periods).
  const [buildMode, setBuildMode] = useState<"TIMESHEET" | "MANUAL">("TIMESHEET");
  const emptyLine = { description: "", quantity: "", unitLabel: "", unitPrice: "", amount: "" };
  const [buildLines, setBuildLines] = useState<Array<typeof emptyLine>>([]);
  const [buildSchedule, setBuildSchedule] = useState<ContractScheduleItem[]>([]);
  const [selectedPeriods, setSelectedPeriods] = useState<Set<string>>(new Set());

  // Detail state
  const [detail, setDetail] = useState<ContractorClaim | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Deduction form
  const [dedType, setDedType] = useState<ClaimDeductionType>("FUEL");
  const [dedDescription, setDedDescription] = useState("");
  const [dedAmount, setDedAmount] = useState<string>("");

  // Supply-deduction picker (Phase 3)
  const [supplySettlements, setSupplySettlements] = useState<SupplySettlement[]>([]);
  const [selectedSupply, setSelectedSupply] = useState<string>("");
  const [applyingSupply, setApplyingSupply] = useState(false);

  // ── Claim builder ─────────────────────────────────────────────────────────
  const [actionClaim, setActionClaim] = useState<ContractorClaim | null>(null);
  const [action, setAction] = useState<string>("");
  const [actionNote, setActionNote] = useState("");
  const [actionAmount, setActionAmount] = useState<string>("");
  const [actionBusy, setActionBusy] = useState(false);

  const loadClaims = useCallback(async () => {
    try {
      setLoading(true);
      const res = await contractorFinancialsApi.listClaims({ contractorId, pageSize: "100" });
      setClaims(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load claims");
    } finally {
      setLoading(false);
    }
  }, [contractorId]);

  useEffect(() => {
    loadClaims();
  }, [loadClaims]);

  const openDetail = useCallback(async (id: string) => {
    try {
      setDetailLoading(true);
      const claim = await contractorFinancialsApi.getClaim(id);
      setDetail(claim);
      loadSupplySettlements(claim);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load claim");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const refreshDetail = useCallback(
    async (id: string) => {
      try {
        const claim = await contractorFinancialsApi.getClaim(id);
        setDetail(claim);
        loadSupplySettlements(claim);
      } catch {
        /* keep stale detail on refresh failure */
      }
      loadClaims();
    },
    [loadClaims, detail?.contractorId]
  );

  const loadSupplySettlements = useCallback(
    async (claim: ContractorClaim) => {
      if (claim.status !== "DRAFT" || !detail) return;
      try {
        const res = await machinerySuppliesApi.getPendingSettlements(claim.contractorId);
        setSupplySettlements(res.data ?? []);
      } catch {
        setSupplySettlements([]);
      }
    },
    [detail?.contractorId]
  );

  const applySupplyDeduction = async () => {
    const settlementId = selectedSupply;
    if (!detail || !settlementId) {
      toast.error("Select a supply deduction to apply");
      return;
    }
    setApplyingSupply(true);
    try {
      await machinerySuppliesApi.applyToClaim(detail.id, settlementId);
      toast.success("Supply deduction applied to claim");
      setSelectedSupply("");
      loadSupplySettlements(detail);
      refreshDetail(detail.id);
    } catch {
      toast.error("Failed to apply supply deduction");
    } finally {
      setApplyingSupply(false);
    }
  };

  // ── Claim builder ─────────────────────────────────────────────────────────

  const openBuilder = useCallback(async () => {
    setBuilderOpen(true);
    setSelectedTs(new Set());
    setBuildTimesheets([]);
    setBuildLines([{ ...emptyLine }]);
    setBuildSchedule([]);
    setSelectedPeriods(new Set());
    setBuildMode("TIMESHEET");
    try {
      const res = await contractsApi.list({ contractorId });
      const active = (res.data ?? []).filter(
        (c: ContractorContract) => c.status === "ACTIVE"
      );
      setContracts(active);
      if (active.length > 0) setBuildContractId((prev) => prev || active[0].id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load contracts");
    }
  }, [contractorId]);

  const buildContract = contracts.find((c) => c.id === buildContractId) ?? null;
  const buildMeta = buildContract ? getContractTypeMeta(buildContract.contractType) : null;
  // MANUAL/UNIT types always use manual billing; BOTH types let the user choose.
  const effectiveMode: "TIMESHEET" | "MANUAL" =
    buildMeta == null
      ? "TIMESHEET"
      : buildMeta.billing === "TIMESHEET"
        ? "TIMESHEET"
        : buildMeta.billing === "BOTH"
          ? buildMode
          : "MANUAL";

  // Scheduled contracts (house/land/vehicle monthly or annual payments):
  // fetch the contract's open payment periods for the period picker.
  useEffect(() => {
    if (!builderOpen || !buildContract || buildContract.paymentCycle === "ONE_TIME") {
      setBuildSchedule([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const detail = await contractsApi.get(buildContract.id);
        if (!cancelled) {
          setBuildSchedule(
            (detail.scheduleItems ?? []).filter((i) => i.claimId === null)
          );
        }
      } catch {
        if (!cancelled) setBuildSchedule([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [builderOpen, buildContractId, buildContract?.paymentCycle, buildContract?.id]);

  // Load approved timesheets for the chosen contract + period.
  useEffect(() => {
    if (!builderOpen || !buildContractId || !periodStart || !periodEnd) return;
    let cancelled = false;
    (async () => {
      try {
        setBuildLoading(true);
        const res = await timesheetsApi.getAll({
          contractorId,
          dateFrom: periodStart,
          dateTo: periodEnd,
          approvalStatus: "APPROVED",
          pageSize: 200,
        });
        const all = res.data?.data ?? [];
        if (!cancelled) {
          // Only timesheets on this contract; the server also guards against
          // already-claimed timesheets, so stale rows fail loudly on create.
          setBuildTimesheets(all.filter((t) => t.contractId === buildContractId));
        }
      } catch (err) {
        if (!cancelled) toast.error(err instanceof Error ? err.message : "Failed to load timesheets");
      } finally {
        if (!cancelled) setBuildLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [builderOpen, buildContractId, periodStart, periodEnd, contractorId]);

  const toggleTs = (id: string) => {
    setSelectedTs((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const togglePeriod = (id: string) => {
    setSelectedPeriods((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** Line amount: explicit amount, else quantity × unit price. */
  const lineAmount = (l: typeof emptyLine): number => {
    if (l.amount !== "") return Number(l.amount) || 0;
    const qty = Number(l.quantity);
    const price = Number(l.unitPrice);
    if (!isNaN(qty) && !isNaN(price)) return round2(qty * price);
    return 0;
  };

  const manualLinesValid = buildLines.filter((l) => l.description.trim() !== "");
  const manualGross = round2(manualLinesValid.reduce((s, l) => s + lineAmount(l), 0));
  const periodGross = round2(
    buildSchedule
      .filter((i) => selectedPeriods.has(i.id))
      .reduce((s, i) => s + i.amount, 0)
  );
  const manualTotal = round2(manualGross + periodGross);

  const preview = useMemo(() => {
    const tsGross = round2(
      buildTimesheets
        .filter((t) => selectedTs.has(t.id))
        .reduce((s, t) => s + t.totalHours * (t.rateAmount ?? 0), 0)
    );
    const gross =
      effectiveMode === "MANUAL" ? manualTotal : tsGross;
    const contract = contracts.find((c) => c.id === buildContractId);
    const retentionPercent = contract?.retentionPercent ?? 0;
    const retention = round2((gross * retentionPercent) / 100);
    return { gross, retentionPercent, retention, net: round2(gross - retention) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    buildTimesheets,
    selectedTs,
    contracts,
    buildContractId,
    effectiveMode,
    manualTotal,
  ]);

  const createClaim = async () => {
    if (!buildContractId) {
      toast.error("Select a contract");
      return;
    }
    try {
      setCreating(true);
      const common = {
        contractId: buildContractId,
        periodStart: periodStart || undefined,
        periodEnd: periodEnd || undefined,
      };
      let claim;
      if (effectiveMode === "MANUAL") {
        if (manualLinesValid.length === 0 && selectedPeriods.size === 0) {
          toast.error("Add at least one line or select a schedule period");
          setCreating(false);
          return;
        }
        claim = await contractorFinancialsApi.createClaim({
          ...common,
          lines: manualLinesValid.map((l) => ({
            description: l.description.trim(),
            quantity: l.quantity === "" ? undefined : Number(l.quantity) || undefined,
            unitLabel: l.unitLabel || null,
            unitPrice: l.unitPrice === "" ? undefined : Number(l.unitPrice),
            amount: l.amount === "" ? undefined : Number(l.amount),
          })),
          scheduleItemIds: selectedPeriods.size > 0 ? Array.from(selectedPeriods) : undefined,
        });
      } else {
        if (selectedTs.size === 0) {
          toast.error("Select a contract and at least one timesheet");
          setCreating(false);
          return;
        }
        claim = await contractorFinancialsApi.createClaim({
          ...common,
          timesheetIds: Array.from(selectedTs),
        });
      }
      toast.success(`Claim ${claim.claimNumber} created`);
      setBuilderOpen(false);
      loadClaims();
      openDetail(claim.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create claim");
    } finally {
      setCreating(false);
    }
  };

  // ── Deductions ────────────────────────────────────────────────────────────

  const addDeduction = async () => {
    if (!detail) return;
    const amount = parseFloat(dedAmount);
    if (!dedDescription.trim() || isNaN(amount) || amount <= 0) {
      toast.error("Enter a description and a positive amount");
      return;
    }
    try {
      await contractorFinancialsApi.addDeduction(detail.id, {
        type: dedType,
        description: dedDescription.trim(),
        amount,
      });
      setDedDescription("");
      setDedAmount("");
      toast.success("Deduction added");
      refreshDetail(detail.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to add deduction");
    }
  };

  const deleteDeduction = async (deductionId: string) => {
    if (!detail) return;
    try {
      await contractorFinancialsApi.removeDeduction(detail.id, deductionId);
      toast.success("Deduction removed");
      refreshDetail(detail.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to remove deduction");
    }
  };

  // ── Workflow actions ──────────────────────────────────────────────────────

  const runAction = async () => {
    if (!actionClaim) return;
    try {
      setActionBusy(true);
      const needsReason = action === "reject" || action === "reverse";
      if (needsReason && !actionNote.trim()) {
        toast.error("A reason is required");
        return;
      }
      await contractorFinancialsApi.claimAction(actionClaim.id, {
        action,
        note: actionNote.trim() || undefined,
        reason: actionNote.trim() || undefined,
        amount: action === "releaseRetention" ? parseFloat(actionAmount) || 0 : undefined,
      });
      toast.success(
        action === "approve"
          ? "Claim approved and posted"
          : action === "submit"
            ? "Claim submitted"
            : `Claim ${action}d`
      );
      setActionClaim(null);
      setActionNote("");
      setActionAmount("");
      refreshDetail(actionClaim.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Action failed");
    } finally {
      setActionBusy(false);
    }
  };

  const askAction = (claim: ContractorClaim, act: string) => {
    setActionClaim(claim);
    setAction(act);
    setActionNote("");
    const remainingRetention = round2(
      (claim.retentionAmount ?? 0) -
        (claim.retentionReleases ?? []).reduce((s, r) => s + r.amount, 0)
    );
    setActionAmount(act === "releaseRetention" ? String(remainingRetention > 0 ? remainingRetention : 0) : "");
  };

  const quickAction = async (claim: ContractorClaim, act: string) => {
    try {
      setActionBusy(true);
      await contractorFinancialsApi.claimAction(claim.id, { action: act });
      toast.success(act === "approve" ? "Claim approved and posted" : `Claim ${act}d`);
      refreshDetail(claim.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Action failed");
    } finally {
      setActionBusy(false);
    }
  };

  if (loading) return <LoadingSpinner />;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <CardTitle className="text-base">Contractor Claims</CardTitle>
          {canCreate && (
            <Button size="sm" onClick={openBuilder}>
              New Claim
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {claims.length === 0 ? (
            <p className="text-sm text-muted-foreground py-8 text-center">
              No claims yet. Build one from approved timesheets.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 pr-3">Claim #</th>
                    <th className="py-2 pr-3">Title</th>
                    <th className="py-2 pr-3">Period</th>
                    <th className="py-2 pr-3 text-right">Gross</th>
                    <th className="py-2 pr-3 text-right">Retention</th>
                    <th className="py-2 pr-3 text-right">Net</th>
                    <th className="py-2 pr-3 text-right">Paid</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {claims.map((claim) => (
                    <tr
                      key={claim.id}
                      className="border-b last:border-0 hover:bg-muted/50 cursor-pointer"
                      onClick={() => openDetail(claim.id)}
                    >
                      <td className="py-2 pr-3 font-medium">{claim.claimNumber}</td>
                      <td className="py-2 pr-3">{claim.title}</td>
                      <td className="py-2 pr-3 text-muted-foreground whitespace-nowrap">
                        {format(new Date(claim.periodStart), "yyyy-MM-dd")} →{" "}
                        {format(new Date(claim.periodEnd), "yyyy-MM-dd")}
                      </td>
                      <td className="py-2 pr-3 text-right">{fmtMoney(claim.grossAmount)}</td>
                      <td className="py-2 pr-3 text-right">{fmtMoney(claim.retentionAmount)}</td>
                      <td className="py-2 pr-3 text-right font-medium">{fmtMoney(claim.netAmount)}</td>
                      <td className="py-2 pr-3 text-right">{fmtMoney(claim.paidAmount)}</td>
                      <td className="py-2">
                        <StatusBadge status={claim.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── Claim builder dialog ─────────────────────────────────────────── */}
      <Dialog open={builderOpen} onOpenChange={setBuilderOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New Claim</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label>Contract</Label>
                <Select
                  value={buildContractId}
                  onValueChange={(v) => {
                    setBuildContractId(v);
                    setBuildMode("TIMESHEET");
                    setSelectedPeriods(new Set());
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select contract" />
                  </SelectTrigger>
                  <SelectContent>
                    {contracts.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.contractNumber} — {c.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {buildContract && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {CONTRACT_TYPE_LABELS[buildContract.contractType]}
                    {buildContract.paymentCycle !== "ONE_TIME" &&
                      ` · ${PAYMENT_CYCLE_LABELS[buildContract.paymentCycle]}`}
                  </p>
                )}
              </div>
              <div>
                <Label>Period start</Label>
                <Input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
              </div>
              <div>
                <Label>Period end</Label>
                <Input type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
              </div>
            </div>

            {/* Hybrid contracts (e.g. vehicle hire, mixed): choose billing path */}
            {buildMeta?.billing === "BOTH" && (
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant={effectiveMode === "TIMESHEET" ? "default" : "outline"}
                  onClick={() => setBuildMode("TIMESHEET")}
                >
                  From timesheets
                </Button>
                <Button
                  size="sm"
                  variant={effectiveMode === "MANUAL" ? "default" : "outline"}
                  onClick={() => setBuildMode("MANUAL")}
                >
                  Manual lines
                </Button>
              </div>
            )}

            {effectiveMode === "TIMESHEET" ? (
              <>
                {buildLoading ? (
                  <LoadingSpinner />
                ) : buildContractId && periodStart && periodEnd ? (
                  buildTimesheets.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      No approved timesheets on this contract for the selected period.
                    </p>
                  ) : (
                    <div className="max-h-64 overflow-y-auto border rounded-md divide-y">
                      {buildTimesheets.map((t) => (
                        <label
                          key={t.id}
                          className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-muted/50"
                        >
                          <input
                            type="checkbox"
                            checked={selectedTs.has(t.id)}
                            onChange={() => toggleTs(t.id)}
                          />
                          <span className="w-24">{format(new Date(t.date), "yyyy-MM-dd")}</span>
                          <span className="flex-1 text-muted-foreground">
                            {t.machinery?.machineryName ?? "—"}
                          </span>
                          <span>{t.totalHours}h</span>
                          <span className="w-20 text-right">@ {fmtMoney(t.rateAmount ?? 0)}</span>
                        </label>
                      ))}
                    </div>
                  )
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Pick a contract and period to list claimable timesheets.
                  </p>
                )}
              </>
            ) : (
              <>
                {/* open payment-schedule periods */}
                {buildSchedule.length > 0 && (
                  <div>
                    <Label className="text-xs">Scheduled payments (open periods)</Label>
                    <div className="mt-1 max-h-40 overflow-y-auto border rounded-md divide-y">
                      {buildSchedule.map((i) => (
                        <label
                          key={i.id}
                          className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-muted/50"
                        >
                          <input
                            type="checkbox"
                            checked={selectedPeriods.has(i.id)}
                            onChange={() => togglePeriod(i.id)}
                          />
                          <span className="font-mono text-xs">{i.periodLabel}</span>
                          <span className="flex-1 text-muted-foreground">
                            due {format(new Date(i.dueDate), "MMM d, yyyy")}
                          </span>
                          <span className="text-right font-medium">{fmtMoney(i.amount)}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                {/* manual / unit lines */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs">
                      Lines{buildMeta?.billing === "UNIT" ? " (quantity × unit price)" : ""}
                    </Label>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7"
                      onClick={() => setBuildLines([...buildLines, { ...emptyLine }])}
                    >
                      Add line
                    </Button>
                  </div>
                  {buildLines.length === 0 && (
                    <p className="text-sm text-muted-foreground">
                      No lines yet — add a description, or bill scheduled periods above.
                    </p>
                  )}
                  {buildLines.map((l, idx) => (
                    <div key={idx} className="flex flex-wrap items-end gap-2">
                      <div className="flex-1 min-w-40">
                        <Input
                          className="h-8"
                          value={l.description}
                          onChange={(e) =>
                            setBuildLines(
                              buildLines.map((x, i) =>
                                i === idx ? { ...x, description: e.target.value } : x
                              )
                            )
                          }
                          placeholder={
                            buildMeta?.billing === "UNIT"
                              ? "e.g. Concrete C25 poured"
                              : "e.g. Milestone 1 — foundation"
                          }
                        />
                      </div>
                      <Input
                        className="h-8 w-20"
                        type="number"
                        value={l.quantity}
                        onChange={(e) =>
                          setBuildLines(
                            buildLines.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x))
                          )
                        }
                        placeholder="Qty"
                      />
                      <Input
                        className="h-8 w-20"
                        value={l.unitLabel}
                        onChange={(e) =>
                          setBuildLines(
                            buildLines.map((x, i) => (i === idx ? { ...x, unitLabel: e.target.value } : x))
                          )
                        }
                        placeholder="m³"
                      />
                      <Input
                        className="h-8 w-24"
                        type="number"
                        value={l.unitPrice}
                        onChange={(e) =>
                          setBuildLines(
                            buildLines.map((x, i) => (i === idx ? { ...x, unitPrice: e.target.value } : x))
                          )
                        }
                        placeholder="Unit price"
                      />
                      <Input
                        className="h-8 w-24"
                        type="number"
                        value={l.amount}
                        onChange={(e) =>
                          setBuildLines(
                            buildLines.map((x, i) => (i === idx ? { ...x, amount: e.target.value } : x))
                          )
                        }
                        placeholder={String(lineAmount(l))}
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-8 text-destructive"
                        onClick={() => setBuildLines(buildLines.filter((_, i) => i !== idx))}
                      >
                        ✕
                      </Button>
                    </div>
                  ))}
                </div>
              </>
            )}

            {(effectiveMode === "MANUAL"
              ? manualLinesValid.length > 0 || selectedPeriods.size > 0
              : selectedTs.size > 0) && (
              <>
                <Separator />
                <div className="grid grid-cols-4 gap-3 text-sm">
                  <div>
                    <span className="text-muted-foreground">
                      {effectiveMode === "MANUAL" ? "Lines" : "Selected"}
                    </span>
                    <p className="font-medium">
                      {effectiveMode === "MANUAL"
                        ? `${manualLinesValid.length + selectedPeriods.size} line(s)`
                        : `${selectedTs.size} timesheet(s)`}
                    </p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Gross</span>
                    <p className="font-medium">{fmtMoney(preview.gross)}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">
                      Retention ({preview.retentionPercent}%)
                    </span>
                    <p className="font-medium">−{fmtMoney(preview.retention)}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Net (preview)</span>
                    <p className="font-medium text-emerald-600">{fmtMoney(preview.net)}</p>
                  </div>
                </div>
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBuilderOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={createClaim}
              disabled={
                creating ||
                !buildContractId ||
                (effectiveMode === "MANUAL"
                  ? manualLinesValid.length === 0 && selectedPeriods.size === 0
                  : selectedTs.size === 0)
              }
            >
              {creating ? "Creating…" : "Create Draft Claim"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Claim detail dialog ──────────────────────────────────────────── */}
      <Dialog open={!!detail} onOpenChange={(open) => !open && setDetail(null)}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          {detailLoading && !detail ? (
            <LoadingSpinner />
          ) : detail ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  {detail.claimNumber} — {detail.title}
                  <StatusBadge status={detail.status} />
                </DialogTitle>
              </DialogHeader>

              <div className="grid grid-cols-4 gap-3 text-sm">
                <div>
                  <span className="text-muted-foreground">Gross</span>
                  <p className="font-medium">{fmtMoney(detail.grossAmount)}</p>
                </div>
                <div>
                  <span className="text-muted-foreground">
                    Retention ({detail.retentionPercent}%)
                  </span>
                  <p className="font-medium">−{fmtMoney(detail.retentionAmount)}</p>
                </div>
                <div>
                  <span className="text-muted-foreground">Deductions</span>
                  <p className="font-medium">−{fmtMoney(detail.deductionsTotal)}</p>
                </div>
                <div>
                  <span className="text-muted-foreground">Net</span>
                  <p className="font-medium text-emerald-600">{fmtMoney(detail.netAmount)}</p>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3 text-sm">
                <div>
                  <span className="text-muted-foreground">Advance recovery</span>
                  <p className="font-medium">−{fmtMoney(detail.advanceRecoveryTotal)}</p>
                </div>
                <div>
                  <span className="text-muted-foreground">Paid</span>
                  <p className="font-medium">{fmtMoney(detail.paidAmount)}</p>
                </div>
                <div>
                  <span className="text-muted-foreground">Outstanding</span>
                  <p className="font-medium">
                    {fmtMoney(
                      round2(detail.netAmount - detail.advanceRecoveryTotal - detail.paidAmount)
                    )}
                  </p>
                </div>
              </div>

              {/* Lines */}
              <Separator />
              <div>
                <h4 className="text-sm font-medium mb-2">Claim Lines</h4>
                <div className="max-h-40 overflow-y-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-muted-foreground">
                        <th className="py-1 pr-2">Date / Source</th>
                        <th className="py-1 pr-2">Description</th>
                        <th className="py-1 pr-2 text-right">Qty</th>
                        <th className="py-1 pr-2 text-right">Rate</th>
                        <th className="py-1 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(detail.lines ?? []).map((line) => (
                        <tr key={line.id} className="border-b last:border-0">
                          <td className="py-1 pr-2 text-muted-foreground">
                            {line.sourceType === "TIMESHEET"
                              ? "Timesheet"
                              : line.sourceType === "MANUAL"
                                ? "Manual"
                                : line.sourceType}
                          </td>
                          <td className="py-1 pr-2">{line.description}</td>
                          <td className="py-1 pr-2 text-right">{line.quantity}</td>
                          <td className="py-1 pr-2 text-right">{fmtMoney(line.rateAmount)}</td>
                          <td className="py-1 text-right">{fmtMoney(line.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Deductions */}
              <Separator />
              <div>
                <h4 className="text-sm font-medium mb-2">Deductions</h4>
                {(detail.deductions ?? []).length > 0 && (
                  <div className="mb-2 space-y-1">
                    {detail.deductions!.map((d) => (
                      <div key={d.id} className="flex items-center gap-2 text-sm">
                        <Badge variant="outline">
                          {CLAIM_DEDUCTION_TYPE_LABELS[d.type as ClaimDeductionType] ?? d.type}
                        </Badge>
                        <span className="flex-1">{d.description}</span>
                        <span className="font-medium">−{fmtMoney(d.amount)}</span>
                        {d.supplySettlementId && (
                          <Badge variant="secondary" className="text-xs">
                            {d.type === "FUEL" ? "Fuel" : "Supply"}
                          </Badge>
                        )}
                        {detail.status === "DRAFT" && canEdit && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-6 text-xs text-red-500"
                            onClick={() => deleteDeduction(d.id)}
                          >
                            Remove
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {detail.status === "DRAFT" && canEdit && (
                  <>
                    {detail.approvalStatus === "PENDING" && (
                      <>
                        {canApplySettlement && supplySettlements.length > 0 && (
                          <div className="flex items-end gap-2">
                            <div className="w-64">
                              <Label className="text-xs">Machinery charge</Label>
                              <Select
                                value={selectedSupply}
                                onValueChange={setSelectedSupply}
                                disabled={applyingSupply}
                              >
                                <SelectTrigger className="h-8">
                                  <SelectValue placeholder="Add from pending charges" />
                                </SelectTrigger>
                                <SelectContent>
                                  {supplySettlements.map((s) => (
                                    <SelectItem key={s.id} value={s.id}>
                                      {s.label ?? s.supply?.supplyNumber ?? "—"}
                                      {" · "}
                                      {fmtMoney(fromMinor(s.amountMinor))} AFN
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                            <Button
                              size="sm"
                              className="h-8"
                              onClick={applySupplyDeduction}
                              disabled={applyingSupply || !selectedSupply}
                            >
                              Apply
                            </Button>
                          </div>
                        )}
                        <div className="flex items-end gap-2">
                          <div className="w-36">
                            <Label className="text-xs">Type</Label>
                            <Select value={dedType} onValueChange={(v) => setDedType(v as ClaimDeductionType)}>
                            <SelectTrigger className="h-8">
                              <SelectValue placeholder="Manual deduction" />
                            </SelectTrigger>
                            <SelectContent>
                              {CLAIM_DEDUCTION_TYPES.map((t) => (
                                <SelectItem key={t} value={t}>
                                  {CLAIM_DEDUCTION_TYPE_LABELS[t]}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex-1">
                          <Label className="text-xs">Description</Label>
                          <Input
                            className="h-8"
                            value={dedDescription}
                            onChange={(e) => setDedDescription(e.target.value)}
                            placeholder="e.g. Fuel recovered"
                          />
                        </div>
                        <div className="w-28">
                          <Label className="text-xs">Amount</Label>
                          <Input
                            className="h-8"
                            type="number"
                            min="0"
                            step="0.01"
                            value={dedAmount}
                            onChange={(e) => setDedAmount(e.target.value)}
                            placeholder="0.00"
                          />
                        </div>
                        <Button size="sm" className="h-8" onClick={addDeduction}>
                          Add
                        </Button>
                      </div>
                      </>
                    )}
                  </>
                )}
              </div>

              {/* Workflow actions */}
              <Separator />
              <div className="flex flex-wrap gap-2">
                {detail.status === "DRAFT" && canEdit && (
                  <>
                    <Button size="sm" disabled={actionBusy} onClick={() => quickAction(detail, "submit")}>
                      Submit
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={actionBusy}
                      onClick={() => contractorFinancialsApi.voidClaim(detail.id).then(() => {
                        toast.success("Claim voided");
                        setDetail(null);
                        loadClaims();
                      }).catch((err) => toast.error(err.message))}
                    >
                      Void
                    </Button>
                  </>
                )}
                {["SUBMITTED", "VERIFIED", "FINANCE_REVIEW"].includes(detail.status) && canApprove && (
                  <>
                    {detail.status === "SUBMITTED" && (
                      <Button size="sm" disabled={actionBusy} onClick={() => quickAction(detail, "verify")}>
                        Mark Verified
                      </Button>
                    )}
                    {detail.status === "VERIFIED" && (
                      <Button size="sm" disabled={actionBusy} onClick={() => quickAction(detail, "financeReview")}>
                        Send to Finance
                      </Button>
                    )}
                    <Button
                      size="sm"
                      className="bg-emerald-600 hover:bg-emerald-700"
                      disabled={actionBusy}
                      onClick={() => quickAction(detail, "approve")}
                    >
                      Approve &amp; Post
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={actionBusy}
                      onClick={() => askAction(detail, "reject")}
                    >
                      Reject
                    </Button>
                  </>
                )}
                {["POSTED", "PARTIALLY_PAID"].includes(detail.status) && canApprove && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={actionBusy}
                      onClick={() => askAction(detail, "releaseRetention")}
                    >
                      Release Retention
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={actionBusy}
                      onClick={() => askAction(detail, "reverse")}
                    >
                      Reverse Claim
                    </Button>
                  </>
                )}
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ── Action dialog (reject / reverse / release retention) ─────────── */}
      <Dialog open={!!actionClaim} onOpenChange={(open) => !open && setActionClaim(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {action === "reject"
                ? `Reject ${actionClaim?.claimNumber}`
                : action === "reverse"
                  ? `Reverse ${actionClaim?.claimNumber}`
                  : `Release Retention — ${actionClaim?.claimNumber}`}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {action === "releaseRetention" ? (
              <>
                <div>
                  <Label>Amount</Label>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={actionAmount}
                    onChange={(e) => setActionAmount(e.target.value)}
                  />
                </div>
                <div>
                  <Label>Reason</Label>
                  <Textarea value={actionNote} onChange={(e) => setActionNote(e.target.value)} />
                </div>
              </>
            ) : (
              <div>
                <Label>Reason {action === "reject" || action === "reverse" ? "(required)" : ""}</Label>
                <Textarea value={actionNote} onChange={(e) => setActionNote(e.target.value)} />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setActionClaim(null)}>
              Cancel
            </Button>
            <Button
              variant={action === "releaseRetention" ? "default" : "destructive"}
              disabled={actionBusy}
              onClick={runAction}
            >
              {actionBusy ? "Working…" : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
