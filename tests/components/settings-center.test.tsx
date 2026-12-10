// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsCenter } from "@/components/settings/settings-center";

const access = vi.hoisted(() => ({ viewFinance: true, editFinance: true, viewHr: false, viewLocalization: false }));
const hasPermission = (permission: string) => {
      if (permission === "settings:finance:view") return access.viewFinance;
      if (permission === "settings:finance:edit") return access.editFinance;
      if (permission === "settings:hr:view") return access.viewHr;
      if (permission === "settings:localization:view") return access.viewLocalization;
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
    access.viewLocalization = false;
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
    await act(async () => {
      if (currency) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(currency, "USD");
        currency.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const save = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Save settings"),
    );
    expect(save).toBeTruthy();
    expect(save?.disabled).toBe(false);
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

  it("filters configuration sections with the search box", async () => {
    access.viewHr = true;
    await act(async () => {
      root.render(<SettingsCenter />);
      await Promise.resolve();
      await Promise.resolve();
    });
    const search = container.querySelector<HTMLInputElement>('input[aria-label="Search settings sections"]');
    expect(search).toBeTruthy();
    await act(async () => {
      if (search) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(search, "payroll");
        search.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const navigationButtons = [...container.querySelectorAll("button")].map((button) => button.textContent ?? "");
    expect(navigationButtons.some((label) => label.includes("HR & payroll"))).toBe(true);
    expect(navigationButtons.some((label) => label.includes("Finance & accounting"))).toBe(false);
  });

  it("enables discard after edits and restores the saved value", async () => {
    await act(async () => {
      root.render(<SettingsCenter />);
      await Promise.resolve();
      await Promise.resolve();
    });
    const currency = container.querySelector<HTMLInputElement>("#setting-baseCurrency");
    expect(currency?.value).toBe("AFN");
    await act(async () => {
      if (currency) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(currency, "USD");
        currency.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const discard = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Discard"));
    expect(discard).toBeTruthy();
    expect(discard?.disabled).toBe(false);
    await act(async () => {
      discard?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(currency?.value).toBe("AFN");
  });

  it("shows field-level validation errors and blocks invalid saves", async () => {
    await act(async () => {
      root.render(<SettingsCenter />);
      await Promise.resolve();
      await Promise.resolve();
    });
    const currency = container.querySelector<HTMLInputElement>("#setting-baseCurrency");
    expect(currency?.value).toBe("AFN");
    await act(async () => {
      if (currency) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(currency, "A1");
        currency.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const save = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Save settings"),
    );
    await act(async () => {
      save?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(currency?.getAttribute("aria-invalid")).toBe("true");
    expect(container.textContent).toContain("Enter a 3-letter currency code.");
    expect(fetchMock.mock.calls.some((call) => call[1]?.method === "PUT")).toBe(false);
  });


  it("applies RTL direction and the configured locale to the localization section", async () => {
    access.viewFinance = false;
    access.viewLocalization = true;
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        domain: "localization",
        settings: { defaultCurrency: "AFN", direction: "rtl", language: "fa-AF" },
        version: 2,
        updated_at: "2026-12-10T00:00:00Z",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => {
      root.render(<SettingsCenter />);
      await Promise.resolve();
      await Promise.resolve();
    });
    const section = container.querySelector('section[lang="fa-AF"]');
    expect(section?.getAttribute("dir")).toBe("rtl");
    expect(section?.getAttribute("lang")).toBe("fa-AF");
    expect(container.textContent).toContain("واحد پول پیش‌فرض");
  });

  it("shows a recoverable inline error when loading settings fails", async () => {
    fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      clone: () => ({ json: async () => ({ title: "Settings service unavailable" }) }),
    });
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => {
      root.render(<SettingsCenter />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Settings service unavailable");
    expect(container.querySelector('[role="alert"]')).toBeTruthy();
    expect([...container.querySelectorAll("button")].some((button) => button.textContent?.includes("Try again"))).toBe(true);
  });


  it("infers RTL when the selected locale is Dari or Pashto and direction is unset", async () => {
    access.viewFinance = false;
    access.viewLocalization = true;
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        domain: "localization",
        settings: { defaultCurrency: "AFN", language: "ps-AF" },
        version: 1,
        updated_at: "2026-12-10T00:00:00Z",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => {
      root.render(<SettingsCenter />);
      await Promise.resolve();
      await Promise.resolve();
    });
    const section = container.querySelector('section[aria-label="Settings Center"]');
    expect(section?.getAttribute("dir")).toBe("rtl");
    expect(section?.getAttribute("lang")).toBe("ps-AF");
  });

  it("shows a save failure inline and keeps the edited value available", async () => {
    await act(async () => {
      root.render(<SettingsCenter />);
      await Promise.resolve();
      await Promise.resolve();
    });
    const currency = container.querySelector<HTMLInputElement>("#setting-baseCurrency");
    await act(async () => {
      if (currency) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(currency, "USD");
        currency.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 503,
      clone: () => ({ json: async () => ({ detail: "Settings service temporarily unavailable" }) }),
    });
    const save = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Save settings"));
    await act(async () => {
      save?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Settings service temporarily unavailable");
    expect(currency?.value).toBe("USD");
  });

  it("blocks saving after a version conflict until the section is reloaded or discarded", async () => {
    await act(async () => {
      root.render(<SettingsCenter />);
      await Promise.resolve();
      await Promise.resolve();
    });
    const currency = container.querySelector<HTMLInputElement>("#setting-baseCurrency");
    await act(async () => {
      if (currency) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(currency, "USD");
        currency.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    fetchMock.mockResolvedValueOnce({ ok: false, status: 409 });
    const save = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Save settings"));
    await act(async () => {
      save?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Settings were changed by another user");
    expect(save?.disabled).toBe(true);
  });


  it("keeps the saved Dari locale and RTL layout across other settings domains", async () => {
    access.viewLocalization = true;
    fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith("/localization")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            domain: "localization",
            settings: { language: "fa-AF", direction: "rtl" },
            version: 1,
            updated_at: "2026-12-10T00:00:00Z",
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          domain: "finance",
          settings: { baseCurrency: "AFN" },
          version: 3,
          updated_at: "2026-12-10T00:00:00Z",
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => {
      root.render(<SettingsCenter />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const financeButton = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("مالی و حسابداری"));
    await act(async () => {
      financeButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    const section = container.querySelector('section[aria-label="مرکز تنظیمات"]');
    expect(section?.getAttribute("dir")).toBe("rtl");
    expect(section?.getAttribute("lang")).toBe("fa-AF");
    expect(container.textContent).toContain("ارز پایه");
  });

  it("prevents switching sections while unsaved changes would be lost", async () => {
    access.viewHr = true;
    await act(async () => {
      root.render(<SettingsCenter />);
      await Promise.resolve();
      await Promise.resolve();
    });
    const currency = container.querySelector<HTMLInputElement>("#setting-baseCurrency");
    await act(async () => {
      if (currency) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(currency, "USD");
        currency.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const hrButton = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("HR & payroll"));
    await act(async () => {
      hrButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Finance & accounting");
    expect(container.textContent).not.toContain("Payroll period");
    expect(currency?.value).toBe("USD");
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
