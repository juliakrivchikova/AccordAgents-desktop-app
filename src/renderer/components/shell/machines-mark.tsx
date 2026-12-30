import { HardDrivesIcon, type IconWeight } from "@phosphor-icons/react";
import { IconButton } from "../primitives";
import { t } from "../../lib/i18n";
import { useMachinesAttention } from "../../app/use-machines-attention";

/** The machines' icon with the attention dot Settings → Machines shows. */
const MarkIcon = (props: { className?: string; weight?: IconWeight }) => (
  <span className="relative inline-flex" aria-hidden>
    <HardDrivesIcon className={props.className} weight={props.weight} />
    <span className="settings-nav-attention absolute -top-0.5 -right-0.5" />
  </span>
);

/**
 * The mark next to Settings while any machine waits for the User (the User,
 * 2026-12-20, instead of a start card in every chat): pointing at it lists
 * what waits, a click opens Settings → Machines, where it is done.
 */
export const MachinesMark = (props: { onOpen: () => void }) => {
  const items = useMachinesAttention();
  if (!items.length) return null;
  return (
    <IconButton
      data-testid="sidebar-machines-mark"
      label={`${t("Machines")}: ${items.map((item) => item.text).join("; ")}`}
      tooltip={<span className="flex flex-col items-start gap-0.5" data-testid="sidebar-machines-mark-tooltip">
        {items.map((item) => <span key={item.key}>{item.text}</span>)}
      </span>}
      icon={MarkIcon}
      onClick={props.onOpen}
    />
  );
};
