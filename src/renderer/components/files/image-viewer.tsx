import { useEffect, useState } from "react";
import { ArrowsOutSimpleIcon, MinusIcon, PlusIcon } from "@phosphor-icons/react";

import { IconButton } from "../primitives";
import { t, useLocale } from "@/renderer/lib/i18n";
import { useImageZoom, type ImageSize } from "./use-image-zoom";

/** An image file in the side panel, with its zoom toolbar (useImageZoom). */
export function ImageViewer(props: { src: string; alt: string }): JSX.Element {
  useLocale();
  const [natural, setNatural] = useState<ImageSize | undefined>();
  const [loadError, setLoadError] = useState(false);
  const zoom = useImageZoom({ src: props.src, natural });

  useEffect(() => {
    setNatural(undefined);
    setLoadError(false);
  }, [props.src]);

  return (
    <div className="file-image-viewer">
      <div className="file-viewer-toolbar" role="toolbar" aria-label={t("Image zoom")}>
        <IconButton label={t("Zoom out")} icon={MinusIcon} onClick={zoom.zoomOut} />
        <span className="file-viewer-zoom-value">{zoom.percent}%</span>
        <IconButton label={t("Zoom in")} icon={PlusIcon} onClick={zoom.zoomIn} />
        <button type="button" className="file-viewer-text-button" aria-pressed={zoom.fitted} onClick={zoom.showFitted}>
          <ArrowsOutSimpleIcon size={13} aria-hidden /> {t("Fit")}
        </button>
        <button type="button" className="file-viewer-text-button" aria-pressed={!zoom.fitted && zoom.scale === 1} onClick={zoom.showActualSize}>
          100%
        </button>
        {natural && <span className="file-viewer-meta">{natural.width}×{natural.height}</span>}
      </div>
      <div
        ref={zoom.frameRef}
        className="file-image-frame"
        data-testid="file-image-frame"
        tabIndex={0}
        role="group"
        aria-label={t("{alt}, {percent}%. Plus and minus zoom, 0 fits, arrow keys move.", { alt: props.alt, percent: zoom.percent })}
        onKeyDown={zoom.onKeyDown}
        onDoubleClick={zoom.onDoubleClick}
        {...zoom.dragHandlers}
      >
        {loadError ? (
          <p className="file-panel-message">{t("This image could not be shown.")}</p>
        ) : (
          <img
            src={props.src}
            alt={props.alt}
            draggable={false}
            data-testid="file-image"
            style={zoom.imageStyle}
            onLoad={(event) => {
              const image = event.currentTarget;
              // An SVG without a size reports 0: give it a size the panel can fit.
              setNatural({ width: image.naturalWidth || 800, height: image.naturalHeight || 600 });
            }}
            onError={() => setLoadError(true)}
          />
        )}
      </div>
    </div>
  );
}
