import { useEffect, useRef } from "react";
import {
  isTabActive,
  isTabVisible,
  subscribeRefresh,
  LIVE_REFRESH_POLL_MS,
} from "@/lib/live-refresh";
import { useSectionActive } from "@/components/layout/section-active";

/**
 * Keep a page's data fresh without a manual reload.
 *
 * - Fetches immediately on mount.
 * - Refetches instantly whenever `emitRefresh()` fires in-app (e.g. a record
 *   was approved/rejected on the Approvals page).
 * - Polls every `pollMs` — but ONLY while the tab is visible AND focused AND
 *   the section the hook lives in is the active one. With keep-alive tab
 *   switching, hidden sections stay mounted but never poll or refetch; when a
 *   section becomes active again its data refetches immediately.
 */
export function useLiveRefresh(
  refetch: () => void,
  pollMs = 15_000,
  options?: { fetchOnMount?: boolean; enabled?: boolean }
): void {
  const refetchRef = useRef(refetch);
  refetchRef.current = refetch;
  const fetchOnMount = options?.fetchOnMount ?? true;
  const enabled = options?.enabled ?? true;

  const sectionActive = useSectionActive();
  const sectionActiveRef = useRef(sectionActive);
  sectionActiveRef.current = sectionActive;

  // Refetch once when this section becomes the active one again (first mount
  // is handled by fetchOnMount, so only transitions trigger a fetch here).
  const prevSectionActiveRef = useRef(sectionActive);
  useEffect(() => {
    if (sectionActive && !prevSectionActiveRef.current) {
      refetchRef.current();
    }
    prevSectionActiveRef.current = sectionActive;
  }, [sectionActive]);

  useEffect(() => {
    // When disabled (e.g. Edit Mode is on and a poll would clobber unsaved
    // inline edits), attach nothing at all.
    if (!enabled) return;

    if (fetchOnMount && sectionActiveRef.current) {
      refetchRef.current();
    }

    const unsubscribe = subscribeRefresh(() => {
      if (sectionActiveRef.current) {
        refetchRef.current();
      }
    });

    let interval: ReturnType<typeof setInterval> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearPolling = () => {
      if (interval !== null) {
        clearInterval(interval);
        interval = null;
      }
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const shouldFetch = () => isTabActive() && sectionActiveRef.current;

    const startPolling = () => {
      clearPolling();
      interval = setInterval(() => {
        if (shouldFetch()) {
          refetchRef.current();
        }
      }, pollMs ?? LIVE_REFRESH_POLL_MS);
    };

    const handleActive = () => {
      if (shouldFetch()) {
        refetchRef.current();
        startPolling();
      } else {
        clearPolling();
      }
    };

    const handleVisibility = () => {
      if (isTabVisible() && sectionActiveRef.current) {
        refetchRef.current();
        startPolling();
      } else {
        clearPolling();
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", handleActive);
    window.addEventListener("blur", handleActive);

    if (isTabActive()) {
      startPolling();
    }

    return () => {
      unsubscribe();
      clearPolling();
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", handleActive);
      window.removeEventListener("blur", handleActive);
    };
  }, [pollMs, enabled]);
}