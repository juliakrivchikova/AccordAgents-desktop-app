import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_APPEARANCE_SETTINGS,
  normalizeHexColor,
  parseStoredAppearance,
  resolveThemeMode,
  sanitizeAppearanceSettings
} from "./appearance";
import { DARK_THEME_PRESETS, LIGHT_THEME_PRESETS } from "./appearancePresets";
import {
  APPEARANCE_COLOR_CSS_VARS,
  computeAppearanceTokens,
  contrastRatio,
  ensureReadableAccent,
  mixHex,
  pickReadableForeground
} from "./appearanceTokens";

describe("appearance settings normalization", () => {
  it("normalizes 3-digit and 6-digit hex colors with or without leading hash", () => {
    assert.equal(normalizeHexColor("#AbC"), "#aabbcc");
    assert.equal(normalizeHexColor("1A1b26"), "#1a1b26");
    assert.equal(normalizeHexColor("  #7357D0  "), "#7357d0");
    assert.equal(normalizeHexColor("#12345"), undefined);
    assert.equal(normalizeHexColor("rgb(0,0,0)"), undefined);
    assert.equal(normalizeHexColor(null), undefined);
  });

  it("migrates legacy light/dark theme storage when appearance storage is absent", () => {
    assert.equal(parseStoredAppearance(null, "dark").mode, "dark");
    assert.equal(parseStoredAppearance(null, "light").mode, "light");
    assert.equal(parseStoredAppearance(null, null).mode, "system");
  });

  it("falls back safely on corrupted JSON or unknown presets and invalid colors", () => {
    assert.deepEqual(parseStoredAppearance("{not-json", "dark"), {
      ...DEFAULT_APPEARANCE_SETTINGS,
      mode: "dark"
    });
    const sanitized = sanitizeAppearanceSettings({
      mode: "dark",
      contrast: "strong",
      font: "unknown-font",
      fontSize: 99,
      dark: { preset: "nonexistent", background: "not-a-hex", accent: "#0f8" },
      light: { preset: "catppuccin", foreground: "223344" }
    });
    assert.equal(sanitized.mode, "dark");
    assert.equal(sanitized.contrast, "strong");
    assert.equal(sanitized.font, "inter");
    assert.equal(sanitized.fontSize, 14);
    assert.equal(sanitized.dark.preset, "accord");
    assert.equal(sanitized.dark.background, undefined);
    assert.equal(sanitized.dark.accent, "#00ff88");
    assert.equal(sanitized.light.preset, "catppuccin");
    assert.equal(sanitized.light.foreground, "#223344");
  });

  it("resolves system mode from system preference", () => {
    assert.equal(resolveThemeMode("system", true), "dark");
    assert.equal(resolveThemeMode("system", false), "light");
    assert.equal(resolveThemeMode("dark", false), "dark");
    assert.equal(resolveThemeMode("light", true), "light");
  });
});

describe("appearance presets and token engine", () => {
  it("leaves color variables cleared for pure default Accord so app-theme.css stays untouched", () => {
    for (const mode of ["light", "dark"] as const) {
      const tokens = computeAppearanceTokens(DEFAULT_APPEARANCE_SETTINGS, mode);
      assert.deepEqual(tokens.vars, {});
      assert.equal(tokens.removeKeys.length, APPEARANCE_COLOR_CSS_VARS.length + 4);
    }
  });

  it("preserves Accord hand-tuned surfaces and statuses when only the accent is overridden", () => {
    const tokens = computeAppearanceTokens(
      { ...DEFAULT_APPEARANCE_SETTINGS, light: { preset: "accord", accent: "#059669" } },
      "light"
    );
    assert.equal(tokens.vars["--ui-primary"], "#059669");
    assert.equal(tokens.vars["--ui-bg"], undefined);
    assert.equal(tokens.vars["--app-success"], undefined);
    assert.ok(tokens.removeKeys.includes("--ui-bg"));
    assert.ok(tokens.removeKeys.includes("--app-success"));
  });

  it("gives every built-in preset permissive license and readable contrast across surfaces, hover, selection, and syntax", () => {
    for (const preset of [...DARK_THEME_PRESETS, ...LIGHT_THEME_PRESETS]) {
      assert.ok(preset.license === "Apache-2.0" || preset.license === "MIT", `${preset.id} license`);
      for (const contrast of ["default", "strong"] as const) {
        const settings = {
          ...DEFAULT_APPEARANCE_SETTINGS,
          mode: preset.mode,
          contrast,
          [preset.mode]: { preset: preset.id }
        };
        const tokens = computeAppearanceTokens(settings, preset.mode);
        const bg = tokens.resolvedBg;
        const fg = tokens.resolvedFg;
        assert.ok(contrastRatio(bg, fg) >= 4.5, `${preset.mode}/${preset.id} text contrast too low`);
        if (preset.id !== "accord" || contrast === "strong") {
          const primaryFg = tokens.vars["--ui-primary-fg"];
          assert.ok(
            contrastRatio(tokens.vars["--ui-primary"], primaryFg) >= 4.5,
            `${preset.mode}/${preset.id}/${contrast} primary button contrast`
          );
          assert.ok(
            contrastRatio(tokens.vars["--ui-primary-hover"], primaryFg) >= 4.5,
            `${preset.mode}/${preset.id}/${contrast} primary hover contrast`
          );
          assert.ok(
            contrastRatio(tokens.vars["--ui-link"], bg) >= 4.5,
            `${preset.mode}/${preset.id}/${contrast} link contrast`
          );
          const bgSubtle = tokens.vars["--ui-bg-subtle"];
          const bgSidebar = tokens.vars["--ui-bg-sidebar"];
          assert.ok(
            contrastRatio(tokens.vars["--ui-text-3"], bg) >= 4.5
            && contrastRatio(tokens.vars["--ui-text-3"], bgSubtle) >= 4.5,
            `${preset.mode}/${preset.id}/${contrast} text-3 contrast on bg and subtle`
          );
          const alpha = contrast === "strong"
            ? (preset.mode === "dark" ? 0.24 : 0.18)
            : (preset.mode === "dark" ? 0.17 : 0.12);
          const activeSidebarBg = mixHex(bgSidebar, preset.accentUi ?? preset.accent, alpha);
          assert.ok(
            contrastRatio(tokens.vars["--ui-select-fg"], activeSidebarBg) >= 4.5,
            `${preset.mode}/${preset.id}/${contrast} selected sidebar text contrast`
          );
          const codeBg = tokens.vars["--ui-code-bg"];
          const minCode = contrast === "strong" ? 5.0 : 3.8;
          assert.ok(
            contrastRatio(tokens.vars["--app-code-string"], codeBg) >= minCode
            && contrastRatio(tokens.vars["--app-code-string"], bg) >= minCode
            && contrastRatio(tokens.vars["--app-code-comment"], codeBg) >= minCode,
            `${preset.mode}/${preset.id}/${contrast} syntax contrast`
          );
          assert.ok(tokens.vars["--app-terminal-bg"], `${preset.mode}/${preset.id} terminal bg`);
        }
      }
    }
  });

  it("picks contrast direction from actual surface luminance even with a light custom bg in dark mode", () => {
    assert.equal(pickReadableForeground("#facc15"), "#111116");
    assert.equal(pickReadableForeground("#7357d0"), "#ffffff");
    const readableOnLight = ensureReadableAccent("#facc15", "#ffffff");
    assert.ok(contrastRatio(readableOnLight, "#ffffff") >= 4.5);
    const readableOnDark = ensureReadableAccent("#1e293b", "#121214");
    assert.ok(contrastRatio(readableOnDark, "#121214") >= 4.5);

    const customLightInDark = computeAppearanceTokens(
      {
        ...DEFAULT_APPEARANCE_SETTINGS,
        mode: "dark",
        dark: { preset: "accord", background: "#dddddd", foreground: "#111111", accent: "#aaaaaa" }
      },
      "dark"
    );
    assert.ok(contrastRatio(customLightInDark.vars["--ui-link"], "#dddddd") >= 4.5);
  });

  it("raises secondary text and border contrast when Strong contrast is enabled", () => {
    const base = computeAppearanceTokens(
      { ...DEFAULT_APPEARANCE_SETTINGS, dark: { preset: "tokyo-night" } },
      "dark"
    );
    const strong = computeAppearanceTokens(
      { ...DEFAULT_APPEARANCE_SETTINGS, contrast: "strong", dark: { preset: "tokyo-night" } },
      "dark"
    );
    assert.ok(
      contrastRatio(strong.vars["--ui-text-2"], strong.resolvedBg)
      > contrastRatio(base.vars["--ui-text-2"], base.resolvedBg)
    );
    assert.ok(
      contrastRatio(strong.vars["--ui-border"], strong.resolvedBg)
      > contrastRatio(base.vars["--ui-border"], base.resolvedBg)
    );
  });

  it("emits font and font-size overrides when non-default", () => {
    const tokens = computeAppearanceTokens(
      { ...DEFAULT_APPEARANCE_SETTINGS, font: "system", fontSize: 16 },
      "light"
    );
    assert.equal(tokens.vars["--ui-font-delta"], "2px");
    assert.equal(tokens.vars["--ui-code-font-size"], "14.5px");
    assert.ok(tokens.vars["--font-body"].includes("-apple-system"));
    assert.equal(tokens.vars["--font-display"], tokens.vars["--font-body"]);
  });
});
