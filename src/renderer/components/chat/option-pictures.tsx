import { useContext, useEffect, useRef, type ReactNode } from "react";
import { MagnifyingGlassPlusIcon } from "@phosphor-icons/react";

import { AttachmentPanelContext, type PictureOption, type ViewerPicture } from "../files/file-panel-context";
import { PicturePress } from "../files/picture-press";
import { usePicturePreview } from "../files/use-picture-preview";

/** An option as its question shows it. */
export interface ShownOption extends Pick<PictureOption, "label" | "description"> {
  isRecommended?: boolean;
  isChosen: boolean;
  /** What it looks like; words, when there is no such picture. */
  picture?: ViewerPicture | ReactNode;
}

interface OptionPicturesProps {
  /** The chat that keeps them. */
  conversationId: string;
  question: string;
  options: readonly ShownOption[];
  /** Picks an option by its place, as a press on its words does. Absent where the question is only read. */
  onPick?: (index: number) => void;
  several?: boolean;
}

/** How the options of a question stand once some of them are pictures; nothing of it for a question in words. */
export interface OptionPictures {
  /** Of the options' list: their shape and number, which say how many stand in a row (option-pictures.css). */
  list: { "data-tiles"?: "tall" | "wide"; "data-count"?: number };
  /** An option's picture, if it has one. */
  picture: (index: number) => ReactNode;
  /** An option with its picture over its row of words. */
  tile: (index: number, row: JSX.Element) => JSX.Element;
}

export const WORDS_ONLY: OptionPictures = { list: {}, picture: () => null, tile: (_index, row) => row };

const isPicture = (picture: ShownOption["picture"]): picture is ViewerPicture => typeof picture === "object" && picture !== null && "filename" in picture;
const isTall = ({ width = 0, height = 0 }: ViewerPicture): boolean => height > width;

/** As tall as a picture stands on the card: less over the composer and on a task (option-pictures.css). */
const MAX_HEIGHT = "var(--option-picture-height)";

/**
 * Options she has to see before she picks one (the User, 2027-01-01): each is a
 * tile, its picture over its usual row. A press on the words picks it, a press
 * on the picture opens it large, where she flips through this question's
 * pictures alone and picks one too.
 */
export function useOptionPictures({ conversationId, question, options, onPick, several = false }: OptionPicturesProps): OptionPictures {
  const { requestOpenAttachment } = useContext(AttachmentPanelContext);
  // The viewer stays open while the card under it may change.
  const pick = useRef(onPick);
  pick.current = onPick;
  const pictured = options.flatMap(({ picture, ...option }, index) => (isPicture(picture) ? [{ ...option, picture, index }] : []));
  if (!options.some(({ picture }) => picture)) return WORDS_ONLY;

  const open = ({ id: attachmentId, filename }: ViewerPicture): void => void requestOpenAttachment?.({
    attachmentId, filename, kind: "image", beside: pictured.map(({ picture }) => picture),
    choice: {
      question, several,
      options: pictured.map(({ picture, index, label, description, isRecommended = false }) => ({ id: picture.id, number: index + 1, label, description, isRecommended })),
      chosen: pictured.flatMap(({ picture, isChosen }) => (isChosen ? [picture.id] : [])),
      ...(onPick ? { pick: (id: string) => pick.current?.(pictured.find(({ picture }) => picture.id === id)!.index) } : {})
    }
  });

  const drawn = (index: number): ReactNode => {
    const { picture, label } = options[index]!;
    if (!isPicture(picture)) return picture;
    return (
      <PicturePress key={picture.id} conversationId={conversationId} picture={picture} alt={label} maxHeight={MAX_HEIGHT} className="option-picture" onOpen={() => open(picture)}>
        <span aria-hidden><MagnifyingGlassPlusIcon size={14} /></span>
      </PicturePress>
    );
  };
  return {
    list: { "data-tiles": pictured.length > 0 && pictured.every(({ picture }) => isTall(picture)) ? "tall" : "wide", "data-count": options.filter(({ picture }) => picture).length },
    picture: drawn,
    tile: (index, row) => {
      const { picture, label, isChosen } = options[index]!;
      return picture ? <div className="option-tile" key={label} data-chosen={isChosen || undefined}>{drawn(index)}{row}</div> : row;
    }
  };
}

/** The top of a picture, as wide as fits. It is made smaller by halves: scaled down this far at once, a big one turns to specks. */
const drawSmall = (image: HTMLImageElement, place: HTMLCanvasElement): void => {
  let from: HTMLImageElement | HTMLCanvasElement = image;
  let { naturalWidth: width, naturalHeight: height } = image;
  while (width > place.width * 2 && height > place.height * 2) {
    const half: HTMLCanvasElement = document.createElement("canvas");
    half.width = width = Math.round(width / 2);
    half.height = height = Math.round(height / 2);
    half.getContext("2d")?.drawImage(from, 0, 0, width, height);
    from = half;
  }
  const scale = Math.min(width / place.width, height / place.height);
  const [shownWidth, shownHeight] = [place.width * scale, place.height * scale];
  place.getContext("2d")?.drawImage(from, (width - shownWidth) / 2, 0, shownWidth, shownHeight, 0, 0, place.width, place.height);
};

/** The option she picked, small on the line that says so. */
export const OptionThumb = ({ conversationId, pictureId }: { conversationId: string; pictureId: string }): JSX.Element | null => {
  const { src, failed, fail } = usePicturePreview(conversationId, pictureId);
  const place = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!src) return undefined;
    const image = new Image();
    image.onload = () => place.current && drawSmall(image, place.current);
    image.onerror = fail;
    image.src = src;
    return () => { image.onload = image.onerror = null; };
  }, [src]);
  // Twice the size it stands at (option-pictures.css), for a sharp screen.
  return failed ? null : <canvas ref={place} className="option-thumb" width={128} height={76} aria-hidden />;
};
