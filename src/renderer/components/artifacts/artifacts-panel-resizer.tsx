import type { KeyboardEvent, PointerEvent } from "react";

import { t, useLocale } from "@/renderer/lib/i18n";

/** The panel's left edge, dragged or moved by the arrow keys. */
export const ArtifactsPanelResizer = ({ width, limits, onStart, onKeyDown, onReset }: {
  width: number;
  limits: { min: number; max: number };
  onStart: (event: PointerEvent<HTMLDivElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onReset: () => void;
}): JSX.Element => {
  useLocale();
  return (
    <div
      className="artifacts-panel-resizer"
      role="separator"
      tabIndex={0}
      aria-label={t("Resize papers panel")}
      aria-orientation="vertical"
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      aria-valuenow={width}
      title={t("Resize papers panel")}
      onPointerDown={onStart}
      onKeyDown={onKeyDown}
      onDoubleClick={onReset}
    />
  );
};
