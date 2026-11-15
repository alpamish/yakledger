'use client';

import * as React from 'react';

/**
 * Reports whether the section a component lives in is the currently visible
 * one. Used to pause background work (e.g. live-refresh polling) in sections
 * that stay mounted — but hidden — for keep-alive tab switching.
 *
 * Defaults to `true` when no provider is above the consumer, so pages rendered
 * outside the keep-alive shell (e.g. auth) keep their current behaviour.
 */
const SectionActiveContext = React.createContext<boolean | null>(null);

export function SectionActiveProvider({
  active,
  children,
}: {
  active: boolean;
  children: React.ReactNode;
}) {
  const value = React.useMemo(() => active, [active]);
  return (
    <SectionActiveContext.Provider value={value}>
      {children}
    </SectionActiveContext.Provider>
  );
}

export function useSectionActive(): boolean {
  return React.useContext(SectionActiveContext) ?? true;
}
