import { DARK_THEME_PRESETS, LIGHT_THEME_PRESETS } from "./appearancePresets";

export type AppearanceThemeMode = "system" | "light" | "dark";
export type ResolvedThemeMode = "light" | "dark";
export type AppearanceContrast = "default" | "strong";
export type AppearanceFontId = "inter" | "system" | "jetbrains-mono";
export type AppearanceFontSize = 12 | 13 | 14 | 15 | 16 | 18;

export interface ThemePaletteCustomization {
  preset: string;
  background?: string;
  foreground?: string;
  accent?: string;
}

export interface AppearanceSettings {
  mode: AppearanceThemeMode;
  contrast: AppearanceContrast;
  font: AppearanceFontId;
  fontSize: AppearanceFontSize;
  light: ThemePaletteCustomization;
  dark: ThemePaletteCustomization;
}

export interface WindowAppearanceSync {
  mode: AppearanceThemeMode;
  backgroundColor: string;
}

export interface AppearanceFontOption {
  id: AppearanceFontId;
  label: string;
  stack: string;
}

export const APPEARANCE_STORAGE_KEY = "accordagents-appearance";
export const LEGACY_THEME_STORAGE_KEY = "accordagents-theme";
export const DEFAULT_PRESET_ID = "accord";
export const DEFAULT_FONT_SIZE: AppearanceFontSize = 14;

export const APPEARANCE_FONTS: readonly AppearanceFontOption[] = [
  {
    id: "inter",
    label: "Inter",
    stack: '"Inter Variable", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
  },
  {
    id: "system",
    label: "System",
    stack: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
  },
  {
    id: "jetbrains-mono",
    label: "JetBrains Mono",
    stack: '"JetBrains Mono Variable", ui-monospace, "SF Mono", Menlo, Consolas, monospace'
  }
];

export const APPEARANCE_FONT_SIZES: readonly AppearanceFontSize[] = [12, 13, 14, 15, 16, 18];

export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  mode: "system",
  contrast: "default",
  font: "inter",
  fontSize: DEFAULT_FONT_SIZE,
  light: { preset: DEFAULT_PRESET_ID },
  dark: { preset: DEFAULT_PRESET_ID }
};

const VALID_LIGHT_PRESET_IDS = new Set(LIGHT_THEME_PRESETS.map((preset) => preset.id));
const VALID_DARK_PRESET_IDS = new Set(DARK_THEME_PRESETS.map((preset) => preset.id));
const VALID_FONT_IDS = new Set<string>(APPEARANCE_FONTS.map((font) => font.id));
const VALID_FONT_SIZES = new Set<number>(APPEARANCE_FONT_SIZES);

/** Normalize #rgb, #rrggbb, rgb, or rrggbb into lowercase #rrggbb. */
export function normalizeHexColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [r, g, b] = trimmed.toLowerCase().split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) {
    return `#${trimmed.toLowerCase()}`;
  }
  return undefined;
}

function sanitizeCustomization(raw: unknown, mode: ResolvedThemeMode): ThemePaletteCustomization {
  const validIds = mode === "dark" ? VALID_DARK_PRESET_IDS : VALID_LIGHT_PRESET_IDS;
  if (!raw || typeof raw !== "object") {
    return { preset: DEFAULT_PRESET_ID };
  }
  const value = raw as Record<string, unknown>;
  const preset = typeof value.preset === "string" && validIds.has(value.preset) ? value.preset : DEFAULT_PRESET_ID;
  const background = normalizeHexColor(value.background);
  const foreground = normalizeHexColor(value.foreground);
  const accent = normalizeHexColor(value.accent);
  return {
    preset,
    ...(background ? { background } : {}),
    ...(foreground ? { foreground } : {}),
    ...(accent ? { accent } : {})
  };
}

export function sanitizeAppearanceSettings(
  raw: unknown,
  legacyTheme?: string | null
): AppearanceSettings {
  if (!raw || typeof raw !== "object") {
    const migratedMode: AppearanceThemeMode = legacyTheme === "dark"
      ? "dark"
      : legacyTheme === "light"
        ? "light"
        : DEFAULT_APPEARANCE_SETTINGS.mode;
    return {
      ...DEFAULT_APPEARANCE_SETTINGS,
      mode: migratedMode,
      light: { ...DEFAULT_APPEARANCE_SETTINGS.light },
      dark: { ...DEFAULT_APPEARANCE_SETTINGS.dark }
    };
  }
  const value = raw as Record<string, unknown>;
  const mode: AppearanceThemeMode = value.mode === "light" || value.mode === "dark" || value.mode === "system"
    ? value.mode
    : DEFAULT_APPEARANCE_SETTINGS.mode;
  const contrast: AppearanceContrast = value.contrast === "strong" ? "strong" : "default";
  const font: AppearanceFontId = typeof value.font === "string" && VALID_FONT_IDS.has(value.font)
    ? value.font as AppearanceFontId
    : DEFAULT_APPEARANCE_SETTINGS.font;
  const fontSize: AppearanceFontSize = typeof value.fontSize === "number" && VALID_FONT_SIZES.has(value.fontSize)
    ? value.fontSize as AppearanceFontSize
    : DEFAULT_FONT_SIZE;
  return {
    mode,
    contrast,
    font,
    fontSize,
    light: sanitizeCustomization(value.light, "light"),
    dark: sanitizeCustomization(value.dark, "dark")
  };
}

export function parseStoredAppearance(
  rawJson: string | null | undefined,
  legacyTheme?: string | null
): AppearanceSettings {
  if (!rawJson) {
    return sanitizeAppearanceSettings(undefined, legacyTheme);
  }
  try {
    return sanitizeAppearanceSettings(JSON.parse(rawJson), legacyTheme);
  } catch {
    return sanitizeAppearanceSettings(undefined, legacyTheme);
  }
}

export function resolveThemeMode(mode: AppearanceThemeMode, systemPrefersDark: boolean): ResolvedThemeMode {
  if (mode === "light" || mode === "dark") return mode;
  return systemPrefersDark ? "dark" : "light";
}

export function fontOptionFor(id: AppearanceFontId): AppearanceFontOption {
  return APPEARANCE_FONTS.find((font) => font.id === id) ?? APPEARANCE_FONTS[0];
}

export function isDefaultModeCustomization(customization: ThemePaletteCustomization): boolean {
  return customization.preset === DEFAULT_PRESET_ID
    && !customization.background
    && !customization.foreground
    && !customization.accent;
}

export function isDefaultAppearance(settings: AppearanceSettings): boolean {
  return settings.mode === DEFAULT_APPEARANCE_SETTINGS.mode
    && settings.contrast === DEFAULT_APPEARANCE_SETTINGS.contrast
    && settings.font === DEFAULT_APPEARANCE_SETTINGS.font
    && settings.fontSize === DEFAULT_APPEARANCE_SETTINGS.fontSize
    && isDefaultModeCustomization(settings.light)
    && isDefaultModeCustomization(settings.dark);
}
