import { CrosshairSimpleIcon, XIcon } from "@phosphor-icons/react";

import { cn } from "@/lib/utils";
import { t, useLocale } from "@/renderer/lib/i18n";
import { pickedElementLabel, type PickedElement } from "../../../shared/pickedElements";
import { IconButton } from "../primitives";

interface PickedElementChipProps {
  element: Pick<PickedElement, "html" | "url">;
  /** Its picture's address, once there is one. */
  picture?: string;
  onPictureError?: () => void;
  onOpen?: () => void;
  onRemove?: () => void;
}

/** An element picked in the browser, in the composer and in the message sent
 *  with it: its picture, its words and its page. Its HTML and selector go to
 *  the member in the message's text (shared/pickedElements.ts). */
export const PickedElementChip = ({ element, picture, onPictureError, onOpen, onRemove }: PickedElementChipProps) => {
  useLocale();
  const { tag, words, page } = pickedElementLabel(element);
  const body = (
    <>
      <span className="flex size-6.5 shrink-0 items-center justify-center overflow-hidden rounded-ui-6 bg-ui-bg text-ui-text-3" aria-hidden>
        {picture ? <img src={picture} alt="" onError={onPictureError} className="size-full object-cover object-left-top" /> : <CrosshairSimpleIcon size={14} />}
      </span>
      <span className="grid min-w-0 text-left">
        <span className="truncate text-ui-12 leading-3.5 font-medium text-ui-text">
          <span className="font-mono text-ui-11 font-normal text-ui-text-2">{tag}</span>{words && ` ${words}`}
        </span>
        <span className="truncate text-ui-11 leading-3.5 text-ui-text-3">{page}</span>
      </span>
    </>
  );
  const box = "flex h-9 min-w-0 max-w-64 items-center gap-2 rounded-ui-8 border border-ui-border bg-ui-subtle pl-1.5";
  return onOpen ? (
    <button type="button" data-testid="picked-element" onClick={onOpen}
      className={cn(box, "pr-3 transition-colors duration-120 ease-ui-out hover:border-(--ui-card-hover-border) hover:bg-ui-row-hover focus-visible:ring-2 focus-visible:ring-ui-focus-ring focus-visible:outline-none")}>
      {body}
    </button>
  ) : (
    <div data-testid="picked-element" className={cn(box, onRemove ? "pr-1.5" : "pr-3")}>
      {body}
      {onRemove && <IconButton size="xs" icon={XIcon} label={t("Remove element")} onClick={onRemove} />}
    </div>
  );
};
