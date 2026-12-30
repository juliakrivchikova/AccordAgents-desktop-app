import { ArrowLeftIcon } from "@phosphor-icons/react";

import { IconButton } from "./icon-button";
import { t } from "../../lib/i18n";

/** Back in a side panel's title row: to what the panel showed before. Not
 *  drawn when there is nowhere to go. */
export const PanelBackButton = ({ onBack }: { onBack?: () => void }): JSX.Element | null =>
  onBack ? <IconButton icon={ArrowLeftIcon} label={t("Back")} tooltip={t("Back")} data-testid="panel-back" onClick={onBack} /> : null;
