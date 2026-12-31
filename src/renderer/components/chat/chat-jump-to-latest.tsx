import { ArrowDownIcon } from "@phosphor-icons/react";

import { usePresence } from "@/components/ui/use-presence";
import { cn } from "@/lib/utils";
import { t, useLocale } from "@/renderer/lib/i18n";
import { IconButton } from "../primitives";

/** Over the timeline while its latest message is out of view. */
export const ChatJumpToLatest = (props: { shown: boolean; onClick: () => void }): JSX.Element | null => {
  useLocale();
  const { mounted, moved, ref } = usePresence<HTMLButtonElement>(props.shown);
  if (!mounted) return null;
  return (
    <IconButton ref={ref} className={cn("chat-jump-to-latest", moved && "ui-motion-rise")} data-state={props.shown ? undefined : "closed"}
      {...(props.shown ? {} : { inert: "" })} floating label={t("Jump to latest")} icon={ArrowDownIcon} onClick={props.onClick} />
  );
};
