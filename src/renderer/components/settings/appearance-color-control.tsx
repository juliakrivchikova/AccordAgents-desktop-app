import { useEffect, useRef, useState } from "react";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t, useLocale } from "@/renderer/lib/i18n";
import { normalizeHexColor, type ResolvedThemeMode } from "../../../shared/appearance";
import { ACCENT_SWATCHES } from "../../../shared/appearancePresets";
import { IconButton } from "../primitives";

export interface AppearanceColorControlProps {
  label: string;
  value: string;
  isCustomized: boolean;
  testId: string;
  onChange: (hex: string) => void;
  onReset: () => void;
}

export const AppearanceColorControl = ({
  label,
  value,
  isCustomized,
  testId,
  onChange,
  onReset
}: AppearanceColorControlProps): JSX.Element => {
  useLocale();
  const [draft, setDraft] = useState(value);
  const skipBlurCommitRef = useRef(false);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commitDraft = (): void => {
    if (skipBlurCommitRef.current) {
      skipBlurCommitRef.current = false;
      setDraft(value);
      return;
    }
    const normalized = normalizeHexColor(draft);
    if (normalized) {
      setDraft(normalized);
      if (normalized !== value) onChange(normalized);
    } else {
      setDraft(value);
    }
  };

  return (
    <div className="appearance-color-control">
      {isCustomized && (
        <IconButton
          size="xs"
          icon={ArrowCounterClockwiseIcon}
          label={t("Reset {label} color", { label: label.toLowerCase() })}
          tooltip={t("Reset to preset")}
          data-testid={`${testId}-reset`}
          onClick={onReset}
        />
      )}
      <div className="appearance-color-field">
        <label className="appearance-color-swatch" style={{ backgroundColor: value }}>
          <input
            type="color"
            value={value}
            aria-label={t("{label} color picker", { label })}
            data-testid={`${testId}-picker`}
            onChange={(event) => {
              const normalized = normalizeHexColor(event.target.value);
              if (normalized) onChange(normalized);
            }}
          />
        </label>
        <input
          type="text"
          className="appearance-color-hex"
          value={draft}
          spellCheck={false}
          maxLength={7}
          aria-label={t("{label} hex color", { label })}
          data-testid={`${testId}-hex`}
          onChange={(event) => {
            skipBlurCommitRef.current = false;
            setDraft(event.target.value);
          }}
          onBlur={commitDraft}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.currentTarget.blur();
            } else if (event.key === "Escape") {
              skipBlurCommitRef.current = true;
              setDraft(value);
              event.currentTarget.blur();
            }
          }}
        />
      </div>
    </div>
  );
};

export interface AccentSwatchRowProps {
  mode: ResolvedThemeMode;
  activeHex: string;
  onSelect: (hex: string) => void;
}

export const AccentSwatchRow = ({ mode, activeHex, onSelect }: AccentSwatchRowProps): JSX.Element => {
  useLocale();
  return (
    <div className="appearance-accent-swatches" role="group" aria-label={t("Accent color presets")}>
      {ACCENT_SWATCHES.map((swatch) => {
        const hex = mode === "dark" ? swatch.dark : swatch.light;
        const selected = activeHex.toLowerCase() === hex.toLowerCase();
        const swatchLabel = t(swatch.label);
        return (
          <Tooltip key={swatch.id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="appearance-swatch-dot"
                data-selected={selected ? "true" : undefined}
                data-testid={`appearance-accent-swatch-${swatch.id}`}
                aria-label={swatchLabel}
                aria-pressed={selected}
                style={{ backgroundColor: hex }}
                onClick={() => onSelect(hex)}
              />
            </TooltipTrigger>
            <TooltipContent side="top">{swatchLabel}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
};
