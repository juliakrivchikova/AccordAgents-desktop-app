import { CheckIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type TouchEvent } from "react";
import { Spinner } from "@/components/ui/spinner";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Button, IconButton } from "../kit/button";
import { useOverlay, useOverlayMotion, usePullToClose } from "../kit/overlay";
import type { PicturedOption } from "./option-picture";
import { usePinch } from "./message-picture";

interface OptionViewerProps {
  chatId: string;
  question: string;
  /** Those of the question that are pictures. */
  options: readonly PicturedOption[];
  /** The one she opened. */
  startId: string;
  many: boolean;
  /** Picks an option, or takes back one of several. Absent where the question is only read. */
  onPick?: (id: string) => void;
}

/** A finger that went this far aside brings the next one. */
const FLIP_PX = 56;

/**
 * An option of a question on the whole screen: a finger aside brings the next
 * one, two make it larger, and Choose picks it. Picking sends nothing.
 */
export const OptionViewer = ({ chatId, question, options, startId, many, onPick }: OptionViewerProps): JSX.Element => {
  const { panel, onBack } = useOverlay();
  const motion = useOverlayMotion();
  const [id, show] = useState(startId);
  const index = Math.max(0, options.findIndex((option) => option.id === id));
  const option = options[index]!;
  const { label, description, isRecommended, isChosen } = option;
  const beside = (step: 1 | -1): PicturedOption | undefined => options[index + step];
  const flip = (step: 1 | -1): void => { const next = beside(step); if (next) show(next.id); };
  useNearPictures(chatId, [option, beside(1), beside(-1)]);
  const choose = (): void => {
    if (many || !isChosen) onPick?.(option.id);
    if (!many) onBack();
  };
  return (
    <div ref={panel} role="dialog" aria-modal="true" aria-label={question} className="phone-picture" {...motion}>
      <div className="phone-usable flex flex-col">
        <div className="flex min-h-13 shrink-0 items-center gap-2 py-1 ps-4 pe-2">
          <h1 dir="auto" className="line-clamp-2 min-w-0 flex-1 text-row wrap-anywhere">{question}</h1>
          <IconButton icon={XIcon} label="Close" autoFocus onClick={onBack} />
        </div>
        <Stage key={option.id} option={option} canFlip={(step) => beside(step) !== undefined} onFlip={flip} />
        <footer className="grid shrink-0 gap-3 border-t border-ui-border px-4 pt-3 pb-2">
          <div className="flex gap-3">
            <div className="min-w-0 flex-1" aria-live="polite">
              <p dir="auto" className="text-row wrap-anywhere"><span className={isRecommended ? "mr-2" : undefined}>{label}</span>{isRecommended && <span className="inline-block text-caption font-medium text-ui-link">Recommended</span>}</p>
              {description && <p dir="auto" className="line-clamp-3 text-note text-ui-text-2 wrap-anywhere">{description}</p>}
            </div>
            {options.length > 1 && <span className="shrink-0 text-note text-quiet tabular-nums">{index + 1} of {options.length}</span>}
          </div>
          {onPick ? (
            <Button variant={isChosen ? "outline" : "primary"} className="w-full text-answer" aria-pressed={isChosen} onClick={choose}>
              {isChosen && <CheckIcon />}{isChosen ? "Chosen" : "Choose"}
            </Button>
          ) : isChosen && <p className="flex items-center gap-1.5 text-note text-quiet"><CheckIcon size={16} aria-hidden />Chosen</p>}
        </footer>
        {/* For a screen reader, which takes the finger for itself. */}
        <div className="sr-only">
          <button type="button" disabled={!beside(-1)} onClick={() => flip(-1)}>Previous option</button>
          <button type="button" disabled={!beside(1)} onClick={() => flip(1)}>Next option</button>
        </div>
      </div>
    </div>
  );
};

/** Reads the one on the screen and those next to it, so a flip shows them at once. */
const useNearPictures = (chatId: string, near: readonly (PicturedOption | undefined)[]): void => {
  const { pictures } = usePhone();
  const ids = near.flatMap((option) => option?.file.id ?? []).join(" ");
  useEffect(() => {
    const stops = ids.split(" ").map((id) => pictures.follow({ chatId, id }));
    return () => stops.forEach((stop) => stop());
  }, [pictures, chatId, ids]);
};

interface StageProps {
  option: PicturedOption;
  canFlip: (step: 1 | -1) => boolean;
  onFlip: (step: 1 | -1) => void;
}

/** One picture under her fingers. */
const Stage = ({ option: { file, label }, canFlip, onFlip }: StageProps): JSX.Element => {
  const { onBack } = useOverlay();
  const { pictures } = usePhone();
  const held = useStore(pictures.held, (all) => all[file.id]);
  const { isWhole, ...pinch } = usePinch();
  const picture = useRef<HTMLImageElement>(null);
  const finger = useRef<{ x: number; y: number }>();
  usePullToClose(isWhole, onBack);
  const place = (aside: number): void => { if (picture.current) picture.current.style.translate = aside ? `${aside}px 0` : ""; };
  const moved = ({ clientX, clientY }: { clientX: number; clientY: number }): number => {
    const { x, y } = finger.current!;
    return Math.abs(clientX - x) > Math.abs(clientY - y) ? clientX - x : 0;
  };
  const stepOf = (aside: number): 1 | -1 => (aside < 0 ? 1 : -1);
  const onTouchStart = (event: TouchEvent): void => {
    pinch.onTouchStart(event);
    const [touch, other] = [event.touches[0]!, event.touches[1]];
    finger.current = !other && isWhole() ? { x: touch.clientX, y: touch.clientY } : undefined;
    place(0);
  };
  const onTouchMove = (event: TouchEvent): void => {
    pinch.onTouchMove(event);
    if (!finger.current) return;
    const aside = moved(event.touches[0]!);
    // At the last one it gives a little and stays.
    place(aside && canFlip(stepOf(aside)) ? aside : aside / 4);
  };
  const onTouchEnd = (event: TouchEvent): void => {
    pinch.onTouchEnd(event);
    if (!finger.current) return;
    const aside = moved(event.changedTouches[0]!);
    finger.current = undefined;
    place(0);
    if (Math.abs(aside) > FLIP_PX && canFlip(stepOf(aside))) onFlip(stepOf(aside));
  };
  return (
    <div className="flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden" onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}
      onTouchCancel={() => { finger.current = undefined; place(0); }}>
      {held && "url" in held ? <img ref={picture} src={held.url} alt={label} className="max-h-full max-w-full object-contain" />
        : held ? <p className="px-4 text-note text-quiet">Image unavailable</p> : <Spinner label="Loading picture" />}
    </div>
  );
};
