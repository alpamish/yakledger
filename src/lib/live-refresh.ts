export const REFRESH_EVENT = "yakledger:refresh";

/**
 * Shared polling cadences for all live-refresh consumers. Pages should use
 * these instead of ad-hoc literals so the whole app polls in one rhythm.
 */
export const LIVE_REFRESH_POLL_MS = 15_000;
/** Slower cadence for heavy pages that don't need tight freshness. */
export const LIVE_REFRESH_SLOW_POLL_MS = 60_000;

export function emitRefresh(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
}

export function subscribeRefresh(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => callback();
  window.addEventListener(REFRESH_EVENT, handler);
  return () => window.removeEventListener(REFRESH_EVENT, handler);
}

export function isTabVisible(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden" && !document.hidden;
}

export function isTabFocused(): boolean {
  if (typeof document === "undefined") return true;
  return document.hasFocus();
}

export function isTabActive(): boolean {
  return isTabVisible() && isTabFocused();
}