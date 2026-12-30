import type { ResolvedThemeMode } from "./appearance";
import { DARK_THEME_PRESETS } from "./appearanceDarkPresets";
import { LIGHT_THEME_PRESETS } from "./appearanceLightPresets";
import type { AppText } from "./i18n/appText";

export { DARK_THEME_PRESETS, LIGHT_THEME_PRESETS };

export interface ThemeCodePalette {
  keyword: string;
  string: string;
  number: string;
  comment: string;
  fn: string;
  type: string;
  property: string;
  meta: string;
  invalid: string;
}

export interface ThemeStatusPalette {
  success: string;
  warning: string;
  danger: string;
  info: string;
}

export interface ThemeTerminalAnsi {
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

export interface AppearanceThemePreset {
  id: string;
  name: string;
  mode: ResolvedThemeMode;
  license: "Apache-2.0" | "MIT";
  bg: string;
  bgSidebar: string;
  bgPanel: string;
  bgSubtle: string;
  bgMuted: string;
  bgElevated: string;
  fg: string;
  accent: string;
  /** Optional softer tint accent used in dark mode for links, focus rings, and selections. */
  accentUi?: string;
  codeBg?: string;
  code: ThemeCodePalette;
  status: ThemeStatusPalette;
  terminal: {
    bg?: string;
    fg?: string;
    ansi: ThemeTerminalAnsi;
  };
}

export interface AccentSwatch {
  id: string;
  label: AppText;
  light: string;
  dark: string;
}

export const ACCENT_SWATCHES: readonly AccentSwatch[] = [
  { id: "violet", label: "Accord Violet", light: "#7357d0", dark: "#7357d0" },
  { id: "blue", label: "Blue", light: "#2563eb", dark: "#60a5fa" },
  { id: "sky", label: "Cyan", light: "#0284c7", dark: "#38bdf8" },
  { id: "emerald", label: "Emerald", light: "#059669", dark: "#34d399" },
  { id: "amber", label: "Amber", light: "#d97706", dark: "#f59e0b" },
  { id: "orange", label: "Orange", light: "#ea580c", dark: "#fb923c" },
  { id: "rose", label: "Rose", light: "#e11d48", dark: "#fb7185" },
  { id: "pink", label: "Pink", light: "#c026d3", dark: "#e879f9" }
];

export function presetsForMode(mode: ResolvedThemeMode): readonly AppearanceThemePreset[] {
  return mode === "dark" ? DARK_THEME_PRESETS : LIGHT_THEME_PRESETS;
}

export function presetFor(mode: ResolvedThemeMode, id: string): AppearanceThemePreset {
  const list = presetsForMode(mode);
  return list.find((preset) => preset.id === id) ?? list[0];
}
