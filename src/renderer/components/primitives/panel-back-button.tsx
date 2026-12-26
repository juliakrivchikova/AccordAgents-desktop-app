import { ArrowLeftIcon } from "@phosphor-icons/react";

import { IconButton } from "./icon-button";

/** Back in a side panel's title row: to what the panel showed before. Not
 *  drawn when there is nowhere to go. */
export const PanelBackButton = ({ onBack }: { onBack?: () => void }): JSX.Element | null =>
  onBack ? <IconButton icon={ArrowLeftIcon} label="Back" tooltip="Back" data-testid="panel-back" onClick={onBack} /> : null;
