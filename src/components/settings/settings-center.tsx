"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Check, ChevronRight, Loader2, RefreshCw, Search, Settings2, RotateCcw } from "lucide-react";
import { usePermissions } from "@/hooks/use-permissions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";

type Domain =
  | "company"
  | "localization"
  | "finance"
  | "projects"
  | "inventory"
  | "hr"
  | "documents"
  | "security"
  | "integrations"
  | "operations";

type DomainRecord = {
  domain: Domain;
  settings: Record<string, unknown>;
  version: number;
  updated_at: string;
};

const DOMAINS: Array<{
  id: Domain;
  title: string;
  description: string;
  fields: Array<{ key: string; label: string; placeholder: string; type?: "number" }>;
}> = [
  {
    id: "company",
    title: "Company & branding",
    description: "Company identity, registration and branding preferences.",
    fields: [
      { key: "legalName", label: "Legal name", placeholder: "Registered company name" },
      { key: "registrationNumber", label: "Registration number", placeholder: "Company registration number" },
    ],
  },
  {
    id: "localization",
    title: "Regional & localization",
    description: "Language, currency, timezone and regional display defaults.",
    fields: [
      { key: "defaultCurrency", label: "Default currency", placeholder: "AFN" },
      { key: "language", label: "Default language", placeholder: "fa-AF" },
      { key: "timezone", label: "Timezone", placeholder: "Asia/Kabul" },
      { key: "dateFormat", label: "Date format", placeholder: "yyyy/MM/dd" },
      { key: "numberFormat", label: "Number format", placeholder: "1,234.56" },
      { key: "direction", label: "Text direction", placeholder: "rtl or ltr" },
    ],
  },
  {
    id: "finance",
    title: "Finance & accounting",
    description: "Fiscal-year, currency and rounding defaults. Posted transactions are not rewritten.",
    fields: [
      { key: "baseCurrency", label: "Base currency", placeholder: "AFN" },
      { key: "fiscalYearStartMonth", label: "Fiscal year start month (1–12)", placeholder: "1", type: "number" },
      { key: "roundingMode", label: "Rounding mode", placeholder: "HALF_UP" },
    ],
  },
  {
    id: "projects",
    title: "Projects & construction",
    description: "Project numbering and default budget-control preferences.",
    fields: [
      { key: "projectCodePrefix", label: "Project code prefix", placeholder: "PRJ" },
      { key: "budgetControlDefault", label: "Budget control default", placeholder: "WARN / STOP / IGNORE" },
    ],
  },
  {
    id: "inventory",
    title: "Inventory & procurement",
    description: "Stock and warehouse defaults. Domain services remain authoritative.",
    fields: [
      { key: "defaultWarehouseCode", label: "Default warehouse", placeholder: "MAIN" },
      { key: "valuationMethod", label: "Valuation method", placeholder: "FIFO" },
      { key: "allowNegativeStock", label: "Allow negative stock", placeholder: "false" },
    ],
  },
  {
    id: "hr",
    title: "HR & payroll",
    description: "Payroll calendar and attendance defaults.",
    fields: [
      { key: "payrollPeriod", label: "Payroll period", placeholder: "MONTHLY" },
      { key: "workingDaysPerMonth", label: "Working days per month", placeholder: "31", type: "number" },
    ],
  },
  {
    id: "documents",
    title: "Documents & printing",
    description: "Document branding and print defaults.",
    fields: [
      { key: "pageSize", label: "Page size", placeholder: "A4" },
      { key: "defaultDocumentLanguage", label: "Default document language", placeholder: "fa-AF" },
      { key: "showCompanyLogo", label: "Show company logo", placeholder: "true" },
    ],
  },
  {
    id: "security",
    title: "Users, security & approvals",
    description: "Security policy metadata and approval defaults. Credentials are never stored here.",
    fields: [
      { key: "approvalPolicy", label: "Approval policy", placeholder: "ROLE_BASED" },
    ],
  },
  {
    id: "integrations",
    title: "Integrations",
    description: "Integration preferences only. API keys and secrets belong in a dedicated secret store.",
    fields: [
      { key: "provider", label: "Provider", placeholder: "Integration provider name" },
      { key: "enabled", label: "Enabled", placeholder: "false" },
    ],
  },
  {
    id: "operations",
    title: "Backup & operations",
    description: "Operational preferences and backup visibility.",
    fields: [
      { key: "backupRetentionDays", label: "Backup retention (days)", placeholder: "30", type: "number" },
    ],
  },
];

const DARI_FIELD_LABELS: Record<string, string> = {
  legalName: "نام قانونی",
  registrationNumber: "شماره ثبت",
  defaultCurrency: "واحد پول پیش‌فرض",
  language: "زبان پیش‌فرض",
  timezone: "منطقه زمانی",
  dateFormat: "قالب تاریخ",
  numberFormat: "قالب اعداد",
  direction: "جهت نوشتار",
  baseCurrency: "ارز پایه",
  fiscalYearStartMonth: "ماه آغاز سال مالی",
  roundingMode: "روش گرد کردن",
  projectCodePrefix: "پیشوند کد پروژه",
  budgetControlDefault: "کنترل بودجه پیش‌فرض",
  defaultWarehouseCode: "کد گدام پیش‌فرض",
  valuationMethod: "روش ارزیابی موجودی",
  allowNegativeStock: "اجازه موجودی منفی",
  payrollPeriod: "دوره معاشات",
  workingDaysPerMonth: "روزهای کاری ماه",
  pageSize: "اندازه صفحه",
  defaultDocumentLanguage: "زبان اسناد",
  showCompanyLogo: "نمایش لوگوی شرکت",
  approvalPolicy: "پالیسی تأیید",
  provider: "فراهم‌کننده",
  enabled: "فعال",
  backupRetentionDays: "مدت نگهداری نسخه پشتیبان (روز)",
};

const DARI_DOMAIN_TEXT: Record<Domain, { title: string; description: string }> = {
  company: { title: "شرکت و هویت بصری", description: "هویت شرکت، ثبت و تنظیمات برند." },
  localization: { title: "منطقه و بومی‌سازی", description: "زبان، ارز، منطقه زمانی و تنظیمات نمایش." },
  finance: { title: "مالی و حسابداری", description: "تنظیمات سال مالی، ارز و گرد کردن." },
  projects: { title: "پروژه‌ها و ساختمان", description: "شماره‌گذاری پروژه و تنظیمات کنترل بودجه." },
  inventory: { title: "گدام و تدارکات", description: "تنظیمات موجودی و گدام. خدمات مربوطه مرجع نهایی هستند." },
  hr: { title: "منابع بشری و معاشات", description: "تقویم معاشات و تنظیمات حاضری." },
  documents: { title: "اسناد و چاپ", description: "تنظیمات اسناد و چاپ." },
  security: { title: "کاربران، امنیت و تأییدها", description: "سیاست امنیتی و تنظیمات تأیید." },
  integrations: { title: "یکپارچه‌سازی‌ها", description: "تنظیمات اتصال به خدمات بیرونی." },
  operations: { title: "پشتیبان‌گیری و عملیات", description: "تنظیمات پشتیبان‌گیری و عملیات." },
};

const DARI_VALIDATION_ERRORS: Record<string, string> = {
  "Must be 200 characters or fewer.": "حداکثر ۲۰۰ نویسه مجاز است.",
  "Must be 80 characters or fewer.": "حداکثر ۸۰ نویسه مجاز است.",
  "Enter a 3-letter currency code.": "کد ارز باید سه حرف باشد.",
  "Must be 20 characters or fewer.": "حداکثر ۲۰ نویسه مجاز است.",
  "Must be 64 characters or fewer.": "حداکثر ۶۴ نویسه مجاز است.",
  "Choose a supported date format.": "قالب تاریخ پشتیبانی‌شده را انتخاب کنید.",
  "Choose a supported number format.": "قالب عدد پشتیبانی‌شده را انتخاب کنید.",
  "Use rtl or ltr.": "یکی از مقادیر rtl یا ltr را وارد کنید.",
  "Enter a 3-letter currency code.": "کد ارز باید سه حرف باشد.",
  "Enter a whole month from 1 to 12.": "ماه را به صورت عدد صحیح از ۱ تا ۱۲ وارد کنید.",
  "Choose HALF_UP, HALF_EVEN, DOWN or UP.": "یکی از روش‌های HALF_UP، HALF_EVEN، DOWN یا UP را انتخاب کنید.",
  "Use 2–12 letters, numbers or hyphens.": "از ۲ تا ۱۲ حرف، عدد یا خط تیره استفاده کنید.",
  "Choose STOP, WARN or IGNORE.": "یکی از گزینه‌های STOP، WARN یا IGNORE را انتخاب کنید.",
  "Must be 30 characters or fewer.": "حداکثر ۳۰ نویسه مجاز است.",
  "Choose FIFO or WEIGHTED_AVERAGE.": "یکی از روش‌های FIFO یا WEIGHTED_AVERAGE را انتخاب کنید.",
  "Enter true or false.": "مقدار true یا false را وارد کنید.",
  "Choose MONTHLY, WEEKLY or BIWEEKLY.": "یکی از دوره‌های MONTHLY، WEEKLY یا BIWEEKLY را انتخاب کنید.",
  "Enter a whole number from 1 to 31.": "عدد صحیحی از ۱ تا ۳۱ وارد کنید.",
  "Choose A4, A3 or LETTER.": "یکی از اندازه‌های A4، A3 یا LETTER را انتخاب کنید.",
  "Choose ROLE_BASED, MANAGER or WORKFLOW.": "یکی از سیاست‌های ROLE_BASED، MANAGER یا WORKFLOW را انتخاب کنید.",
  "Enter a whole number from 1 to 3650.": "عدد صحیحی از ۱ تا ۳۶۵۰ وارد کنید.",
};

function formatUpdatedAt(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

function validateSetting(domain: Domain, key: string, value: string): string | null {
  if (value.trim() === "") return null;
  const text = value.trim();
  const oneOf = (allowed: string[]) => allowed.includes(text);
  const maxLength = (max: number) => text.length <= max;
  const integerRange = (min: number, max: number) => {
    const number = Number(text);
    return Number.isInteger(number) && number >= min && number <= max;
  };

  switch (domain) {
    case "company":
      if (key === "legalName" && !maxLength(200)) return "Must be 200 characters or fewer.";
      if (key === "registrationNumber" && !maxLength(80)) return "Must be 80 characters or fewer.";
      break;
    case "localization":
      if (key === "defaultCurrency" && !/^[A-Za-z]{3}$/.test(text)) return "Enter a 3-letter currency code.";
      if (key === "language" && !maxLength(20)) return "Must be 20 characters or fewer.";
      if (key === "timezone" && !maxLength(64)) return "Must be 64 characters or fewer.";
      if (key === "dateFormat" && !oneOf(["yyyy/MM/dd", "dd/MM/yyyy", "MM/dd/yyyy", "yyyy-MM-dd"])) return "Choose a supported date format.";
      if (key === "numberFormat" && !oneOf(["1,234.56", "1.234,56", "1 234,56", "1234.56"])) return "Choose a supported number format.";
      if (key === "direction" && !oneOf(["rtl", "ltr"])) return "Use rtl or ltr.";
      break;
    case "finance":
      if (key === "baseCurrency" && !/^[A-Za-z]{3}$/.test(text)) return "Enter a 3-letter currency code.";
      if (key === "fiscalYearStartMonth" && !integerRange(1, 12)) return "Enter a whole month from 1 to 12.";
      if (key === "roundingMode" && !oneOf(["HALF_UP", "HALF_EVEN", "DOWN", "UP"])) return "Choose HALF_UP, HALF_EVEN, DOWN or UP.";
      break;
    case "projects":
      if (key === "projectCodePrefix" && (!/^[A-Za-z0-9-]{2,12}$/.test(text))) return "Use 2–12 letters, numbers or hyphens.";
      if (key === "budgetControlDefault" && !oneOf(["STOP", "WARN", "IGNORE"])) return "Choose STOP, WARN or IGNORE.";
      break;
    case "inventory":
      if (key === "defaultWarehouseCode" && !maxLength(30)) return "Must be 30 characters or fewer.";
      if (key === "valuationMethod" && !oneOf(["FIFO", "WEIGHTED_AVERAGE"])) return "Choose FIFO or WEIGHTED_AVERAGE.";
      if (key === "allowNegativeStock" && !oneOf(["true", "false"])) return "Enter true or false.";
      break;
    case "hr":
      if (key === "payrollPeriod" && !oneOf(["MONTHLY", "WEEKLY", "BIWEEKLY"])) return "Choose MONTHLY, WEEKLY or BIWEEKLY.";
      if (key === "workingDaysPerMonth" && !integerRange(1, 31)) return "Enter a whole number from 1 to 31.";
      break;
    case "documents":
      if (key === "pageSize" && !oneOf(["A4", "A3", "LETTER"])) return "Choose A4, A3 or LETTER.";
      if (key === "defaultDocumentLanguage" && !maxLength(20)) return "Must be 20 characters or fewer.";
      if (key === "showCompanyLogo" && !oneOf(["true", "false"])) return "Enter true or false.";
      break;
    case "security":
      if (key === "approvalPolicy" && !oneOf(["ROLE_BASED", "MANAGER", "WORKFLOW"])) return "Choose ROLE_BASED, MANAGER or WORKFLOW.";
      break;
    case "integrations":
      if (key === "provider" && !maxLength(80)) return "Must be 80 characters or fewer.";
      if (key === "enabled" && !oneOf(["true", "false"])) return "Enter true or false.";
      break;
    case "operations":
      if (key === "backupRetentionDays" && !integerRange(1, 3650)) return "Enter a whole number from 1 to 3650.";
      break;
  }
  return null;
}

export function SettingsCenter() {
  const { hasPermission } = usePermissions();
  const visibleDomains = useMemo(
    () => DOMAINS.filter((domain) => hasPermission(`settings:${domain.id}:view`)),
    [hasPermission],
  );
  const [activeDomain, setActiveDomain] = useState<Domain | null>(null);
  const [record, setRecord] = useState<DomainRecord | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [savedValues, setSavedValues] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [conflict, setConflict] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [localeSettings, setLocaleSettings] = useState({ language: "en-US", direction: "" });
  const displayLocale = activeDomain === "localization"
    ? values.language?.trim() || localeSettings.language
    : localeSettings.language;
  const displayDirection = activeDomain === "localization"
    ? values.direction?.trim() || localeSettings.direction
    : localeSettings.direction;
  const languageImpliesRtl = /^(fa|prs|ps|ar|ur)(-|$)/i.test(displayLocale);
  const isRtl = displayDirection === "rtl" || (!displayDirection && languageImpliesRtl);
  const isDari = /^(fa|prs)(-|$)/i.test(displayLocale);
  const uiText = (english: string, dari: string) => isDari ? dari : english;
  const dirty = useMemo(() => JSON.stringify(values) !== JSON.stringify(savedValues), [values, savedValues]);
  const filteredDomains = useMemo(
    () => visibleDomains.filter((domain) => {
      const dari = DARI_DOMAIN_TEXT[domain.id];
      return `${domain.title} ${domain.description} ${dari.title} ${dari.description}`
        .toLowerCase()
        .includes(search.toLowerCase().trim());
    }),
    [visibleDomains, search],
  );
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const canEdit = activeDomain ? hasPermission(`settings:${activeDomain}:edit`) : false;

  const loadDomain = useCallback(async (domain: Domain) => {
    setLoading(true);
    setRecord(null);
    setLoadError(null);
    setSaveError(null);
    try {
      const response = await fetch(`/api/bff/company/settings/domains/${domain}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!response.ok) {
        const problem = await response.clone().json().catch(() => null) as { detail?: string; title?: string } | null;
        throw new Error(problem?.detail || problem?.title || "Unable to load settings. Check your access and try again.");
      }
      const data = (await response.json()) as DomainRecord | null;
      if (domain === "localization") {
        setLocaleSettings({
          language: typeof data?.settings?.language === "string" ? data.settings.language : "en-US",
          direction: typeof data?.settings?.direction === "string" ? data.settings.direction : "",
        });
      }
      setRecord(data);
      const definition = DOMAINS.find((item) => item.id === domain);
      const next: Record<string, string> = {};
      for (const field of definition?.fields ?? []) {
        const value = data?.settings?.[field.key];
        next[field.key] = value == null ? "" : String(value);
      }
      setValues(next);
      setSavedValues(next);
      setFieldErrors({});
      setConflict(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to load settings. Check your connection and try again.";
      setLoadError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadLocale = useCallback(async () => {
    if (!hasPermission("settings:localization:view")) return;
    try {
      const response = await fetch("/api/bff/company/settings/domains/localization", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!response.ok) return;
      const data = (await response.json()) as DomainRecord | null;
      setLocaleSettings({
        language: typeof data?.settings?.language === "string" ? data.settings.language : "en-US",
        direction: typeof data?.settings?.direction === "string" ? data.settings.direction : "",
      });
    } catch {
      // Locale loading is best-effort; it must not prevent settings access.
    }
  }, [hasPermission]);

  useEffect(() => {
    void loadLocale();
  }, [loadLocale]);

  useEffect(() => {
    if (!activeDomain && visibleDomains.length > 0) setActiveDomain(visibleDomains[0].id);
  }, [activeDomain, visibleDomains]);

  useEffect(() => {
    if (activeDomain) void loadDomain(activeDomain);
  }, [activeDomain, loadDomain]);

  if (visibleDomains.length === 0) return null;

  const save = async () => {
    if (!activeDomain || !canEdit) return;
    const definition = DOMAINS.find((item) => item.id === activeDomain);
    const settings: Record<string, unknown> = {};
    const errors: Record<string, string> = {};
    for (const field of definition?.fields ?? []) {
      const value = values[field.key] ?? "";
      const validationError = validateSetting(activeDomain, field.key, value);
      if (validationError) {
        errors[field.key] = validationError;
        continue;
      }
      if (value === "") continue;
      if (field.type === "number") {
        settings[field.key] = Number(value);
      } else if (value === "true" || value === "false") {
        settings[field.key] = value === "true";
      } else {
        settings[field.key] = value.trim();
      }
    }
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      toast.error(uiText("Correct the highlighted fields before saving", "پیش از ذخیره، خطاهای مشخص‌شده را اصلاح کنید."));
      return;
    }
    setFieldErrors({});
    setSaveError(null);
    if (Object.keys(settings).length === 0) {
      toast.error(uiText("Enter at least one setting before saving", "پیش از ذخیره، حداقل یک مقدار را وارد کنید."));
      return;
    }
    setSaving(true);
    try {
      const response = await fetch(`/api/bff/company/settings/domains/${activeDomain}`, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_version: record?.version ?? 0, settings }),
      });
      if (response.status === 409) {
        setConflict(true);
        toast.error(uiText("These settings changed elsewhere. Reload before saving.", "این تنظیمات در جای دیگری تغییر کرده‌اند. پیش از ذخیره، آخرین نسخه را بارگذاری کنید."));
        return;
      }
      if (!response.ok) {
        const problem = await response.clone().json().catch(() => null) as { detail?: string; title?: string } | null;
        throw new Error(problem?.detail || problem?.title || uiText("Unable to save settings. Review your values and try again.", "ذخیره تنظیمات انجام نشد. مقادیر را بررسی و دوباره تلاش کنید."));
      }
      const updated = (await response.json()) as DomainRecord;
      const updatedValues: Record<string, string> = {};
      for (const field of definition?.fields ?? []) {
        const value = updated.settings?.[field.key];
        updatedValues[field.key] = value == null ? "" : String(value);
      }
      setRecord(updated);
      setValues(updatedValues);
      setSavedValues(updatedValues);
      if (activeDomain === "localization") {
        setLocaleSettings({
          language: typeof updated.settings?.language === "string" ? updated.settings.language : "en-US",
          direction: typeof updated.settings?.direction === "string" ? updated.settings.direction : "",
        });
      }
      setConflict(false);
      setSaveError(null);
      toast.success(uiText("Settings saved", "تنظیمات ذخیره شد"));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to save settings. Check your connection and try again.";
      setSaveError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-4" aria-label={uiText("Settings Center", "مرکز تنظیمات")} dir={isRtl ? "rtl" : "ltr"} lang={displayLocale}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-lg font-semibold">
            <Settings2 className="size-5" /> {uiText("Settings Center", "مرکز تنظیمات")}
          </h3>
          <p className="text-sm text-muted-foreground">
            {uiText("Company-scoped configuration, organized by ERP domain.", "تنظیمات اختصاصی شرکت که بر اساس بخش‌های سیستم سازمان‌دهی شده‌اند.")}
          </p>
        </div>
        <Badge variant="outline">{uiText("Domain settings", "تنظیمات بخش‌ها")}</Badge>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(220px,0.8fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{uiText("Configuration", "پیکربندی")}</CardTitle>
            <CardDescription>{uiText("Only sections you can view are shown.", "فقط بخش‌هایی که اجازه مشاهده آن‌ها را دارید نمایش داده می‌شوند.")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="relative">
              <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label={uiText("Search settings sections", "جستجوی بخش‌های تنظیمات")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={uiText("Search settings sections", "جستجوی بخش‌های تنظیمات")}
                className="ps-9"
              />
            </div>
            <div className="space-y-1">
            {filteredDomains.map((domain) => (
              <button
                key={domain.id}
                type="button"
                onClick={() => {
                  if (dirty && activeDomain !== domain.id) {
                    toast.error(uiText("Save or discard your changes before switching sections.", "پیش از تغییر بخش، تغییرات را ذخیره یا لغو کنید."));
                    return;
                  }
                  setActiveDomain(domain.id);
                }}
                className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-start text-sm transition-colors hover:bg-muted ${activeDomain === domain.id ? "bg-muted font-medium" : ""}`}
                aria-current={activeDomain === domain.id ? "page" : undefined}
              >
                <span>{isDari ? DARI_DOMAIN_TEXT[domain.id].title : domain.title}</span>
                <ChevronRight className={`size-4 text-muted-foreground ${isRtl ? "rotate-180" : ""}`} />
              </button>
            ))}
            {filteredDomains.length === 0 && <p className="px-3 py-4 text-sm text-muted-foreground">{uiText("No matching settings sections.", "بخش تنظیماتی با این عبارت پیدا نشد.")}</p>}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <CardTitle>{activeDomain ? (isDari ? DARI_DOMAIN_TEXT[activeDomain].title : DOMAINS.find((item) => item.id === activeDomain)?.title) : uiText("Settings", "تنظیمات")}</CardTitle>
                <CardDescription>
                  {activeDomain ? (isDari ? DARI_DOMAIN_TEXT[activeDomain].description : DOMAINS.find((item) => item.id === activeDomain)?.description) : null}
                </CardDescription>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => activeDomain && void loadDomain(activeDomain)} disabled={loading || !activeDomain || (dirty && !conflict)}>
                <RefreshCw className={`me-2 size-4 ${loading ? "animate-spin" : ""}`} /> {uiText("Reload", "بارگذاری مجدد")}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
             {loading ? (
              <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground" role="status"><Loader2 className="size-4 animate-spin" /> {uiText("Loading domain settings…", "در حال بارگذاری تنظیمات بخش…")}</div>
            ) : loadError ? (
              <div className="space-y-3 py-6">
                <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">{loadError}</div>
                <Button type="button" variant="outline" onClick={() => activeDomain && void loadDomain(activeDomain)}>
                  <RefreshCw className="me-2 size-4" /> {uiText("Try again", "تلاش دوباره")}
                </Button>
              </div>
            ) : (
              <>
                {conflict && <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">{uiText("Settings were changed by another user. Reload this section before making further changes.", "تنظیمات توسط کاربر دیگری تغییر کرده‌اند. برای ادامه، آخرین نسخه را بارگذاری کنید.")}</div>}
                {saveError && <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">{saveError}</div>}
                <div className="grid gap-4 sm:grid-cols-2">
                  {(DOMAINS.find((item) => item.id === activeDomain)?.fields ?? []).map((field) => (
                    <div key={field.key} className="space-y-2">
                      <Label htmlFor={`setting-${field.key}`}>{isDari ? DARI_FIELD_LABELS[field.key] ?? field.label : field.label}</Label>
                      <Input
                        id={`setting-${field.key}`}
                        type={field.type === "number" ? "number" : "text"}
                        value={values[field.key] ?? ""}
                        placeholder={field.placeholder}
                        disabled={!canEdit}
                        aria-invalid={Boolean(fieldErrors[field.key])}
                        aria-describedby={fieldErrors[field.key] ? `setting-error-${field.key}` : undefined}
                        onChange={(event) => {
                          const nextValue = event.target.value;
                          setValues((current) => ({ ...current, [field.key]: nextValue }));
                          setSaveError(null);
                          setFieldErrors((current) => {
                            if (!current[field.key]) return current;
                            const next = { ...current };
                            delete next[field.key];
                            return next;
                          });
                        }}
                      />
                      {fieldErrors[field.key] && (
                        <p id={`setting-error-${field.key}`} role="alert" className="text-sm text-destructive">
                          {isDari ? DARI_VALIDATION_ERRORS[fieldErrors[field.key]] ?? fieldErrors[field.key] : fieldErrors[field.key]}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                  <p className="text-xs text-muted-foreground">
                    {record ? `${uiText("Version", "نسخه")} ${record.version} · ${uiText("Updated", "به‌روزرسانی")} ${formatUpdatedAt(record.updated_at, displayLocale)}` : uiText("Not configured yet", "هنوز پیکربندی نشده است")}
                  </p>
                  {canEdit && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setValues(savedValues);
                          if (activeDomain === "localization") {
                            setLocaleSettings({
                              language: savedValues.language?.trim() || "en-US",
                              direction: savedValues.direction?.trim() || "",
                            });
                          }
                          setFieldErrors({});
                          setConflict(false);
                          setSaveError(null);
                        }}
                        disabled={!dirty || saving || loading}
                      >
                        <RotateCcw className="me-2 size-4" /> {uiText("Discard", "لغو تغییرات")}
                      </Button>
                      <Button type="button" onClick={save} disabled={!dirty || saving || loading || conflict}>
                        {saving ? <Loader2 className="me-2 size-4 animate-spin" /> : <Check className="me-2 size-4" />}
                        {uiText("Save settings", "ذخیره تنظیمات")}
                      </Button>
                    </div>
                  )}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
