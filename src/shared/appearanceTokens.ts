import {
  DEFAULT_FONT_SIZE,
  DEFAULT_PRESET_ID,
  fontOptionFor,
  type AppearanceSettings,
  type ResolvedThemeMode
} from "./appearance";
import { presetFor } from "./appearancePresets";

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

/** All CSS variables that theme presets or overrides may write on :root. */
export const APPEARANCE_COLOR_CSS_VARS = [
  "--ui-bg",
  "--ui-bg-sidebar",
  "--ui-bg-panel",
  "--ui-bg-subtle",
  "--ui-bg-muted",
  "--ui-bg-elevated",
  "--ui-border-subtle",
  "--ui-border",
  "--ui-border-strong",
  "--ui-scrollbar",
  "--ui-text",
  "--ui-text-2",
  "--ui-text-3",
  "--ui-text-disabled",
  "--ui-primary",
  "--ui-primary-hover",
  "--ui-primary-fg",
  "--ui-select-bg",
  "--ui-select-fg",
  "--ui-row-hover",
  "--ui-row-active",
  "--ui-card-hover-bg",
  "--ui-card-hover-border",
  "--ui-focus",
  "--ui-focus-ring",
  "--ui-link",
  "--ui-success",
  "--ui-warning",
  "--ui-danger",
  "--ui-info",
  "--ui-code-bg",
  "--ui-tooltip-bg",
  "--ui-tooltip-fg",
  "--chat-artifact-note-bg",
  "--app-toggle-off",
  "--app-toggle-knob",
  "--app-accent-border",
  "--app-code-keyword",
  "--app-code-string",
  "--app-code-number",
  "--app-code-comment",
  "--app-code-function",
  "--app-code-type",
  "--app-code-property",
  "--app-code-meta",
  "--app-code-invalid",
  "--app-code-selection",
  "--app-code-cursor",
  "--app-success",
  "--app-success-soft",
  "--app-success-border",
  "--app-warning",
  "--app-warning-soft",
  "--app-warning-border",
  "--app-danger",
  "--app-danger-soft",
  "--app-danger-border",
  "--app-info",
  "--app-info-strong",
  "--app-info-soft",
  "--app-info-border",
  "--app-info-fg",
  "--app-status-neutral-text",
  "--app-status-neutral-bg",
  "--app-status-neutral-border",
  "--app-status-info-text",
  "--app-status-info-bg",
  "--app-status-info-border",
  "--app-status-success-text",
  "--app-status-success-bg",
  "--app-status-success-border",
  "--app-status-warning-text",
  "--app-status-warning-bg",
  "--app-status-warning-border",
  "--app-status-danger-text",
  "--app-status-danger-bg",
  "--app-status-danger-border",
  "--app-status-muted-text",
  "--app-status-muted-bg",
  "--app-status-muted-border",
  "--app-avatar-bg",
  "--app-avatar-border",
  "--destructive",
  "--chart-1",
  "--app-terminal-bg",
  "--app-terminal-fg",
  "--app-terminal-cursor",
  "--app-terminal-selection",
  "--app-terminal-black",
  "--app-terminal-red",
  "--app-terminal-green",
  "--app-terminal-yellow",
  "--app-terminal-blue",
  "--app-terminal-magenta",
  "--app-terminal-cyan",
  "--app-terminal-white",
  "--app-terminal-bright-black",
  "--app-terminal-bright-red",
  "--app-terminal-bright-green",
  "--app-terminal-bright-yellow",
  "--app-terminal-bright-blue",
  "--app-terminal-bright-magenta",
  "--app-terminal-bright-cyan",
  "--app-terminal-bright-white"
] as const;

export interface ComputedAppearanceTokens {
  vars: Record<string, string>;
  removeKeys: string[];
  windowBackgroundColor: string;
  resolvedBg: string;
  resolvedFg: string;
  resolvedAccent: string;
}

export function hexToRgb(hex: string): RgbColor {
  const clean = hex.replace(/^#/, "");
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16)
  };
}

export function rgbToHex({ r, g, b }: RgbColor): string {
  const clamp = (value: number): string => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

export function mixHex(baseHex: string, targetHex: string, targetWeight: number): string {
  const a = hexToRgb(baseHex);
  const b = hexToRgb(targetHex);
  const t = Math.max(0, Math.min(1, targetWeight));
  return rgbToHex({
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t
  });
}

export function rgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  const rounded = Math.round(alpha * 1000) / 1000;
  return `rgba(${r}, ${g}, ${b}, ${rounded})`;
}

export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const linear = [r, g, b].map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function minContrastAgainst(candidate: string, surfaces: readonly string[]): number {
  let worst = Number.POSITIVE_INFINITY;
  for (const surface of surfaces) {
    const ratio = contrastRatio(candidate, surface);
    if (ratio < worst) worst = ratio;
  }
  return worst;
}

/** Pick white or dark ink so button labels on any accent stay readable. */
export function pickReadableForeground(bgHex: string, darkInk = "#111116", lightInk = "#ffffff"): string {
  return contrastRatio(bgHex, lightInk) >= contrastRatio(bgHex, darkInk) ? lightInk : darkInk;
}

/**
 * Shift a color toward the higher-contrast black or white endpoint derived from
 * the actual rendered surfaces until every surface meets minContrast.
 */
export function ensureReadableColor(
  colorHex: string,
  surfaces: readonly string[],
  minContrast = 4.5
): string {
  if (minContrastAgainst(colorHex, surfaces) >= minContrast) {
    return colorHex;
  }
  const whiteWorst = minContrastAgainst("#ffffff", surfaces);
  const blackWorst = minContrastAgainst("#000000", surfaces);
  const target = whiteWorst >= blackWorst ? "#ffffff" : "#000000";
  for (let step = 1; step <= 20; step += 1) {
    const candidate = mixHex(colorHex, target, step * 0.05);
    if (minContrastAgainst(candidate, surfaces) >= minContrast) {
      return candidate;
    }
  }
  return target;
}

/** Single-surface wrapper retained for direct callers and tests. */
export function ensureReadableAccent(
  accentHex: string,
  surfaceHex: string,
  minContrast = 4.5
): string {
  return ensureReadableColor(accentHex, [surfaceHex], minContrast);
}

/** Shift primary fill away from its own label ink so hover never drops contrast. */
function derivePrimaryHover(accent: string, primaryFg: string): string {
  const inkIsLight = relativeLuminance(primaryFg) > 0.5;
  const shiftTarget = inkIsLight ? "#000000" : "#ffffff";
  const baseHover = mixHex(accent, shiftTarget, 0.12);
  if (contrastRatio(baseHover, primaryFg) >= 4.5) {
    return baseHover;
  }
  return ensureReadableColor(baseHover, [primaryFg], 4.5);
}

interface AccentTokenInput {
  accent: string;
  accentUi: string;
  bg: string;
  bgSidebar: string;
  border: string;
  surfaceIsDark: boolean;
  strong: boolean;
}

function computeAccentVars(input: AccentTokenInput): Record<string, string> {
  const { accent, accentUi, bg, bgSidebar, border, surfaceIsDark, strong } = input;
  const darkInk = surfaceIsDark ? mixHex(bg, "#000000", 0.35) : "#111116";
  const primaryFg = pickReadableForeground(accent, darkInk, "#ffffff");
  const primaryHover = derivePrimaryHover(accent, primaryFg);

  const rowHoverAlpha = strong ? (surfaceIsDark ? 0.14 : 0.1) : (surfaceIsDark ? 0.09 : 0.065);
  const rowActiveAlpha = strong ? (surfaceIsDark ? 0.24 : 0.18) : (surfaceIsDark ? 0.17 : 0.12);

  const activeSidebarSurface = mixHex(bgSidebar, accentUi, rowActiveAlpha);
  const activeMainSurface = mixHex(bg, accentUi, rowActiveAlpha);
  const minLinkContrast = strong ? 5.2 : 4.5;
  const readableLink = ensureReadableColor(accentUi, [bg], minLinkContrast);
  const readableSelectFg = ensureReadableColor(accentUi, [bg, activeSidebarSurface, activeMainSurface], minLinkContrast);
  const focusRing = ensureReadableColor(accentUi, [bg, bgSidebar], 3.1);

  return {
    "--ui-primary": accent,
    "--ui-primary-hover": primaryHover,
    "--ui-primary-fg": primaryFg,
    "--ui-select-bg": rgba(accentUi, rowActiveAlpha),
    "--ui-select-fg": readableSelectFg,
    "--ui-row-hover": rgba(accentUi, rowHoverAlpha),
    "--ui-row-active": rgba(accentUi, rowActiveAlpha),
    "--ui-card-hover-bg": mixHex(bg, accentUi, surfaceIsDark ? 0.07 : 0.045),
    "--ui-card-hover-border": mixHex(border, accentUi, strong ? 0.48 : 0.35),
    "--ui-focus": rgba(focusRing, surfaceIsDark ? 0.45 : 0.35),
    "--ui-focus-ring": focusRing,
    "--ui-link": readableLink,
    "--app-accent-border": mixHex(border, accentUi, 0.45),
    "--app-code-selection": rgba(accentUi, surfaceIsDark ? 0.32 : 0.22),
    "--app-terminal-cursor": accent,
    "--app-terminal-selection": rgba(accentUi, surfaceIsDark ? 0.38 : 0.24),
    "--chart-1": accent
  };
}

export function computeAppearanceTokens(
  settings: AppearanceSettings,
  resolvedMode: ResolvedThemeMode
): ComputedAppearanceTokens {
  const customization = settings[resolvedMode];
  const preset = presetFor(resolvedMode, customization.preset);
  const customBg = customization.background && customization.background !== preset.bg
    ? customization.background
    : undefined;
  const customFg = customization.foreground && customization.foreground !== preset.fg
    ? customization.foreground
    : undefined;
  const customAccent = customization.accent && customization.accent !== preset.accent
    ? customization.accent
    : undefined;

  const bg = customBg ?? preset.bg;
  const fg = customFg ?? preset.fg;
  const accent = customAccent ?? preset.accent;
  const strong = settings.contrast === "strong";
  const fontDeltaPx = settings.fontSize - DEFAULT_FONT_SIZE;

  const vars: Record<string, string> = {};
  const removeKeys: string[] = [];

  if (settings.font !== "inter") {
    const stack = fontOptionFor(settings.font).stack;
    vars["--font-display"] = stack;
    vars["--font-body"] = stack;
  } else {
    removeKeys.push("--font-display", "--font-body");
  }

  if (fontDeltaPx !== 0) {
    vars["--ui-font-delta"] = `${fontDeltaPx}px`;
    vars["--ui-code-font-size"] = `${Math.max(10.5, 12.5 + fontDeltaPx)}px`;
  } else {
    removeKeys.push("--ui-font-delta", "--ui-code-font-size");
  }

  const isPureDefaultAccord = preset.id === DEFAULT_PRESET_ID
    && !customBg
    && !customFg
    && !customAccent
    && !strong;

  if (isPureDefaultAccord) {
    removeKeys.push(...APPEARANCE_COLOR_CSS_VARS);
    return {
      vars,
      removeKeys,
      windowBackgroundColor: preset.bgSidebar,
      resolvedBg: bg,
      resolvedFg: fg,
      resolvedAccent: accent
    };
  }

  const surfaceIsDark = relativeLuminance(bg) < 0.35;

  // Accord with ONLY an accent override preserves every hand-tuned surface,
  // border, status, and syntax color from app-theme.css.
  const isAccordAccentOnly = preset.id === DEFAULT_PRESET_ID
    && !customBg
    && !customFg
    && !strong
    && Boolean(customAccent);

  if (isAccordAccentOnly) {
    const accordBorder = resolvedMode === "dark" ? "#29292e" : "#e4e4e8";
    const accentVars = computeAccentVars({
      accent,
      accentUi: accent,
      bg: preset.bg,
      bgSidebar: preset.bgSidebar,
      border: accordBorder,
      surfaceIsDark: resolvedMode === "dark",
      strong: false
    });
    Object.assign(vars, accentVars);
    const emitted = new Set(Object.keys(accentVars));
    for (const key of APPEARANCE_COLOR_CSS_VARS) {
      if (!emitted.has(key)) removeKeys.push(key);
    }
    return {
      vars,
      removeKeys,
      windowBackgroundColor: preset.bgSidebar,
      resolvedBg: bg,
      resolvedFg: fg,
      resolvedAccent: accent
    };
  }

  const hasCustomBg = Boolean(customBg);
  const bgSidebar = hasCustomBg
    ? (surfaceIsDark ? mixHex(bg, "#000000", 0.24) : mixHex(bg, fg, 0.038))
    : preset.bgSidebar;
  const bgPanel = hasCustomBg
    ? (surfaceIsDark ? mixHex(bg, fg, 0.03) : mixHex(bg, fg, 0.018))
    : preset.bgPanel;
  const bgSubtle = hasCustomBg
    ? (surfaceIsDark ? mixHex(bg, fg, 0.06) : mixHex(bg, fg, 0.05))
    : preset.bgSubtle;
  const bgMuted = hasCustomBg
    ? (surfaceIsDark ? mixHex(bg, fg, 0.12) : mixHex(bg, fg, 0.095))
    : preset.bgMuted;
  const bgElevated = hasCustomBg
    ? (surfaceIsDark ? mixHex(bg, fg, 0.055) : mixHex(bg, "#ffffff", 0.6))
    : preset.bgElevated;
  const codeBg = hasCustomBg
    ? (surfaceIsDark ? mixHex(bg, fg, 0.05) : mixHex(bg, fg, 0.045))
    : (preset.codeBg ?? bgSubtle);

  const borderSubtle = mixHex(bg, fg, strong ? (surfaceIsDark ? 0.18 : 0.15) : (surfaceIsDark ? 0.09 : 0.075));
  const border = mixHex(bg, fg, strong ? (surfaceIsDark ? 0.28 : 0.26) : (surfaceIsDark ? 0.15 : 0.13));
  const borderStrong = mixHex(bg, fg, strong ? (surfaceIsDark ? 0.44 : 0.42) : (surfaceIsDark ? 0.24 : 0.22));
  const scrollbar = rgba(fg, strong ? 0.34 : 0.22);

  const textSurfaces = [bg, bgSubtle, bgSidebar];
  const rawText2 = mixHex(bg, fg, strong ? 0.88 : (surfaceIsDark ? 0.78 : 0.74));
  const rawText3 = mixHex(bg, fg, strong ? 0.74 : (surfaceIsDark ? 0.6 : 0.58));
  const text2 = ensureReadableColor(rawText2, textSurfaces, strong ? 7.0 : 5.5);
  const text3 = ensureReadableColor(rawText3, textSurfaces, strong ? 5.5 : 4.5);
  const textDisabled = mixHex(bg, fg, strong ? 0.46 : 0.34);

  const accentUi = customAccent ? accent : (preset.accentUi ?? accent);
  const accentVars = computeAccentVars({
    accent,
    accentUi,
    bg,
    bgSidebar,
    border,
    surfaceIsDark,
    strong
  });

  const statusSuccess = ensureReadableColor(preset.status.success, [bg], strong ? 4.8 : 4.5);
  const statusWarning = ensureReadableColor(preset.status.warning, [bg], strong ? 4.8 : 4.5);
  const statusDanger = ensureReadableColor(preset.status.danger, [bg], strong ? 4.8 : 4.5);
  const statusInfo = ensureReadableColor(preset.status.info, [bg], strong ? 4.8 : 4.5);

  const statusSoftMix = surfaceIsDark ? 0.17 : 0.12;
  const statusBorderMix = surfaceIsDark ? 0.4 : 0.34;
  const statusTextTarget = surfaceIsDark ? "#ffffff" : "#000000";

  const codeSurfaces = [codeBg, bg, bgSubtle];
  const minCodeContrast = strong ? 5.0 : 3.8;

  const terminalBg = hasCustomBg ? bg : (preset.terminal.bg ?? bgSidebar);
  const terminalFg = customFg ? fg : (preset.terminal.fg ?? fg);
  const ansi = preset.terminal.ansi;

  Object.assign(vars, accentVars, {
    "--ui-bg": bg,
    "--ui-bg-sidebar": bgSidebar,
    "--ui-bg-panel": bgPanel,
    "--ui-bg-subtle": bgSubtle,
    "--ui-bg-muted": bgMuted,
    "--ui-bg-elevated": bgElevated,
    "--ui-border-subtle": borderSubtle,
    "--ui-border": border,
    "--ui-border-strong": borderStrong,
    "--ui-scrollbar": scrollbar,
    "--ui-text": fg,
    "--ui-text-2": text2,
    "--ui-text-3": text3,
    "--ui-text-disabled": textDisabled,
    "--ui-success": statusSuccess,
    "--ui-warning": statusWarning,
    "--ui-danger": statusDanger,
    "--ui-info": statusInfo,
    "--ui-code-bg": codeBg,
    "--ui-tooltip-bg": fg,
    "--ui-tooltip-fg": bg,
    "--chat-artifact-note-bg": mixHex(bg, bgSubtle, 0.6),
    "--app-toggle-off": surfaceIsDark ? mixHex(bg, fg, 0.22) : mixHex(bg, fg, 0.14),
    "--app-toggle-knob": surfaceIsDark ? mixHex(fg, "#ffffff", 0.35) : "#ffffff",
    "--app-code-keyword": ensureReadableColor(preset.code.keyword, codeSurfaces, minCodeContrast),
    "--app-code-string": ensureReadableColor(preset.code.string, codeSurfaces, minCodeContrast),
    "--app-code-number": ensureReadableColor(preset.code.number, codeSurfaces, minCodeContrast),
    "--app-code-comment": ensureReadableColor(preset.code.comment, codeSurfaces, minCodeContrast),
    "--app-code-function": ensureReadableColor(preset.code.fn, codeSurfaces, minCodeContrast),
    "--app-code-type": ensureReadableColor(preset.code.type, codeSurfaces, minCodeContrast),
    "--app-code-property": ensureReadableColor(preset.code.property, codeSurfaces, minCodeContrast),
    "--app-code-meta": ensureReadableColor(preset.code.meta, codeSurfaces, minCodeContrast),
    "--app-code-invalid": ensureReadableColor(preset.code.invalid, codeSurfaces, minCodeContrast),
    "--app-code-cursor": fg,
    "--app-success": statusSuccess,
    "--app-success-soft": mixHex(bg, statusSuccess, statusSoftMix),
    "--app-success-border": mixHex(bg, statusSuccess, statusBorderMix),
    "--app-warning": statusWarning,
    "--app-warning-soft": mixHex(bg, statusWarning, statusSoftMix),
    "--app-warning-border": mixHex(bg, statusWarning, statusBorderMix),
    "--app-danger": statusDanger,
    "--app-danger-soft": mixHex(bg, statusDanger, statusSoftMix),
    "--app-danger-border": mixHex(bg, statusDanger, statusBorderMix),
    "--app-info": statusInfo,
    "--app-info-strong": mixHex(statusInfo, statusTextTarget, 0.2),
    "--app-info-soft": mixHex(bg, statusInfo, statusSoftMix),
    "--app-info-border": mixHex(bg, statusInfo, statusBorderMix),
    "--app-info-fg": pickReadableForeground(statusInfo),
    "--app-status-neutral-text": text2,
    "--app-status-neutral-bg": bgSubtle,
    "--app-status-neutral-border": borderStrong,
    "--app-status-info-text": ensureReadableColor(
      mixHex(statusInfo, statusTextTarget, 0.28),
      [mixHex(bg, statusInfo, statusSoftMix)],
      4.5
    ),
    "--app-status-info-bg": mixHex(bg, statusInfo, statusSoftMix),
    "--app-status-info-border": mixHex(bg, statusInfo, statusBorderMix),
    "--app-status-success-text": ensureReadableColor(
      mixHex(statusSuccess, statusTextTarget, 0.28),
      [mixHex(bg, statusSuccess, statusSoftMix)],
      4.5
    ),
    "--app-status-success-bg": mixHex(bg, statusSuccess, statusSoftMix),
    "--app-status-success-border": mixHex(bg, statusSuccess, statusBorderMix),
    "--app-status-warning-text": ensureReadableColor(
      mixHex(statusWarning, statusTextTarget, 0.28),
      [mixHex(bg, statusWarning, statusSoftMix)],
      4.5
    ),
    "--app-status-warning-bg": mixHex(bg, statusWarning, statusSoftMix),
    "--app-status-warning-border": mixHex(bg, statusWarning, statusBorderMix),
    "--app-status-danger-text": ensureReadableColor(
      mixHex(statusDanger, statusTextTarget, 0.28),
      [mixHex(bg, statusDanger, statusSoftMix)],
      4.5
    ),
    "--app-status-danger-bg": mixHex(bg, statusDanger, statusSoftMix),
    "--app-status-danger-border": mixHex(bg, statusDanger, statusBorderMix),
    "--app-status-muted-text": text3,
    "--app-status-muted-bg": bgSubtle,
    "--app-status-muted-border": border,
    "--app-avatar-bg": bgSubtle,
    "--app-avatar-border": borderStrong,
    "--destructive": statusDanger,
    "--app-terminal-bg": terminalBg,
    "--app-terminal-fg": terminalFg,
    "--app-terminal-black": ansi.black,
    "--app-terminal-red": ansi.red,
    "--app-terminal-green": ansi.green,
    "--app-terminal-yellow": ansi.yellow,
    "--app-terminal-blue": ansi.blue,
    "--app-terminal-magenta": ansi.magenta,
    "--app-terminal-cyan": ansi.cyan,
    "--app-terminal-white": ansi.white,
    "--app-terminal-bright-black": ansi.brightBlack,
    "--app-terminal-bright-red": ansi.brightRed,
    "--app-terminal-bright-green": ansi.brightGreen,
    "--app-terminal-bright-yellow": ansi.brightYellow,
    "--app-terminal-bright-blue": ansi.brightBlue,
    "--app-terminal-bright-magenta": ansi.brightMagenta,
    "--app-terminal-bright-cyan": ansi.brightCyan,
    "--app-terminal-bright-white": ansi.brightWhite
  });

  return {
    vars,
    removeKeys,
    windowBackgroundColor: bgSidebar,
    resolvedBg: bg,
    resolvedFg: fg,
    resolvedAccent: accent
  };
}
