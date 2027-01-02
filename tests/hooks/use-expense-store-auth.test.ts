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
  setSessionExpiredListener: vi.fn(),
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

  it("restores the canonical session through the coordinated API client", async () => {
    const user = {
      id: "rust-user-refresh",
      email: "refresh-test@example.invalid",
      name: "Refresh Test",
      role: "ADMIN",
    };
    auth.me.mockResolvedValue({
      success: true,
      data: { user, permissions: { "*": true } },
    });

    await useExpenseStore.getState().checkAuth();

    expect(auth.refresh).not.toHaveBeenCalled();
    expect(auth.me).toHaveBeenCalledOnce();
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

  it("keeps a successful login when permission loading runs immediately afterward", async () => {
    const user = {
      id: "rust-user-after-login",
      email: "browser-test@example.invalid",
      name: "Browser Test",
      role: "ADMIN",
    };
    auth.login.mockResolvedValue({
      success: true,
      data: { user, token: null },
    });
    auth.me.mockResolvedValue({
      success: true,
      data: { user, permissions: { "*": true, "expenses:view": true } },
    });

    await useExpenseStore.getState().login(
      "browser-test@example.invalid",
      "test-password",
    );
    const clearsAfterLogin = token.clear.mock.calls.length;
    await vi.waitFor(() => {
      expect(auth.me).toHaveBeenCalledOnce();
      expect(useExpenseStore.getState().userPermissions).toEqual({
        "*": true,
        "expenses:view": true,
      });
    });

    expect(useExpenseStore.getState()).toMatchObject({
      user,
      isAuthenticated: true,
      isLoadingAuth: false,
    });
    expect(token.clear).toHaveBeenCalledTimes(clearsAfterLogin);
  });

  it("coalesces repeated session checks while one is in flight", async () => {
    let resolveMe!: (value: unknown) => void;
    auth.me.mockImplementationOnce(
      () => new Promise((resolve) => { resolveMe = resolve; }),
    );
    auth.me.mockResolvedValue({
      success: true,
      data: { user: { id: "u" }, permissions: {} },
    });

    const first = useExpenseStore.getState().checkAuth();
    const second = useExpenseStore.getState().checkAuth();
    expect(second).toBe(first);
    resolveMe({ success: true, data: { user: { id: "u" }, permissions: {} } });
    await Promise.all([first, second]);

    expect(auth.me).toHaveBeenCalledOnce();
  });

  it("clears authentication only once when expiry is reported repeatedly", () => {
    useExpenseStore.setState({
      isAuthenticated: true,
      isLoadingAuth: false,
      user: { id: "expired-user" } as never,
      userPermissions: { "expenses:view": true },
    });

    useExpenseStore.getState().expireSession();
    expect(useExpenseStore.getState()).toMatchObject({
      isAuthenticated: false,
      isLoadingAuth: false,
      user: null,
      token: null,
      userPermissions: {},
    });
    expect(token.clear).toHaveBeenCalledTimes(1);

    useExpenseStore.getState().expireSession();
    expect(token.clear).toHaveBeenCalledTimes(1);
  });

  it("preserves authentication when the session check hits an upstream error", async () => {
    const user = { id: "valid-user", email: "user@example.invalid", name: "User", role: "USER" };
    auth.me.mockRejectedValue(Object.assign(new Error("Authentication service is unavailable"), { status: 502 }));
    useExpenseStore.setState({
      isAuthenticated: true,
      isLoadingAuth: false,
      user: user as never,
    });

    await useExpenseStore.getState().checkAuth();

    expect(useExpenseStore.getState()).toMatchObject({
      isAuthenticated: true,
      isLoadingAuth: false,
      user,
    });
    expect(token.clear).not.toHaveBeenCalled();
  });

  it("clears authentication when the cookie-backed session is rejected", async () => {
    auth.me.mockRejectedValue(Object.assign(new Error("Unauthorized"), { status: 401 }));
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
