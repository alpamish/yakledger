/**
 * Match a URL path against a route prefix without accepting lookalike
 * prefixes (for example, /expenses-archive for /expenses).
 */
export function matchesRoutePrefix(path: string, prefix: string): boolean {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const normalizedPrefix = prefix.startsWith("/") ? prefix : `/${prefix}`;
  return normalizedPath === normalizedPrefix || normalizedPath.startsWith(`${normalizedPrefix}/`);
}
