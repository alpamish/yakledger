// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsCenter } from "@/components/settings/settings-center";

const access = vi.hoisted(() => ({ viewFinance: true, editFinance: true, viewHr: false }));
const hasPermission = (permission: string) => {
      if (permission === "settings:finance:view") return access.viewFinance;
      if (permission === "settings:finance:edit") return access.editFinance;
      if (permission === "settings:hr:view") return access.viewHr;
      return false;
};
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ hasPermission }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("lucide-react", () => ({
  Check: () => null, ChevronRight: () => null, Loader2: () => null,
  RefreshCw: () => null, Search: () => null, Settings2: () => null, RotateCcw: () => null,
}));
vi.mock("@/components/ui/badge", () => ({
  Badge: ({ children }: React.PropsWithChildren) => <span>{children}</span>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) =>
    <button {...props}>{children}</button>,
}));
vi.mock("@/components/ui/card", () => ({
  Card: ({ children }: React.PropsWithChildren) => <section>{children}</section>,
  CardContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  CardDescription: ({ children }: React.PropsWithChildren) => <p>{children}</p>,
  CardHeader: ({ children }: React.PropsWithChildren) => <header>{children}</header>,
  CardTitle: ({ children }: React.PropsWithChildren) => <h2>{children}</h2>,
}));
vi.mock("@/components/ui/input", () => ({
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
}));
vi.mock("@/components/ui/label", () => ({
  Label: ({ children, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) =>
    <label {...props}>{children}</label>,
}));

describe("SettingsCenter", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    access.viewFinance = true;
    access.editFinance = true;
    access.viewHr = false;
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        domain: "finance",
        settings: { baseCurrency: "AFN", fiscalYearStartMonth: 1 },
        version: 1,
        updated_at: "2026-12-10T00:00:00Z",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("shows only domain sections the user may view", async () => {
    await act(async () => {
      root.render(<SettingsCenter />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Finance & accounting");
    expect(container.textContent).not.toContain("HR & payroll");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/bff/company/settings/domains/finance",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });

  it("saves settings using the loaded optimistic version", async () => {
    await act(async () => {
      root.render(<SettingsCenter />);
      await Promise.resolve();
      await Promise.resolve();
    });
    const currency = container.querySelector<HTMLInputElement>("#setting-baseCurrency");
    expect(currency?.value).toBe("AFN");
    const save = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Save settings"),
    );
    expect(save).toBeTruthy();
    await act(async () => {
      save?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/bff/company/settings/domains/finance",
      expect.objectContaining({
        method: "PUT",
        body: expect.stringContaining('"expected_version":1'),
      }),
    );
  });

  it("does not render the editor when the user lacks edit permission", async () => {
    access.editFinance = false;
    await act(async () => {
      root.render(<SettingsCenter />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector<HTMLInputElement>("#setting-baseCurrency")?.disabled).toBe(true);
    expect(container.textContent).not.toContain("Save settings");
  });
});
