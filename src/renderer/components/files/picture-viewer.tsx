import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { CaretLeftIcon, CaretRightIcon, MinusIcon, PlusIcon, XIcon } from "@phosphor-icons/react";

import { Delayed } from "@/components/ui/delayed";
import { Dialog, DialogClose, DialogDescription, DialogScreen, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { RepoFileOpenAction } from "../../../shared/types";
import { t, useLocale } from "@/renderer/lib/i18n";
import { isMacPlatform } from "../../lib/platform";
import { formatChatMoment } from "../chat/chat-format";
import { useSessionsViewLabel } from "../chat/chat-sessions-links";
import { IconButton } from "../primitives";
import { formatReplyAuthor } from "../side-panel/use-side-latest-changes";
import type { ViewerPicture } from "./file-panel-context";
import { FileOpenMenu } from "./file-open-menu";
import { PictureChoiceBar } from "./picture-choice-bar";
import { useImageZoom } from "./use-image-zoom";
import { useLoadedPicture, type OpenedPictures } from "./use-picture-viewer";

/** A press that moved this far drags the picture and is no click beside it. */
const CLICK_SLOP = 4;
/** Kept free at each side of a fitted picture for the buttons that flip. */
const STEP_INSET = 96;
const STEP_BUTTON = "absolute top-1/2 size-11 -translate-y-1/2 rounded-full bg-ui-muted text-ui-text hover:bg-ui-border-strong aria-disabled:cursor-default aria-disabled:opacity-45 aria-disabled:hover:bg-ui-muted";

interface PictureViewerProps extends OpenedPictures {
  conversationId: string;
  participants: readonly { id: string; handle: string }[];
  onShow: (pictureId: string) => void;
  /** Absent in a window that opens no files of a chat (the board). */
  onOpenIn?: (picture: ViewerPicture, action: RepoFileOpenAction) => void;
  onClose: () => void;
}

/** Who sent a picture and when: "Panel screenshots, 14:32". */
function pictureByline(
  picture: ViewerPicture,
  participants: PictureViewerProps["participants"],
  viewLabel: (label: string) => string
): string {
  const who = picture.role === "user" ? t("You") : picture.role === "participant" ? formatReplyAuthor(picture, participants, viewLabel) : "";
  return [who, picture.createdAt && formatChatMoment(picture.createdAt)].filter(Boolean).join(", ");
}

/**
 * A picture over the whole window, as in Telegram and Slack (the User,
 * 2026-12-26: a picture opens there, not in the side panel). The buttons at
 * its sides and the left and right arrow keys flip through every picture of
 * the feed it was opened from; the keys move a picture zoomed past the
 * window. Escape, X or a click beside the picture closes it. Opened on an
 * option of a question, it flips through the options and she picks one there.
 */
export const PictureViewer = (props: PictureViewerProps): JSX.Element | null => {
  useLocale();
  const { pictures, choice, onOpenIn } = props;
  const viewLabel = useSessionsViewLabel();
  const press = useRef<{ x: number; y: number; beside: boolean } | undefined>();
  const opener = useRef<Element | null>(null);
  const index = pictures.findIndex((picture) => picture.id === props.currentId);
  const picture = pictures[index];
  const loaded = useLoadedPicture(props.conversationId, pictures, index);
  const image = typeof loaded === "object" ? loaded : undefined;
  const flips = pictures.length > 1;
  const zoom = useImageZoom({ src: image?.src, natural: image?.natural, sideInset: flips ? STEP_INSET : 24 });
  if (!picture) return null;

  const count = t("{current} of {total}", { current: index + 1, total: pictures.length });
  const byline = choice ? "" : pictureByline(picture, props.participants, viewLabel);
  const flip = (step: 1 | -1): void => {
    const next = pictures[index + step];
    if (next) props.onShow(next.id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    // A menu opened from here is drawn elsewhere and keeps its own keys.
    if (event.metaKey || event.ctrlKey || event.altKey || !event.currentTarget.contains(event.target as Node)) return;
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !zoom.overflows()) {
      event.preventDefault();
      flip(event.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    zoom.onKeyDown(event);
  };

  const onPointerDown = (event: PointerEvent<HTMLElement>): void => {
    press.current = { x: event.clientX, y: event.clientY, beside: event.target === event.currentTarget };
    if (!zoom.fitted) zoom.dragHandlers.onPointerDown(event);
  };

  const stepButton = (step: 1 | -1): JSX.Element => (
    <IconButton
      icon={step < 0 ? CaretLeftIcon : CaretRightIcon}
      iconClassName="size-[22px]"
      label={step < 0 ? t("Previous picture") : t("Next picture")}
      className={cn(STEP_BUTTON, step < 0 ? "left-7" : "right-7")}
      // Not `disabled`: at the last picture the button would drop the focus, and the arrow keys with it.
      aria-disabled={!pictures[index + step]}
      data-testid={step < 0 ? "picture-previous" : "picture-next"}
      onClick={() => flip(step)}
    />
  );

  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogScreen
        data-testid="picture-viewer"
        onKeyDown={onKeyDown}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          opener.current = document.activeElement;
          (event.currentTarget as HTMLElement).focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
        }}
        onClick={(event) => { if (event.target === event.currentTarget) props.onClose(); }}
      >
        {/* Twice as dark as the rest: the app's own title row does not show through this one. */}
        <div className={cn("flex h-[var(--app-header-height)] items-center gap-1 bg-linear-to-b from-ui-picture-ground from-70% to-transparent pr-3", isMacPlatform() ? "pl-[104px]" : "pl-4")}>
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate font-sans text-ui-13 font-medium text-ui-text">{choice?.question ?? picture.filename}</DialogTitle>
            <DialogDescription className={cn("truncate text-ui-12 text-ui-text-2", !byline && "sr-only")}>{byline || t("Picture")}</DialogDescription>
          </div>
          <IconButton label={t("Zoom out")} tooltip={t("Zoom out")} icon={MinusIcon} onClick={zoom.zoomOut} />
          <span className="min-w-11 text-center text-ui-12 text-ui-text-2 tabular-nums" data-testid="picture-zoom">{image ? `${zoom.percent}%` : ""}</span>
          <IconButton label={t("Zoom in")} tooltip={t("Zoom in")} icon={PlusIcon} onClick={zoom.zoomIn} />
          {onOpenIn && <FileOpenMenu label={t("Open {name} in…", { name: picture.filename })} testId="picture-open-in" onSelect={(action) => onOpenIn(picture, action)} />}
          <DialogClose asChild>
            <IconButton label={t("Close")} tooltip={t("Close")} icon={XIcon} data-testid="picture-close" />
          </DialogClose>
        </div>
        <div
          ref={zoom.frameRef}
          className={cn("absolute inset-x-0 top-[calc(var(--app-header-height)+8px)] touch-none overflow-hidden", choice ? "bottom-[92px]" : "bottom-14", !zoom.fitted && "cursor-grab active:cursor-grabbing")}
          data-testid="picture-frame"
          {...zoom.dragHandlers}
          onPointerDown={onPointerDown}
          onDoubleClick={zoom.onDoubleClick}
          onClick={(event) => {
            const start = press.current;
            if (start?.beside && Math.hypot(event.clientX - start.x, event.clientY - start.y) < CLICK_SLOP) props.onClose();
          }}
        >
          {image && (
            <img
              src={image.src}
              alt={picture.filename}
              draggable={false}
              className="absolute top-0 left-0 max-w-none rounded-ui-6 select-none"
              data-testid="picture"
              style={zoom.imageStyle}
            />
          )}
          {!image && (
            <div className="pointer-events-none grid h-full place-items-center text-ui-text-2">
              {loaded === "failed" ? t("This image could not be shown.") : <Delayed key={picture.id}><Spinner size={20} label={t("Loading picture")} /></Delayed>}
            </div>
          )}
        </div>
        {flips && stepButton(-1)}
        {flips && stepButton(1)}
        {choice ? <PictureChoiceBar choice={choice} pictureId={picture.id} count={flips ? count : undefined} onClose={props.onClose} /> : (
          <div className="pointer-events-none absolute inset-x-0 bottom-5 text-center text-ui-text-2 tabular-nums" role="status" data-testid="picture-count">
            {flips && props.listed ? count : ""}
          </div>
        )}
      </DialogScreen>
    </Dialog>
  );
};
