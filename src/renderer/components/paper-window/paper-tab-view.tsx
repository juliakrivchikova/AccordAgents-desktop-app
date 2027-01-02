import type { Ref } from "react";
import { AppWindowIcon, FileTextIcon, XIcon } from "@phosphor-icons/react";
import { DropdownMenu } from "radix-ui";

import { cn } from "@/lib/utils";
import { t, useLocale } from "@/renderer/lib/i18n";
import { isMacPlatform } from "../../lib/platform";
import type { PaperTabsChange, PaperWindowState, ReadingPlace } from "../../../shared/types";
import { PaperMenu } from "../artifacts/paper-menu";
import type { OpenPaper } from "../artifacts/use-open-paper";
import { IconButton } from "../primitives";

interface PaperTabViewProps {
  name: string;
  isActive: boolean;
  /** Something in it waits for the User. */
  waits: boolean;
  /** An answer or a comment that is not sent, or an edit that is not saved. */
  isUnsent: boolean;
  paper: OpenPaper;
  menuButton: Ref<HTMLButtonElement>;
  others: PaperWindowState["others"];
  /** The only tab of its window. */
  isAlone: boolean;
  artifactId: string;
  change: (change: PaperTabsChange) => void;
  placeNow: () => ReadingPlace | undefined;
}

const SHORTCUT = isMacPlatform() ? "⌘W" : "Ctrl+W";

/** A tab as it is drawn in its place in the row. The name of the one on screen opens the paper's menu. */
export const PaperTabView = ({ name, isActive, waits, isUnsent, paper, menuButton, others, isAlone, artifactId, change, placeNow }: PaperTabViewProps): JSX.Element => {
  useLocale();
  const close = (): void => change({ type: "close", artifactId });
  const move = (to?: number): void => change({ type: "move", artifactId, ...(to === undefined ? {} : { to }), place: placeNow() });
  const item = (key: string, Icon: typeof XIcon, label: string, act: () => void, keys?: string): JSX.Element => (
    <DropdownMenu.Item key={key} className="artifact-menu-item" onSelect={act}>
      <Icon aria-hidden /><span className="artifact-menu-item-label">{label}</span>{keys && <span className="artifact-menu-keys">{keys}</span>}
    </DropdownMenu.Item>
  );
  const mark = <FileTextIcon size={14} className={cn("shrink-0", waits && "text-ui-warning")} aria-hidden />;
  const menu = isActive && paper.detail && paper.subtitle;
  return (
    <>
      {menu ? (
        <span role="tab" aria-selected className="paper-tab-name">
          {mark}
          <PaperMenu paper={paper} triggerRef={menuButton} tabItems={(
            <>
              {!isAlone && item("new", AppWindowIcon, t("Move to new window"), () => move())}
              {others.map(({ id, name: other }) => item(`${id}`, AppWindowIcon, t("Move to window with “{name}”", { name: other }), () => move(id)))}
              {item("close", XIcon, t("Close tab"), close, SHORTCUT)}
            </>
          )} />
        </span>
      ) : (
        // Pressed, it is on screen at once (useTabDrag); this is for the keys.
        <button type="button" role="tab" aria-selected={isActive} className="paper-tab-name" onClick={() => change({ type: "select", artifactId })}>
          {mark}
          <span className="min-w-0 truncate">{name}</span>
        </button>
      )}
      <span className="paper-tab-end" data-unsent={isUnsent || undefined} data-tab-close="">
        {isUnsent && <span className="paper-tab-dot" role="img" aria-label={t("Not sent")} />}
        <IconButton size="xs" label={t("Close {title}", { title: name })} icon={XIcon} iconClassName="size-3" onClick={close} />
      </span>
    </>
  );
};
