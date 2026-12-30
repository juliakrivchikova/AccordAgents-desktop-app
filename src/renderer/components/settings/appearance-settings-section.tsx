import { useEffect, useState, type CSSProperties } from "react";
import { MonitorIcon, MoonIcon, SunIcon } from "@phosphor-icons/react";
import type { Icon as PhosphorIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  APPEARANCE_FONTS,
  APPEARANCE_FONT_SIZES,
  isDefaultAppearance,
  isDefaultModeCustomization,
  type AppearanceContrast,
  type AppearanceFontId,
  type AppearanceFontSize,
  type AppearanceThemeMode,
  type ResolvedThemeMode
} from "../../../shared/appearance";
import { presetFor, presetsForMode, type AppearanceThemePreset } from "../../../shared/appearancePresets";
import { computeAppearanceTokens, contrastRatio } from "../../../shared/appearanceTokens";
import { AppSelect, type AppSelectOption } from "../primitives";
import { t, tc, useLocale, type AppText, appSentence } from "../../lib/i18n";
import { useTheme } from "../theme-provider";
import { AppearanceCodePreview } from "./appearance-code-preview";
import { AccentSwatchRow, AppearanceColorControl } from "./appearance-color-control";

const THEME_MODE_OPTIONS: ReadonlyArray<{
  value: AppearanceThemeMode;
  label: AppText;
  icon: PhosphorIcon;
}> = [
  { value: "system", label: "System", icon: MonitorIcon },
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon }
];

const CONTRAST_OPTIONS: ReadonlyArray<{ value: AppearanceContrast; label: AppText }> = [
  { value: "default", label: "Default" },
  { value: "strong", label: "Strong" }
];

const PALETTE_MODE_OPTIONS: ReadonlyArray<{ value: ResolvedThemeMode; label: AppText }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" }
];

const PresetSwatch = ({ preset }: { preset: AppearanceThemePreset }): JSX.Element => (
  <span className="appearance-preset-swatch" aria-hidden>
    <span style={{ backgroundColor: preset.bg }} />
    <span style={{ backgroundColor: preset.fg }} />
    <span style={{ backgroundColor: preset.accent }} />
  </span>
);

export const AppearanceSettingsSection = (): JSX.Element => {
  useLocale();
  const {
    theme: resolvedTheme,
    appearance,
    setThemeMode,
    setContrast,
    setFont,
    setFontSize,
    updateModePalette,
    resetModePalette,
    resetAppearance
  } = useTheme();

  // In System mode the user can edit either palette without flipping macOS appearance.
  const [systemEditingMode, setSystemEditingMode] = useState<ResolvedThemeMode>(resolvedTheme);

  useEffect(() => {
    setSystemEditingMode(resolvedTheme);
  }, [resolvedTheme]);

  const editingMode: ResolvedThemeMode = appearance.mode === "system" ? systemEditingMode : resolvedTheme;
  const activeCustomization = appearance[editingMode];
  const presets = presetsForMode(editingMode);
  const activePreset = presetFor(editingMode, activeCustomization.preset);
  const editingTokens = computeAppearanceTokens(appearance, editingMode);

  const fontOptions: AppSelectOption[] = APPEARANCE_FONTS.map((font) => ({
    value: font.id,
    label: font.id === "system" ? tc("font", "System") : font.label
  }));

  const fontSizeOptions: AppSelectOption[] = APPEARANCE_FONT_SIZES.map((size) => ({
    value: String(size),
    label: `${size}px`
  }));

  const presetOptions: AppSelectOption[] = presets.map((preset) => ({
    value: preset.id,
    label: preset.name,
    icon: <PresetSwatch preset={preset} />
  }));

  const modeTitle = t(editingMode === "dark" ? "Dark Theme" : "Light Theme");
  const hasModeOverrides = !isDefaultModeCustomization(activeCustomization);
  const hasAnyOverrides = !isDefaultAppearance(appearance);
  const hasCustomPair = Boolean(activeCustomization.background || activeCustomization.foreground);
  const textContrast = contrastRatio(editingTokens.resolvedBg, editingTokens.resolvedFg);
  const lowTextContrast = hasCustomPair && textContrast < 4.5;
  const previewInactiveMode = editingMode !== resolvedTheme;
  const previewStyle: CSSProperties | undefined = previewInactiveMode
    ? (editingTokens.vars as CSSProperties)
    : undefined;

  return (
    <div className="appearance-settings" data-testid="appearance-settings">
      <section className="gen-section">
        <div className="gen-section-head">
          <h2 className="gen-section-title">{t("Appearance")}</h2>
          {hasAnyOverrides && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="appearance-reset-all"
              onClick={resetAppearance}
            >
              {t("Reset all")}
            </Button>
          )}
        </div>
        <div className="gen-card">
          <div className="gen-row">
            <div className="gen-row-text">
              <div className="gen-row-title">{t("Theme")}</div>
              <div className="gen-row-desc">{t("Follow your operating system or lock to light or dark mode.")}</div>
            </div>
            <fieldset className="appearance-segment">
              <legend className="sr-only">{t("Theme mode")}</legend>
              {THEME_MODE_OPTIONS.map((option) => {
                const Icon = option.icon;
                const active = appearance.mode === option.value;
                return (
                  <Tooltip key={option.value}>
                    <TooltipTrigger asChild>
                      <label
                        data-active={active ? "true" : undefined}
                        data-testid={`appearance-mode-${option.value}`}
                        className="appearance-segment-btn appearance-segment-icon-btn"
                      >
                        <input
                          type="radio"
                          name="appearance-theme-mode"
                          value={option.value}
                          checked={active}
                          aria-label={t(option.label)}
                          className="sr-only"
                          onChange={() => setThemeMode(option.value)}
                        />
                        <Icon size={14} weight={active ? "fill" : "regular"} aria-hidden />
                      </label>
                    </TooltipTrigger>
                    <TooltipContent side="top">{t(option.label)}</TooltipContent>
                  </Tooltip>
                );
              })}
            </fieldset>
          </div>

          <div className="gen-card-divider" />

          <div className="gen-row">
            <div className="gen-row-text">
              <div className="gen-row-title">{t("Contrast")}</div>
              <div className="gen-row-desc">{t("Strengthen borders and secondary text for sharper legibility.")}</div>
            </div>
            <fieldset className="appearance-segment">
              <legend className="sr-only">{t("Contrast")}</legend>
              {CONTRAST_OPTIONS.map((option) => {
                const active = appearance.contrast === option.value;
                return (
                  <label
                    key={option.value}
                    data-active={active ? "true" : undefined}
                    data-testid={`appearance-contrast-${option.value}`}
                    className="appearance-segment-btn"
                  >
                    <input
                      type="radio"
                      name="appearance-contrast"
                      value={option.value}
                      checked={active}
                      className="sr-only"
                      onChange={() => setContrast(option.value)}
                    />
                    <span>{t(option.label)}</span>
                  </label>
                );
              })}
            </fieldset>
          </div>

          <div className="gen-card-divider" />

          <div className="gen-row">
            <div className="gen-row-text">
              <div className="gen-row-title">{t("Font")}</div>
              <div className="gen-row-desc">{t("Interface and reading typeface used across chats and settings.")}</div>
            </div>
            <AppSelect
              size="sm"
              value={appearance.font}
              options={fontOptions}
              placeholder={t("Font")}
              ariaLabel={t("Font")}
              testId="appearance-font-select"
              onValueChange={(value) => setFont(value as AppearanceFontId)}
            />
          </div>

          <div className="gen-card-divider" />

          <div className="gen-row">
            <div className="gen-row-text">
              <div className="gen-row-title">{t("Font size")}</div>
              <div className="gen-row-desc">{t("Scales text across the app, including chat, documents, the editor, and the terminal.")}</div>
            </div>
            <AppSelect
              size="sm"
              value={String(appearance.fontSize)}
              options={fontSizeOptions}
              placeholder={t("Font size")}
              ariaLabel={t("Font size")}
              testId="appearance-font-size-select"
              onValueChange={(value) => {
                const parsed = Number(value) as AppearanceFontSize;
                if (APPEARANCE_FONT_SIZES.includes(parsed)) setFontSize(parsed);
              }}
            />
          </div>
        </div>
      </section>

      <section className="gen-section" data-testid="appearance-palette-section">
        <div className="gen-section-head">
          <h2 className="gen-section-title">{modeTitle}</h2>
          <div className="appearance-section-head-right">
            {hasModeOverrides && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-testid="appearance-reset-mode"
                onClick={() => resetModePalette(editingMode)}
              >
                {t("Reset")}
              </Button>
            )}
            {appearance.mode === "system" && (
              <fieldset className="appearance-segment appearance-segment-compact">
                <legend className="sr-only">{t("Palette mode to edit")}</legend>
                {PALETTE_MODE_OPTIONS.map((option) => {
                  const active = editingMode === option.value;
                  return (
                    <label
                      key={option.value}
                      data-active={active ? "true" : undefined}
                      data-testid={`appearance-edit-mode-${option.value}`}
                      className="appearance-segment-btn"
                    >
                      <input
                        type="radio"
                        name="appearance-edit-palette-mode"
                        value={option.value}
                        checked={active}
                        className="sr-only"
                        onChange={() => setSystemEditingMode(option.value)}
                      />
                      <span>{t(option.label)}</span>
                    </label>
                  );
                })}
              </fieldset>
            )}
          </div>
        </div>
        <div className="gen-card">
          <div className="gen-row">
            <div className="gen-row-text">
              <div className="gen-row-title">{t("Preset")}</div>
              <div className="gen-row-desc">
                {t("Built-in open-source palettes (Accord default and MIT community themes).")}
              </div>
            </div>
            <AppSelect
              size="sm"
              value={activePreset.id}
              options={presetOptions}
              placeholder={t("Preset")}
              ariaLabel={t("{mode} preset", { mode: modeTitle })}
              testId="appearance-preset-select"
              onValueChange={(presetId) => {
                updateModePalette(editingMode, {
                  preset: presetId,
                  background: undefined,
                  foreground: undefined,
                  accent: undefined
                });
              }}
            />
          </div>

          <div className="gen-card-divider" />

          <div className="gen-row">
            <div className="gen-row-text">
              <div className="gen-row-title">{t("Background")}</div>
              <div className="gen-row-desc">{t("Main workspace surface; sidebar and panels derive from it.")}</div>
            </div>
            <AppearanceColorControl
              label={t("Background")}
              value={editingTokens.resolvedBg}
              isCustomized={Boolean(activeCustomization.background)}
              testId="appearance-bg"
              onChange={(hex) => updateModePalette(editingMode, { background: hex })}
              onReset={() => updateModePalette(editingMode, { background: undefined })}
            />
          </div>

          <div className="gen-card-divider" />

          <div className="gen-row">
            <div className="gen-row-text">
              <div className="gen-row-title">{t("Foreground")}</div>
              <div className="gen-row-desc">{t("Primary text color; secondary text and borders adapt automatically.")}</div>
              {lowTextContrast && (
                <div className="appearance-contrast-warning" data-testid="appearance-contrast-warning">
                  {t(appSentence(`Low contrast (${textContrast.toFixed(1)}:1, recommended 4.5:1 or higher)`))}
                </div>
              )}
            </div>
            <AppearanceColorControl
              label={t("Foreground")}
              value={editingTokens.resolvedFg}
              isCustomized={Boolean(activeCustomization.foreground)}
              testId="appearance-fg"
              onChange={(hex) => updateModePalette(editingMode, { foreground: hex })}
              onReset={() => updateModePalette(editingMode, { foreground: undefined })}
            />
          </div>

          <div className="gen-card-divider" />

          <div className="gen-row appearance-accent-row">
            <div className="gen-row-text">
              <div className="gen-row-title">{t("Accent")}</div>
              <div className="gen-row-desc">{t("Buttons, active rows, focus rings, and links.")}</div>
            </div>
            <div className="appearance-accent-controls">
              <AccentSwatchRow
                mode={editingMode}
                activeHex={editingTokens.resolvedAccent}
                onSelect={(hex) => updateModePalette(editingMode, { accent: hex })}
              />
              <AppearanceColorControl
                label={t("Accent")}
                value={editingTokens.resolvedAccent}
                isCustomized={Boolean(activeCustomization.accent)}
                testId="appearance-accent"
                onChange={(hex) => updateModePalette(editingMode, { accent: hex })}
                onReset={() => updateModePalette(editingMode, { accent: undefined })}
              />
            </div>
          </div>

          <div className="gen-card-divider" />

          <AppearanceCodePreview
            previewStyle={previewStyle}
            previewClassName={previewInactiveMode ? (editingMode === "dark" ? "dark" : "appearance-preview-light") : undefined}
          />
        </div>
      </section>
    </div>
  );
};
