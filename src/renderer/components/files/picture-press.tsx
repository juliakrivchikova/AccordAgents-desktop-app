import { useState, type ReactNode } from "react";
import { ImageBrokenIcon } from "@phosphor-icons/react";

import { Delayed } from "@/components/ui/delayed";
import { Spinner } from "@/components/ui/spinner";
import { t, useLocale } from "../../lib/i18n";
import type { ViewerPicture } from "./file-panel-context";
import { usePicturePreview } from "./use-picture-preview";

interface Size {
  width: number;
  height: number;
}

const sizeOf = ({ width, height }: Partial<Size>): Size | undefined => (width && height ? { width, height } : undefined);
const isSameShape = (one: Size, other: Size): boolean => Math.abs(one.width / one.height - other.width / other.height) < 0.02;

interface PicturePressProps {
  conversationId: string;
  picture: ViewerPicture;
  alt: string;
  /** A CSS length: a taller one is shown whole at this height. None is drawn larger than it is. */
  maxHeight: string;
  className: string;
  onOpen: () => void;
  /** Over the picture. */
  children?: ReactNode;
}

/** A picture of the chat or of a paper in its place: a press opens it large. */
export const PicturePress = ({ conversationId, picture, alt, maxHeight, className, onOpen, children }: PicturePressProps): JSX.Element => {
  useLocale();
  const { src, failed, fail, retry } = usePicturePreview(conversationId, picture.id);
  const [size, setSize] = useState(() => sizeOf(picture));
  const [isDrawn, setDrawn] = useState(false);

  // Its place is kept while it loads. A photo's bytes may lie on their side: then its own shape is the right one.
  const settle = ({ naturalWidth: width, naturalHeight: height }: HTMLImageElement): void => {
    setDrawn(true);
    const natural = sizeOf({ width, height });
    if (natural && !(size && isSameShape(size, natural))) setSize(natural);
  };

  return (
    <button
      type="button"
      className={className}
      aria-label={failed ? t("Load {name} again", { name: alt }) : t("Open {name}", { name: alt })}
      style={size && { width: `min(${size.width}px, calc(${maxHeight} * ${size.width / size.height}))`, aspectRatio: `${size.width} / ${size.height}` }}
      onClick={failed ? retry : onOpen}
    >
      {failed
        ? <span className="paper-picture-failed"><ImageBrokenIcon size={16} aria-hidden /> {t("Could not load {name}", { name: alt })}</span>
        : (
          <>
            {src && <img src={src} alt={alt} draggable={false} decoding="sync" onLoad={(event) => settle(event.currentTarget)} onError={fail} />}
            {!isDrawn && <Delayed><Spinner label={t("Loading {name}…", { name: alt })} /></Delayed>}
            {children}
          </>
        )}
    </button>
  );
};
