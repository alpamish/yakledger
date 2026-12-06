// Printable financial report for a single machine. Renders the payload of
// GET /api/machinery/[id]/financial-report verbatim — every number here is
// already aggregated server-side, no money math in this component.
import {
  Document,
  Page,
  Text,
  View,
  StyleSheet,
  Font,
} from "@react-pdf/renderer";
import { format } from "date-fns";
import type { MachineryFinancialReport } from "@/types/contractor";
import { FUEL_TYPE_LABELS, MACHINERY_STATUS_LABELS } from "@/types/contractor";
import type { FuelType, MachineryStatus } from "@/types/contractor";

Font.register({
  family: "Vazirmatn",
  src: "/fonts/Vazirmatn-Regular.ttf",
});

interface Props {
  report: MachineryFinancialReport;
  companyName?: string;
}

const PADDING = 40;
const PAGE_WIDTH = 842; // A4 landscape
const CONTENT_WIDTH = PAGE_WIDTH - PADDING * 2;

const formatCurrency = (amount: number) =>
  `AFN ${(Number(amount) || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const formatNumber = (n: number, decimals = 1) =>
  (Number(n) || 0).toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });

const formatDate = (value?: string | null) => {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : format(d, "MMM dd, yyyy");
};

const MONTH_COL = {
  month: 130,
  hours: 90,
  pricePerHour: 100,
  totalPrice: 120,
};

const TS_COL = {
  num: 26,
  date: 80,
  operator: 110,
  workSite: 120,
  hours: 65,
  overtime: 65,
  rateName: 90,
  status: 75,
  revenue: 100,
};

const FUEL_COL = {
  num: 26,
  date: 80,
  fuelType: 90,
  quantity: 80,
  unitPrice: 90,
  totalCost: 100,
  station: 130,
};

const styles = StyleSheet.create({
  page: {
    padding: PADDING,
    fontSize: 8,
    fontFamily: "Vazirmatn",
    color: "#1e293b",
  },
  companyName: {
    fontSize: 20,
    color: "#059669",
    marginBottom: 2,
  },
  reportTitle: {
    fontSize: 14,
    fontWeight: "bold",
    color: "#334155",
    marginBottom: 3,
  },
  generatedDate: {
    fontSize: 8,
    color: "#64748b",
    marginBottom: 8,
  },
  divider: {
    height: 2,
    backgroundColor: "#059669",
    marginBottom: 10,
  },
  sectionTitle: {
    fontSize: 10,
    fontWeight: "bold",
    color: "#059669",
    marginTop: 10,
    marginBottom: 4,
  },
  infoGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  infoCell: {
    width: "20%",
    marginBottom: 6,
  },
  infoLabel: {
    fontSize: 7,
    color: "#64748b",
    textTransform: "uppercase",
  },
  infoValue: {
    fontSize: 9,
    fontWeight: "bold",
  },
  tableContainer: {
    width: CONTENT_WIDTH,
  },
  tableHeaderRow: {
    flexDirection: "row",
    backgroundColor: "#059669",
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
    minHeight: 20,
    alignItems: "center",
  },
  thLeft: { paddingHorizontal: 3, paddingVertical: 4, color: "#ffffff", fontSize: 7, textAlign: "left" },
  thCenter: { paddingHorizontal: 3, paddingVertical: 4, color: "#ffffff", fontSize: 7, textAlign: "center" },
  thRight: { paddingHorizontal: 3, paddingVertical: 4, color: "#ffffff", fontSize: 7, textAlign: "right" },
  tableDataRow: {
    flexDirection: "row",
    minHeight: 18,
    alignItems: "center",
    borderBottomWidth: 0.5,
    borderBottomColor: "#e2e8f0",
  },
  tdLeft: { paddingHorizontal: 3, paddingVertical: 2, fontSize: 7, color: "#334155", textAlign: "left" },
  tdCenter: { paddingHorizontal: 3, paddingVertical: 2, fontSize: 7, color: "#334155", textAlign: "center" },
  tdRight: { paddingHorizontal: 3, paddingVertical: 2, fontSize: 7, color: "#334155", textAlign: "right" },
  totalRow: {
    flexDirection: "row",
    backgroundColor: "#f0fdf4",
    minHeight: 20,
    alignItems: "center",
    borderTopWidth: 1,
    borderTopColor: "#059669",
  },
  totalLeft: { paddingHorizontal: 3, paddingVertical: 2, fontSize: 7, color: "#059669", textAlign: "left" },
  totalRight: { paddingHorizontal: 3, paddingVertical: 2, fontSize: 7, color: "#059669", textAlign: "right" },
  summaryCards: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 6,
  },
  summaryCard: {
    flex: 1,
    minWidth: 110,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 4,
    padding: 8,
    backgroundColor: "#f8fafc",
  },
  summaryCardLabel: {
    fontSize: 7,
    color: "#64748b",
    textTransform: "uppercase",
    marginBottom: 2,
  },
  summaryCardValue: {
    fontSize: 11,
    fontWeight: "bold",
    color: "#059669",
  },
  signaturesContainer: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 30,
  },
  signatureLine: {
    fontSize: 8,
    color: "#334155",
  },
  footerNote: {
    fontSize: 7,
    color: "#94a3b8",
    marginTop: 12,
    textAlign: "center",
  },
  pageNumberContainer: {
    position: "absolute",
    bottom: 20,
    left: 0,
    right: 0,
    alignItems: "center",
  },
  pageNumberText: {
    fontSize: 7,
    color: "#94a3b8",
  },
  emptyText: {
    fontSize: 9,
    color: "#94a3b8",
    paddingVertical: 10,
    textAlign: "center",
  },
});

function chunk<T>(items: T[], size: number): T[][] {
  const pages: T[][] = [];
  if (items.length === 0) return pages;
  for (let i = 0; i < items.length; i += size) {
    pages.push(items.slice(i, i + size));
  }
  return pages;
}

function HeaderBlock({ report, companyName }: { report: MachineryFinancialReport; companyName: string }) {
  const m = report.machinery;
  const period = report.period?.dateFrom || report.period?.dateTo
    ? `${report.period.dateFrom || "start"} → ${report.period.dateTo || "present"}`
    : "All time";
  return (
    <View>
      <Text style={styles.companyName}>{companyName}</Text>
      <Text style={styles.reportTitle}>Machinery Financial Report — {m.machineryName}</Text>
      <Text style={styles.generatedDate}>
        Generated on: {format(new Date(), "MMMM d, yyyy")} · Period: {period}
      </Text>
      <View style={styles.divider} />
      <View style={styles.infoGrid}>
        <View style={styles.infoCell}>
          <Text style={styles.infoLabel}>Type</Text>
          <Text style={styles.infoValue}>{m.machineryType}</Text>
        </View>
        <View style={styles.infoCell}>
          <Text style={styles.infoLabel}>Plate No.</Text>
          <Text style={styles.infoValue}>{m.plateNumber || "—"}</Text>
        </View>
        <View style={styles.infoCell}>
          <Text style={styles.infoLabel}>Driver</Text>
          <Text style={styles.infoValue}>{m.driverName || "—"}</Text>
        </View>
        <View style={styles.infoCell}>
          <Text style={styles.infoLabel}>Status</Text>
          <Text style={styles.infoValue}>
            {MACHINERY_STATUS_LABELS[m.status as MachineryStatus] ?? m.status}
          </Text>
        </View>
        <View style={styles.infoCell}>
          <Text style={styles.infoLabel}>Contractor</Text>
          <Text style={styles.infoValue}>{report.contractor?.contractorName || "—"}</Text>
        </View>
        <View style={styles.infoCell}>
          <Text style={styles.infoLabel}>Hourly Rate</Text>
          <Text style={styles.infoValue}>{formatCurrency(m.hourlyRate)}</Text>
        </View>
        <View style={styles.infoCell}>
          <Text style={styles.infoLabel}>Daily Rate</Text>
          <Text style={styles.infoValue}>{formatCurrency(m.dailyRate)}</Text>
        </View>
        <View style={styles.infoCell}>
          <Text style={styles.infoLabel}>Monthly Rate</Text>
          <Text style={styles.infoValue}>{formatCurrency(m.monthlyRate)}</Text>
        </View>
        <View style={styles.infoCell}>
          <Text style={styles.infoLabel}>Hours / Day</Text>
          <Text style={styles.infoValue}>{m.workHoursPerDay}</Text>
        </View>
        <View style={styles.infoCell}>
          <Text style={styles.infoLabel}>Days / Month</Text>
          <Text style={styles.infoValue}>{m.contractDaysPerMonth}</Text>
        </View>
        <View style={styles.infoCell}>
          <Text style={styles.infoLabel}>Contract Start</Text>
          <Text style={styles.infoValue}>{formatDate(m.contractStartDate)}</Text>
        </View>
        <View style={styles.infoCell}>
          <Text style={styles.infoLabel}>Contract End</Text>
          <Text style={styles.infoValue}>{formatDate(m.contractEndDate)}</Text>
        </View>
      </View>
    </View>
  );
}

function MonthlySection({ report }: { report: MachineryFinancialReport }) {
  const rows = report.monthlyRows;
  if (rows.length === 0) {
    return (
      <View>
        <Text style={styles.sectionTitle}>Monthly Work</Text>
        <Text style={styles.emptyText}>No timesheet records in this period.</Text>
      </View>
    );
  }
  return (
    <View style={styles.tableContainer}>
      <Text style={styles.sectionTitle}>Monthly Work</Text>
      <View style={styles.tableHeaderRow}>
        <Text style={[styles.thLeft, { width: MONTH_COL.month }]}>Month</Text>
        <Text style={[styles.thRight, { width: MONTH_COL.hours }]}>Total Hours</Text>
        <Text style={[styles.thRight, { width: MONTH_COL.pricePerHour }]}>Price / Hour</Text>
        <Text style={[styles.thRight, { width: MONTH_COL.totalPrice }]}>Total Price</Text>
      </View>
      {rows.map((r) => (
        <View key={r.monthKey} style={styles.tableDataRow}>
          <Text style={[styles.tdLeft, { width: MONTH_COL.month }]}>{r.monthLabel}</Text>
          <Text style={[styles.tdRight, { width: MONTH_COL.hours }]}>{formatNumber(r.totalHours)}</Text>
          <Text style={[styles.tdRight, { width: MONTH_COL.pricePerHour }]}>{formatCurrency(r.pricePerHour)}</Text>
          <Text style={[styles.tdRight, { width: MONTH_COL.totalPrice }]}>{formatCurrency(r.totalPrice)}</Text>
        </View>
      ))}
      <View style={styles.totalRow}>
        <Text style={[styles.totalLeft, { width: MONTH_COL.month }]}>Total</Text>
        <Text style={[styles.totalRight, { width: MONTH_COL.hours }]}>{formatNumber(report.totals.totalHours)}</Text>
        <Text style={[styles.totalRight, { width: MONTH_COL.pricePerHour }]}>{formatCurrency(report.totals.effectiveHourlyRate)}</Text>
        <Text style={[styles.totalRight, { width: MONTH_COL.totalPrice }]}>{formatCurrency(report.totals.totalRevenue)}</Text>
      </View>
    </View>
  );
}

function TimesheetsSection({
  report,
  pageIndex,
  startIndex = 0,
}: {
  report: MachineryFinancialReport;
  pageIndex: number;
  /** Global offset so continued pages keep counting from the previous page. */
  startIndex?: number;
}) {
  const rows = report.timesheetRows;
  if (rows.length === 0) return null;
  return (
    <View style={styles.tableContainer}>
      <Text style={styles.sectionTitle}>
        Timesheet Records{pageIndex > 0 ? " (continued)" : ""}
      </Text>
      <View style={styles.tableHeaderRow}>
        <Text style={[styles.thCenter, { width: TS_COL.num }]}>#</Text>
        <Text style={[styles.thLeft, { width: TS_COL.date }]}>Date</Text>
        <Text style={[styles.thLeft, { width: TS_COL.operator }]}>Operator</Text>
        <Text style={[styles.thLeft, { width: TS_COL.workSite }]}>Work Site</Text>
        <Text style={[styles.thRight, { width: TS_COL.hours }]}>Hours</Text>
        <Text style={[styles.thRight, { width: TS_COL.overtime }]}>Overtime</Text>
        <Text style={[styles.thLeft, { width: TS_COL.rateName }]}>Rate Tier</Text>
        <Text style={[styles.thCenter, { width: TS_COL.status }]}>Status</Text>
        <Text style={[styles.thRight, { width: TS_COL.revenue }]}>Revenue</Text>
      </View>
      {rows.map((ts, i) => (
        <View
          key={ts.id}
          style={[styles.tableDataRow, { backgroundColor: i % 2 === 0 ? "#f8fafc" : "#ffffff" }]}
        >
          <Text style={[styles.tdCenter, { width: TS_COL.num }]}>{startIndex + i + 1}</Text>
          <Text style={[styles.tdLeft, { width: TS_COL.date }]}>{formatDate(ts.date)}</Text>
          <Text style={[styles.tdLeft, { width: TS_COL.operator }]}>{ts.operatorName || "—"}</Text>
          <Text style={[styles.tdLeft, { width: TS_COL.workSite }]}>{ts.workSite || "—"}</Text>
          <Text style={[styles.tdRight, { width: TS_COL.hours }]}>{formatNumber(ts.totalHours)}</Text>
          <Text style={[styles.tdRight, { width: TS_COL.overtime }]}>{formatNumber(ts.overtimeHours)}</Text>
          <Text style={[styles.tdLeft, { width: TS_COL.rateName }]}>{ts.rateName || "Default"}</Text>
          <Text style={[styles.tdCenter, { width: TS_COL.status }]}>{ts.approvalStatus || "PENDING"}</Text>
          <Text style={[styles.tdRight, { width: TS_COL.revenue }]}>{formatCurrency(ts.revenue)}</Text>
        </View>
      ))}
    </View>
  );
}

function FuelSection({
  report,
  pageIndex,
  startIndex = 0,
}: {
  report: MachineryFinancialReport;
  pageIndex: number;
  startIndex?: number;
}) {
  const rows = report.fuelRows;
  if (rows.length === 0) return null;
  return (
    <View style={styles.tableContainer}>
      <Text style={styles.sectionTitle}>
        Fuel Usage{pageIndex > 0 ? " (continued)" : ""}
      </Text>
      <View style={styles.tableHeaderRow}>
        <Text style={[styles.thCenter, { width: FUEL_COL.num }]}>#</Text>
        <Text style={[styles.thLeft, { width: FUEL_COL.date }]}>Date</Text>
        <Text style={[styles.thLeft, { width: FUEL_COL.fuelType }]}>Fuel Type</Text>
        <Text style={[styles.thRight, { width: FUEL_COL.quantity }]}>Qty (L)</Text>
        <Text style={[styles.thRight, { width: FUEL_COL.unitPrice }]}>Unit Price</Text>
        <Text style={[styles.thRight, { width: FUEL_COL.totalCost }]}>Total Cost</Text>
        <Text style={[styles.thLeft, { width: FUEL_COL.station }]}>Station</Text>
      </View>
      {rows.map((f, i) => (
        <View
          key={f.id}
          style={[styles.tableDataRow, { backgroundColor: i % 2 === 0 ? "#f8fafc" : "#ffffff" }]}
        >
          <Text style={[styles.tdCenter, { width: FUEL_COL.num }]}>{startIndex + i + 1}</Text>
          <Text style={[styles.tdLeft, { width: FUEL_COL.date }]}>{formatDate(f.date)}</Text>
          <Text style={[styles.tdLeft, { width: FUEL_COL.fuelType }]}>
            {FUEL_TYPE_LABELS[f.fuelType as FuelType] ?? f.fuelType}
          </Text>
          <Text style={[styles.tdRight, { width: FUEL_COL.quantity }]}>{formatNumber(f.quantity)}</Text>
          <Text style={[styles.tdRight, { width: FUEL_COL.unitPrice }]}>{formatCurrency(f.unitPrice)}</Text>
          <Text style={[styles.tdRight, { width: FUEL_COL.totalCost }]}>{formatCurrency(f.totalCost)}</Text>
          <Text style={[styles.tdLeft, { width: FUEL_COL.station }]}>{f.fuelStation || "—"}</Text>
        </View>
      ))}
      <View style={styles.totalRow}>
        <Text style={[styles.totalLeft, { width: FUEL_COL.num + FUEL_COL.date + FUEL_COL.fuelType }]}>Total</Text>
        <Text style={[styles.totalRight, { width: FUEL_COL.quantity }]}>{formatNumber(report.totals.totalFuelQuantity)}</Text>
        <Text style={[styles.totalRight, { width: FUEL_COL.unitPrice }]}></Text>
        <Text style={[styles.totalRight, { width: FUEL_COL.totalCost }]}>{formatCurrency(report.totals.totalFuelCost)}</Text>
        <Text style={[styles.totalRight, { width: FUEL_COL.station }]}></Text>
      </View>
    </View>
  );
}

function SummarySection({ report, companyName }: { report: MachineryFinancialReport; companyName: string }) {
  const t = report.totals;
  return (
    <View>
      <Text style={styles.sectionTitle}>Financial Summary</Text>
      <View style={styles.summaryCards}>
        <View style={styles.summaryCard}>
          <Text style={styles.summaryCardLabel}>Timesheets</Text>
          <Text style={styles.summaryCardValue}>{t.timesheetCount}</Text>
        </View>
        <View style={styles.summaryCard}>
          <Text style={styles.summaryCardLabel}>Total Hours</Text>
          <Text style={styles.summaryCardValue}>{formatNumber(t.totalHours)} hrs</Text>
        </View>
        <View style={styles.summaryCard}>
          <Text style={styles.summaryCardLabel}>Work Revenue</Text>
          <Text style={styles.summaryCardValue}>{formatCurrency(t.totalRevenue)}</Text>
        </View>
        <View style={styles.summaryCard}>
          <Text style={styles.summaryCardLabel}>Fuel Quantity</Text>
          <Text style={styles.summaryCardValue}>{formatNumber(t.totalFuelQuantity)} L</Text>
        </View>
        <View style={styles.summaryCard}>
          <Text style={styles.summaryCardLabel}>Fuel Cost</Text>
          <Text style={styles.summaryCardValue}>{formatCurrency(t.totalFuelCost)}</Text>
        </View>
        <View style={styles.summaryCard}>
          <Text style={styles.summaryCardLabel}>Net (Revenue − Fuel)</Text>
          <Text style={styles.summaryCardValue}>{formatCurrency(t.net)}</Text>
        </View>
      </View>

      {report.rates.length > 0 && (
        <View style={[styles.tableContainer, { marginTop: 12 }]}>
          <Text style={styles.sectionTitle}>Rate Tiers (Afs)</Text>
          <View style={styles.tableHeaderRow}>
            <Text style={[styles.thLeft, { width: 160 }]}>Tier</Text>
            <Text style={[styles.thRight, { width: 100 }]}>Hourly</Text>
            <Text style={[styles.thRight, { width: 100 }]}>Daily</Text>
            <Text style={[styles.thRight, { width: 100 }]}>Monthly</Text>
            <Text style={[styles.thCenter, { width: 80 }]}>Default</Text>
          </View>
          {report.rates.map((r) => (
            <View key={r.rateName} style={styles.tableDataRow}>
              <Text style={[styles.tdLeft, { width: 160 }]}>{r.rateName}</Text>
              <Text style={[styles.tdRight, { width: 100 }]}>{formatCurrency(r.hourlyRate)}</Text>
              <Text style={[styles.tdRight, { width: 100 }]}>{formatCurrency(r.dailyRate)}</Text>
              <Text style={[styles.tdRight, { width: 100 }]}>{formatCurrency(r.monthlyRate)}</Text>
              <Text style={[styles.tdCenter, { width: 80 }]}>{r.isDefault ? "Yes" : "No"}</Text>
            </View>
          ))}
        </View>
      )}

      <View style={styles.signaturesContainer}>
        <Text style={styles.signatureLine}>Prepared By: _______________</Text>
        <Text style={styles.signatureLine}>Authorized By: _______________</Text>
        <Text style={styles.signatureLine}>Approved By: _______________</Text>
      </View>

      <Text style={styles.footerNote}>This report was generated by {companyName}</Text>
    </View>
  );
}

export default function MachineryFinancialReportPDFDocument({
  report,
  companyName = "YakhshiLedger",
}: Props) {
  const TS_ROWS_PER_PAGE = 18;
  const FUEL_ROWS_PER_PAGE = 18;
  const tsPages = chunk(report.timesheetRows, TS_ROWS_PER_PAGE);
  const fuelPages = chunk(report.fuelRows, FUEL_ROWS_PER_PAGE);
  const detailPageCount = Math.max(tsPages.length, fuelPages.length, 1);

  return (
    <Document
      title={`Machinery Financial Report - ${report.machinery.machineryName}`}
      author={companyName}
      creator={companyName}
    >
      {/* Page 1: header + monthly work */}
      <Page size="A4" orientation="landscape" style={styles.page}>
        <HeaderBlock report={report} companyName={companyName} />
        <MonthlySection report={report} />
        <View style={styles.pageNumberContainer}>
          <Text
            style={styles.pageNumberText}
            render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`}
          />
        </View>
      </Page>

      {/* Detail pages: timesheets and fuel side by side per page chunk */}
      {Array.from({ length: detailPageCount }).map((_, idx) => (
        <Page key={`detail-${idx}`} size="A4" orientation="landscape" style={styles.page}>
          {tsPages[idx] && (
            <TimesheetsSection
              report={{ ...report, timesheetRows: tsPages[idx] }}
              pageIndex={idx}
              startIndex={idx * TS_ROWS_PER_PAGE}
            />
          )}
          {fuelPages[idx] && (
            <FuelSection
              report={{ ...report, fuelRows: fuelPages[idx] }}
              pageIndex={idx}
              startIndex={idx * FUEL_ROWS_PER_PAGE}
            />
          )}
          <View style={styles.pageNumberContainer}>
            <Text
              style={styles.pageNumberText}
              render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`}
            />
          </View>
        </Page>
      ))}

      {/* Final page: summary */}
      <Page size="A4" orientation="landscape" style={styles.page}>
        <SummarySection report={report} companyName={companyName} />
        <View style={styles.pageNumberContainer}>
          <Text
            style={styles.pageNumberText}
            render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`}
          />
        </View>
      </Page>
    </Document>
  );
}
