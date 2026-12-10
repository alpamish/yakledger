// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectsPage } from "@/components/projects/projects-page";

const access = vi.hoisted(() => ({ canView: false }));
const api = vi.hoisted(() => ({
  costCenterList: vi.fn().mockResolvedValue([]),
  projectList: vi.fn().mockResolvedValue([]),
  memberList: vi.fn().mockResolvedValue([]),
  usersList: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) =>
      permission === "projects:view" ? access.canView : false,
  }),
}));
vi.mock("@/services/api", () => ({
  costCentersApi: { list: api.costCenterList },
  projectsApi: { list: api.projectList, listMembers: api.memberList },
  usersApi: { getAll: api.usersList },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("lucide-react", () => ({
  FolderKanban: () => null, Plus: () => null, RefreshCw: () => null,
  Save: () => null, Users: () => null, X: () => null,
}));
vi.mock("@/components/ui/badge", () => ({ Badge: ({ children }: React.PropsWithChildren) => <span>{children}</span> }));
vi.mock("@/components/ui/button", () => ({ Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props}>{children}</button> }));
vi.mock("@/components/ui/card", () => ({
  Card: ({ children }: React.PropsWithChildren) => <section>{children}</section>,
  CardContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  CardDescription: ({ children }: React.PropsWithChildren) => <p>{children}</p>,
  CardHeader: ({ children }: React.PropsWithChildren) => <header>{children}</header>,
  CardTitle: ({ children }: React.PropsWithChildren) => <h2>{children}</h2>,
}));
vi.mock("@/components/ui/input", () => ({ Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} /> }));
vi.mock("@/components/ui/label", () => ({ Label: ({ children, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) => <label {...props}>{children}</label> }));
vi.mock("@/components/ui/textarea", () => ({ Textarea: (props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...props} /> }));

describe("ProjectsPage cost-center loading authorization", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    access.canView = false;
    api.costCenterList.mockClear();
    api.projectList.mockClear();
    api.memberList.mockClear();
    api.usersList.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("does not request the cost-center catalogue for a user without projects:view", async () => {
    await act(async () => root.render(<ProjectsPage />));
    expect(container.textContent).toContain("You do not have permission to view projects.");
    expect(api.costCenterList).not.toHaveBeenCalled();
    expect(api.projectList).not.toHaveBeenCalled();
  });

  it("loads cost centers when projects:view is granted", async () => {
    access.canView = true;
    await act(async () => {
      root.render(<ProjectsPage />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.costCenterList).toHaveBeenCalledTimes(1);
    expect(api.projectList).toHaveBeenCalledTimes(1);
  });
});
