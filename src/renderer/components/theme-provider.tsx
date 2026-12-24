import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_FONT_SIZE,
  DEFAULT_PRESET_ID,
  LEGACY_THEME_STORAGE_KEY,
  parseStoredAppearance,
  resolveThemeMode,
  type AppearanceContrast,
  type AppearanceFontId,
  type AppearanceFontSize,
  type AppearanceSettings,
  type AppearanceThemeMode,
  type ResolvedThemeMode,
  type ThemePaletteCustomization
} from "../../shared/appearance";
import { presetFor } from "../../shared/appearancePresets";
import { computeAppearanceTokens, type ComputedAppearanceTokens } from "../../shared/appearanceTokens";

export interface ThemeProviderValue {
  /** Resolved light/dark mode currently painted on screen. */
  theme: ResolvedThemeMode;
  toggleTheme: () => void;
  appearance: AppearanceSettings;
  setThemeMode: (mode: AppearanceThemeMode) => void;
  setContrast: (contrast: AppearanceContrast) => void;
  setFont: (font: AppearanceFontId) => void;
  setFontSize: (fontSize: AppearanceFontSize) => void;
  updateModePalette: (mode: ResolvedThemeMode, patch: Partial<ThemePaletteCustomization>) => void;
  resetModePalette: (mode: ResolvedThemeMode) => void;
  resetAppearance: () => void;
}

const ThemeProviderContext = createContext<ThemeProviderValue | undefined>(undefined);

let appearanceRevision = 0;

function readSystemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function readStoredAppearance(): AppearanceSettings {
  if (typeof window === "undefined") return DEFAULT_APPEARANCE_SETTINGS;
  try {
    return parseStoredAppearance(
      window.localStorage.getItem(APPEARANCE_STORAGE_KEY),
      window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY)
    );
  } catch {
    return DEFAULT_APPEARANCE_SETTINGS;
  }
}

export function applyAppearanceToDocument(
  appearance: AppearanceSettings,
  resolvedMode: ResolvedThemeMode
): ComputedAppearanceTokens {
  const tokens = computeAppearanceTokens(appearance, resolvedMode);
  if (typeof document === "undefined") return tokens;
  const root = document.documentElement;
  root.classList.toggle("dark", resolvedMode === "dark");
  root.dataset.theme = resolvedMode;
  root.dataset.contrast = appearance.contrast;
  root.dataset.preset = appearance[resolvedMode].preset;
  for (const key of tokens.removeKeys) {
    root.style.removeProperty(key);
  }
  for (const [key, value] of Object.entries(tokens.vars)) {
    root.style.setProperty(key, value);
  }
  appearanceRevision += 1;
  root.dataset.appearanceRev = String(appearanceRevision);
  return tokens;
}

// Apply stored appearance once before first React paint to prevent light/dark flash.
if (typeof window !== "undefined" && typeof document !== "undefined") {
  const initial = readStoredAppearance();
  applyAppearanceToDocument(initial, resolveThemeMode(initial.mode, readSystemPrefersDark()));
}

export const ThemeProvider = ({ children }: { children: React.ReactNode }): JSX.Element => {
  const [appearance, setAppearance] = useState<AppearanceSettings>(readStoredAppearance);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(readSystemPrefersDark);
  // Persist local edits and initial migration only; incoming cross-window
  // storage updates apply without writing back to localStorage.
  const shouldPersistRef = useRef(true);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent): void => setSystemPrefersDark(event.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const resolvedTheme = resolveThemeMode(appearance.mode, systemPrefersDark);

  useLayoutEffect(() => {
    const tokens = applyAppearanceToDocument(appearance, resolvedTheme);
    if (shouldPersistRef.current) {
      try {
        window.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(appearance));
        window.localStorage.setItem(LEGACY_THEME_STORAGE_KEY, resolvedTheme);
      } catch {
        // Storage may be unavailable in restricted test harnesses.
      }
    }
    shouldPersistRef.current = true;
    window.consensus?.setWindowAppearance?.({
      mode: appearance.mode,
      backgroundColor: tokens.windowBackgroundColor
    });
  }, [appearance, resolvedTheme]);

  // Synchronize appearance across app windows (main + Tasks Board) strictly
  // through APPEARANCE_STORAGE_KEY without echoing the value back to storage.
  useEffect(() => {
    const follow = (event: StorageEvent): void => {
      if (event.key === APPEARANCE_STORAGE_KEY) {
        shouldPersistRef.current = false;
        setAppearance(parseStoredAppearance(
          window.localStorage.getItem(APPEARANCE_STORAGE_KEY) ?? event.newValue,
          window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY)
        ));
      }
    };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, []);

  const setThemeMode = useCallback((mode: AppearanceThemeMode) => {
    setAppearance((current) => (current.mode === mode ? current : { ...current, mode }));
  }, []);

  const toggleTheme = useCallback(() => {
    setAppearance((current) => {
      const currentResolved = resolveThemeMode(current.mode, readSystemPrefersDark());
      return { ...current, mode: currentResolved === "dark" ? "light" : "dark" };
    });
  }, []);

  const setContrast = useCallback((contrast: AppearanceContrast) => {
    setAppearance((current) => (current.contrast === contrast ? current : { ...current, contrast }));
  }, []);

  const setFont = useCallback((font: AppearanceFontId) => {
    setAppearance((current) => (current.font === font ? current : { ...current, font }));
  }, []);

  const setFontSize = useCallback((fontSize: AppearanceFontSize) => {
    setAppearance((current) => (current.fontSize === fontSize ? current : { ...current, fontSize }));
  }, []);

  const updateModePalette = useCallback((mode: ResolvedThemeMode, patch: Partial<ThemePaletteCustomization>) => {
    setAppearance((current) => {
      const merged: ThemePaletteCustomization = {
        ...current[mode],
        ...patch
      };
      const preset = presetFor(mode, merged.preset);
      const nextPalette: ThemePaletteCustomization = {
        preset: preset.id,
        ...(merged.background && merged.background !== preset.bg ? { background: merged.background } : {}),
        ...(merged.foreground && merged.foreground !== preset.fg ? { foreground: merged.foreground } : {}),
        ...(merged.accent && merged.accent !== preset.accent ? { accent: merged.accent } : {})
      };
      return { ...current, [mode]: nextPalette };
    });
  }, []);

  const resetModePalette = useCallback((mode: ResolvedThemeMode) => {
    setAppearance((current) => ({
      ...current,
      [mode]: { preset: DEFAULT_PRESET_ID }
    }));
  }, []);

  const resetAppearance = useCallback(() => {
    setAppearance({
      ...DEFAULT_APPEARANCE_SETTINGS,
      light: { ...DEFAULT_APPEARANCE_SETTINGS.light },
      dark: { ...DEFAULT_APPEARANCE_SETTINGS.dark }
    });
  }, []);

  const value = useMemo<ThemeProviderValue>(() => ({
    theme: resolvedTheme,
    toggleTheme,
    appearance,
    setThemeMode,
    setContrast,
    setFont,
    setFontSize,
    updateModePalette,
    resetModePalette,
    resetAppearance
  }), [
    resolvedTheme,
    toggleTheme,
    appearance,
    setThemeMode,
    setContrast,
    setFont,
    setFontSize,
    updateModePalette,
    resetModePalette,
    resetAppearance
  ]);

  return <ThemeProviderContext.Provider value={value}>{children}</ThemeProviderContext.Provider>;
};

/** For a width that has to grow with the text; the usual size where nothing provides a theme. */
export const useAppearanceFontSize = (): AppearanceFontSize =>
  useContext(ThemeProviderContext)?.appearance.fontSize ?? DEFAULT_FONT_SIZE;

export function useTheme(): ThemeProviderValue {
  const value = useContext(ThemeProviderContext);
  if (!value) {
    throw new Error("useTheme must be used inside ThemeProvider.");
  }
  return value;
}
