/**
 * Match a URL path against a route prefix without accepting lookalike
 * prefixes (for example, /expenses-archive for /expenses).
 */
export function matchesRoutePrefix(path: string, prefix: string): boolean {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const normalizedPrefix = prefix.startsWith("/") ? prefix : `/${prefix}`;
  return normalizedPath === normalizedPrefix || normalizedPath.startsWith(`${normalizedPrefix}/`);
}


/** Paths handled by the canonical Rust API through the BFF. */
export const RUST_ROUTE_PREFIXES = [
  "/wallets",
  "/auth",
  "/ai",
  "/me",
  "/accounts",
  "/assets",
  "/claims",
  "/company",
  "/contracts",
  "/cost-centers",
  "/contractors",
  "/expenses",
  "/inventory",
  "/journals",
  "/payments",
  "/payroll",
  "/procurement",
  "/projects",
  "/reports",
  "/employees",
  "/loans",
  "/reimbursement",
  "/machinery",
  "/settings",
  "/backup",
  "/sync",
] as const;

export function isRustRoute(path: string): boolean {
  return RUST_ROUTE_PREFIXES.some((prefix) => matchesRoutePrefix(path, prefix));
}
