import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  me: vi.fn(),
  login: vi.fn(),
  register: vi.fn(),
  logout: vi.fn(),
  refresh: vi.fn(),
}));
const token = vi.hoisted(() => ({
  get: vi.fn(() => null as string | null),
  set: vi.fn(),
  clear: vi.fn(),
}));

vi.mock("@/services/api", () => ({
  authApi: auth,
  expensesApi: {},
  getToken: token.get,
  setToken: token.set,
  clearToken: token.clear,
}));

import { useExpenseStore } from "@/hooks/use-expense-store";

describe("cookie-backed auth store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    token.get.mockReturnValue(null);
    useExpenseStore.setState({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoadingAuth: true,
      userPermissions: {},
    });
  });

  it("restores an authenticated session without a localStorage token", async () => {
    const user = {
      id: "rust-user-1",
      email: "browser-test@example.invalid",
      name: "Browser Test",
      role: "USER",
    };
    auth.me.mockResolvedValue({
      success: true,
      data: { user, permissions: { "projects:view": true } },
    });

    await useExpenseStore.getState().checkAuth();

    expect(auth.me).toHaveBeenCalledOnce();
    expect(useExpenseStore.getState()).toMatchObject({
      user,
      token: null,
      isAuthenticated: true,
      isLoadingAuth: false,
      userPermissions: { "projects:view": true },
    });
  });

  it("rotates a valid refresh cookie when restoring an expired access session", async () => {
    const user = {
      id: "rust-user-refresh",
      email: "refresh-test@example.invalid",
      name: "Refresh Test",
      role: "ADMIN",
    };
    auth.me
      .mockRejectedValueOnce(Object.assign(new Error("Unauthorized"), { status: 401 }))
      .mockResolvedValueOnce({
        success: true,
        data: { user, permissions: { "*": true } },
      });
    auth.refresh.mockResolvedValue({
      user_id: user.id,
      company_id: "company-1",
    });

    await useExpenseStore.getState().checkAuth();

    expect(auth.refresh).toHaveBeenCalledOnce();
    expect(auth.me).toHaveBeenCalledTimes(2);
    expect(useExpenseStore.getState()).toMatchObject({
      user,
      isAuthenticated: true,
      isLoadingAuth: false,
    });
  });

  it("does not let a stale unauthenticated check erase a successful login", async () => {
    const user = {
      id: "rust-user-after-login",
      email: "browser-test@example.invalid",
      name: "Browser Test",
      role: "ADMIN",
    };
    let rejectInitialCheck!: (error: Error) => void;
    auth.me.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectInitialCheck = reject; }),
    );
    auth.me.mockResolvedValue({
      success: true,
      data: { user, permissions: { "*": true, "expenses:view": true } },
    });
    auth.login.mockResolvedValue({
      success: true,
      data: { user, token: null },
    });

    const initialCheck = useExpenseStore.getState().checkAuth();
    await Promise.resolve();
    await useExpenseStore.getState().login("browser-test@example.invalid", "test-password");

    // The first /auth/me began before login and returns late with a 401.
    rejectInitialCheck(new Error("Unauthorized"));
    await initialCheck;

    expect(useExpenseStore.getState()).toMatchObject({
      user,
      isAuthenticated: true,
      isLoadingAuth: false,
    });
  });

  it("loads permissions through the canonical cookie-backed session endpoint", async () => {
    auth.me.mockResolvedValue({
      success: true,
      data: {
        user: { id: "rust-user-2" },
        permissions: { "projects:view": true, "projects:edit": false },
      },
    });

    await useExpenseStore.getState().fetchPermissions();

    expect(auth.me).toHaveBeenCalledOnce();
    expect(useExpenseStore.getState().userPermissions).toEqual({
      "projects:view": true,
      "projects:edit": false,
    });
  });

  it("clears authentication when the cookie-backed session is rejected", async () => {
    auth.me.mockRejectedValue(new Error("Unauthorized"));
    useExpenseStore.setState({
      isAuthenticated: true,
      isLoadingAuth: false,
      user: { id: "expired-user" } as never,
    });

    await useExpenseStore.getState().checkAuth();

    expect(useExpenseStore.getState()).toMatchObject({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoadingAuth: false,
    });
    expect(token.clear).toHaveBeenCalled();
  });
});
