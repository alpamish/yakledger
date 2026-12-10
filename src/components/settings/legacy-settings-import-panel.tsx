"use client";

import { useState } from "react";
import { toast } from "sonner";
import { AlertCircle, CheckCircle2, RefreshCw, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { usePermissions } from "@/hooks/use-permissions";
import {
  legacySettingsImportApi,
  type LegacySettingsImportPreview,
  type LegacySettingsImportResult,
} from "@/services/legacy-settings-import";

export function LegacySettingsImportPanel() {
  const { hasPermission } = usePermissions();
  const canImport = hasPermission("company:edit") && hasPermission("settings:edit");
  const [preview, setPreview] = useState<LegacySettingsImportPreview | null>(null);
  const [result, setResult] = useState<LegacySettingsImportResult | null>(null);
  const [busy, setBusy] = useState<"preview" | "apply" | null>(null);

  if (!canImport) return null;

  async function runPreview() {
    setBusy("preview");
    setResult(null);
    try {
      const next = await legacySettingsImportApi.preview();
      setPreview(next);
      toast.success("Legacy settings preview completed. No data was changed.");
    } catch (error) {
      setPreview(null);
      toast.error(error instanceof Error ? error.message : "Could not preview legacy settings.");
    } finally {
      setBusy(null);
    }
  }

  async function applyImport() {
    if (!preview || preview.result.status !== "dry_run") return;
    setBusy("apply");
    try {
      const applied = await legacySettingsImportApi.apply(preview);
      setResult(applied);
      toast.success(
        applied.status === "already_applied"
          ? "This exact legacy settings source was already imported."
          : "Legacy company settings imported into Rust successfully.",
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not apply legacy settings import.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <RefreshCw className="size-5" />
          Legacy settings migration
        </CardTitle>
        <CardDescription>
          Preview the current Prisma AppSettings row and, only after review, import it into this company’s Rust profile. Preview is read-only; apply is a separate, explicit action.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={runPreview} disabled={busy !== null}>
            <RefreshCw className={`mr-2 size-4 ${busy === "preview" ? "animate-spin" : ""}`} />
            {busy === "preview" ? "Previewing…" : "Preview migration"}
          </Button>
          {preview && preview.result.status === "dry_run" && (
            <Button type="button" onClick={applyImport} disabled={busy !== null}>
              <Upload className="mr-2 size-4" />
              {busy === "apply" ? "Applying…" : preview.result.conflicts.length > 0 ? "Apply reviewed overwrite" : "Apply import"}
            </Button>
          )}
        </div>

        {preview && (
          <div className="rounded-md border p-3 text-sm">
            <div className="flex items-center gap-2 font-medium">
              <CheckCircle2 className="size-4 text-emerald-600" />
              Read-only preview complete
            </div>
            <p className="mt-1 text-muted-foreground">
              Source hash: <code>{preview.result.source_hash}</code>
            </p>
            <p className="mt-1">
              Company version {preview.result.company_version}
              {preview.result.settings_updated_at
                ? ` · Settings updated ${new Date(preview.result.settings_updated_at).toLocaleString()}`
                : " · No Rust settings row exists yet"}
            </p>
            {preview.result.conflicts.length > 0 ? (
              <div className="mt-3">
                <p className="flex items-center gap-2 font-medium text-amber-700">
                  <AlertCircle className="size-4" />
                  Existing Rust values would be overwritten:
                </p>
                <ul className="mt-1 list-inside list-disc text-muted-foreground">
                  {preview.result.conflicts.map((field) => <li key={field}>{field}</li>)}
                </ul>
                <p className="mt-2 text-xs text-muted-foreground">
                  Applying requires the separate button above. The importer checks versions again and records an audit event.
                </p>
              </div>
            ) : (
              <p className="mt-2 text-muted-foreground">No conflicting non-empty Rust values were found.</p>
            )}
          </div>
        )}

        {result && (
          <p className="rounded-md border p-3 text-sm">
            Import result: <strong>{result.status}</strong>. Company version is now {result.company_version}.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
