import { useCallback, useEffect, useRef, type RefCallback } from "react";

import { cn } from "@/lib/utils";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { PaperTabsChange, PaperWindowState, ReadingPlace } from "../../../shared/types";
import { useTabDrag } from "./use-tab-drag";

interface PaperTabsRowProps {
  state: PaperWindowState;
  change: (change: PaperTabsChange) => void;
  placeOf: (artifactId: string) => ReadingPlace | undefined;
  /** What each tab is drawn in: its paper draws it (PaperTabView). */
  onSlot: (artifactId: string, slot: HTMLElement | null) => void;
}

/** The papers open in this window, in its title row, as the pages of a browser are (the User, 2027-01-01). */
export const PaperTabsRow = ({ state, change, placeOf, onSlot }: PaperTabsRowProps): JSX.Element => {
  useLocale();
  const row = useRef<HTMLDivElement>(null);
  const drag = useTabDrag({ state, row, change, placeOf });
  const { tabs, active } = state;
  useEffect(() => {
    row.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active, tabs.length]);
  const slots = useRef(new Map<string, RefCallback<HTMLDivElement>>());
  const slotOf = useCallback((artifactId: string): RefCallback<HTMLDivElement> => {
    const known = slots.current.get(artifactId) ?? ((slot) => onSlot(artifactId, slot));
    slots.current.set(artifactId, known);
    return known;
  }, [onSlot]);
  return (
    <div data-titlebar className="paper-tabs">
      <div ref={row} role="tablist" aria-label={t("Paper tabs")} className="paper-tabs-row">
        {tabs.map(({ artifactId }, index) => (
          <div
            key={artifactId}
            ref={slotOf(artifactId)}
            data-paper-tab={artifactId}
            data-active={artifactId === active || undefined}
            data-held={drag.held?.artifactId === artifactId || undefined}
            data-mark-before={drag.overIndex === index || undefined}
            data-mark-after={(drag.overIndex === tabs.length && index === tabs.length - 1) || undefined}
            className={cn("paper-tab group", drag.held && drag.held.artifactId !== artifactId && "is-shifting")}
            style={drag.held ? { transform: `translateX(${drag.shiftOf(artifactId)}px)` } : undefined}
          />
        ))}
      </div>
    </div>
  );
};
