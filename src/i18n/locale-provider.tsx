'use client';

import * as React from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { DirectionProvider } from '@radix-ui/react-direction';

import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  getMessages,
  isLocale,
  isRtl,
  type Locale,
} from './config';

interface LocaleContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  rtl: boolean;
}

const LocaleContext = React.createContext<LocaleContextValue | null>(null);

function readStoredLocale(): Locale {
  if (typeof window === 'undefined') return DEFAULT_LOCALE;
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return isLocale(stored) ? stored : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

/**
 * Client-side locale switching for the single-page app shell. Persists the
 * choice to localStorage and updates `<html lang dir>` so the whole document
 * flows RTL for Dari. `NextIntlClientProvider` supplies `useTranslations` to
 * the entire tree.
 */
export function LocaleProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = React.useState<Locale>(DEFAULT_LOCALE);
  const [messages, setMessages] = React.useState<Record<string, unknown>>(() =>
    getMessages(DEFAULT_LOCALE)
  );

  // Adopt the persisted locale after mount (avoids SSR/client mismatch):
  // the shell renders in English first, then switches if needed.
  React.useEffect(() => {
    const stored = readStoredLocale();
    if (stored !== DEFAULT_LOCALE) {
      setLocaleState(stored);
      setMessages(getMessages(stored));
    }
  }, []);

  React.useEffect(() => {
    const root = document.documentElement;
    root.lang = locale;
    root.dir = isRtl(locale) ? 'rtl' : 'ltr';
  }, [locale]);

  const setLocale = React.useCallback((next: Locale) => {
    setLocaleState(next);
    setMessages(getMessages(next));
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Storage unavailable (private mode) — the choice lasts for the session.
    }
  }, []);

  const value = React.useMemo<LocaleContextValue>(
    () => ({ locale, setLocale, rtl: isRtl(locale) }),
    [locale, setLocale]
  );

  return (
    <LocaleContext.Provider value={value}>
      {/* Radix primitives (dropdowns, popovers, selects, tooltips…) read the
          document `dir` attribute too late — they need the direction from
          context so their flip/mirroring and collision detection match the
          active locale. */}
      <DirectionProvider dir={isRtl(locale) ? 'rtl' : 'ltr'}>
        {/* The `-u-nu-latn` extension keeps ICU number placeholders ({count},
            {total}, …) on Latin digits — the app's accounting convention —
            while everything else stays Dari. Message lookup is ours, so the
            tag only affects number/date formatting. */}
        <NextIntlClientProvider
          locale={isRtl(locale) ? `${locale}-u-nu-latn` : locale}
          messages={messages}
        >
          {children}
        </NextIntlClientProvider>
      </DirectionProvider>
    </LocaleContext.Provider>
  );
}

export function useLocaleSwitcher(): LocaleContextValue {
  const ctx = React.useContext(LocaleContext);
  if (!ctx) {
    throw new Error('useLocaleSwitcher must be used within LocaleProvider');
  }
  return ctx;
}
