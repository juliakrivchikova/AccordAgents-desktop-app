import type { RefObject } from "react";
import { ArrowsOutSimpleIcon, FilePlusIcon, XIcon } from "@phosphor-icons/react";
import { t, useLocale } from "@/renderer/lib/i18n";
import { IconButton, PanelBackButton } from "../primitives";
import { PaperMenu } from "./paper-menu";
import { PaperStatusPill, shownStatus } from "./paper-status";
import { RenameRow } from "./rename-row";
import type { OpenPaper } from "./use-open-paper";

export function ArtifactsPanelHeader(props: {
  selectedId?: string;
  paper: OpenPaper;
  accessButtonRef: RefObject<HTMLButtonElement>;
  /** None where there is nowhere to go back to. */
  onBack?: () => void;
  onNew: () => void;
  /** Opens the paper on screen in the window of papers. */
  onOpenWindow?: () => void;
  onClose: () => void;
}): JSX.Element {
  useLocale();
  const { selectedId, paper: { mode, detail, subtitle, publishedDetail, selectedDraft, renaming, detailTitle } } = props;
  const status = publishedDetail && shownStatus(publishedDetail);
  const isList = !selectedId && mode !== "create";
  return (
  <div data-titlebar className={`artifacts-panel-header${selectedId ? " is-detail" : ""}${isList ? " is-list" : ""}`}>
    <PanelBackButton onBack={props.onBack} />
    <div className="artifacts-panel-title-block">
      {renaming && detail ? <RenameRow paper={props.paper} /> : selectedId && mode !== "create" && detail && subtitle ? (
        <h3 className="artifacts-panel-title">
          <PaperMenu paper={props.paper} triggerRef={props.accessButtonRef} />
          {status && !selectedDraft && <PaperStatusPill status={status} />}
        </h3>
      ) : (
        <h3 className="artifacts-panel-title">
          <span>{mode === "create" ? t("New paper") : selectedId ? detailTitle : t("Papers")}</span>
        </h3>
      )}
    </div>
    {isList && <IconButton label={t("New paper")} icon={FilePlusIcon} tooltip={t("New paper")} onClick={props.onNew} />}
    {props.onOpenWindow && <IconButton label={t("Open in a window")} icon={ArrowsOutSimpleIcon} tooltip={t("Open in a window")} onClick={props.onOpenWindow} />}
    <IconButton label={t("Close papers")} icon={XIcon} onClick={props.onClose} />
  </div>
  );
}
