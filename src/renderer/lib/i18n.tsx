import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  appSentence,
  getActiveLocale,
  LANGUAGE_STORAGE_KEY,
  normalizeAppLanguage,
  resolveAppLanguage,
  setActiveLocale,
  subscribeLocale,
  t,
  tc,
  tMessage,
  tOwn,
  type AppLanguage,
  type AppText,
  type ResolvedLocale
} from "../../shared/i18n";
import type { AppSettings } from "../../shared/types";

export { appSentence, t, tc, tMessage, tOwn, type AppLanguage, type AppText, type ResolvedLocale };

function readBrowserSystemLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return ["en"];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    return navigator.languages;
  }
  return navigator.language ? [navigator.language] : ["en"];
}

function readStoredLanguage(): AppLanguage {
  if (typeof window === "undefined") return "system";
  try {
    return normalizeAppLanguage(window.localStorage.getItem(LANGUAGE_STORAGE_KEY));
  } catch {
    return "system";
  }
}

function applyLocaleToDocument(locale: ResolvedLocale): void {
  setActiveLocale(locale);
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
}

if (typeof window !== "undefined") {
  const initialLanguage = readStoredLanguage();
  applyLocaleToDocument(resolveAppLanguage(initialLanguage, readBrowserSystemLanguages()));
}

export interface I18nContextValue {
  language: AppLanguage;
  locale: ResolvedLocale;
  setLanguage: (next: AppLanguage) => Promise<void>;
  syncFromSettings: (settingsLanguage: AppLanguage | undefined, onSettings?: (next: AppSettings) => void) => void;
  t: typeof t;
  tc: typeof tc;
}

const I18nContext = createContext<I18nContextValue | undefined>(undefined);

export const I18nProvider = ({ children }: { children: React.ReactNode }): JSX.Element => {
  const [language, setLanguageState] = useState<AppLanguage>(readStoredLanguage);
  const [systemLanguages, setSystemLanguages] = useState<readonly string[]>(readBrowserSystemLanguages);
  const onSettingsRef = useRef<((next: AppSettings) => void) | undefined>(undefined);
  const locale = resolveAppLanguage(language, systemLanguages);

  // Apply synchronously during render so child components rendering in the same
  // commit read the updated active locale immediately.
  if (getActiveLocale() !== locale) {
    setActiveLocale(locale);
  }

  useLayoutEffect(() => {
    applyLocaleToDocument(locale);
  }, [locale]);

  useEffect(() => {
    const onLanguageChange = (): void => {
      setSystemLanguages(readBrowserSystemLanguages());
    };
    window.addEventListener("languagechange", onLanguageChange);
    return () => window.removeEventListener("languagechange", onLanguageChange);
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key === LANGUAGE_STORAGE_KEY) {
        const next = normalizeAppLanguage(event.newValue);
        setLanguageState(next);
      }
    };
    window.addEventListener("storage", onStorage);
    const offIpc = window.consensus?.onLanguageChanged?.((next) => {
      const normalized = normalizeAppLanguage(next);
      try {
        window.localStorage.setItem(LANGUAGE_STORAGE_KEY, normalized);
      } catch {
        // Ignore storage errors in restricted environments.
      }
      setLanguageState(normalized);
    });
    return () => {
      window.removeEventListener("storage", onStorage);
      offIpc?.();
    };
  }, []);

  const setLanguage = useCallback(async (raw: AppLanguage): Promise<void> => {
    const next = normalizeAppLanguage(raw);
    setLanguageState(next);
    applyLocaleToDocument(resolveAppLanguage(next, readBrowserSystemLanguages()));
    try {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors in restricted environments.
    }
    const updated = await window.consensus?.setLanguage?.(next);
    if (updated) {
      onSettingsRef.current?.(updated);
    }
  }, []);

  const syncFromSettings = useCallback((settingsLanguage: AppLanguage | undefined, onSettings?: (next: AppSettings) => void): void => {
    onSettingsRef.current = onSettings;
    if (settingsLanguage === undefined) return;
    const normalized = normalizeAppLanguage(settingsLanguage);
    setLanguageState((current) => {
      if (current !== normalized) {
        try {
          window.localStorage.setItem(LANGUAGE_STORAGE_KEY, normalized);
        } catch {
          // Ignore storage errors.
        }
      }
      return normalized;
    });
  }, []);

  const subscribedLocale = useSyncExternalStore(subscribeLocale, getActiveLocale, getActiveLocale);

  const value = useMemo<I18nContextValue>(() => ({
    language,
    locale: subscribedLocale,
    setLanguage,
    syncFromSettings,
    t,
    tc
  }), [language, subscribedLocale, setLanguage, syncFromSettings]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useLocale(): ResolvedLocale {
  return useSyncExternalStore(subscribeLocale, getActiveLocale, getActiveLocale);
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  const fallbackLocale = useLocale();
  if (context) return context;
  return {
    language: "system",
    locale: fallbackLocale,
    setLanguage: async (next: AppLanguage) => {
      applyLocaleToDocument(resolveAppLanguage(next, readBrowserSystemLanguages()));
    },
    syncFromSettings: () => undefined,
    t,
    tc
  };
}

export const AppLanguageSync = ({
  language,
  initializing,
  onSettings
}: {
  language: AppLanguage | undefined;
  initializing: boolean;
  onSettings: (next: AppSettings) => void;
}): null => {
  const { syncFromSettings } = useI18n();
  useEffect(() => {
    if (!initializing) {
      syncFromSettings(language, onSettings);
    }
  }, [initializing, language, onSettings, syncFromSettings]);
  return null;
};
