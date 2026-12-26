import { useEffect, useState } from "react";
import { ArrowsOutSimpleIcon, MinusIcon, PlusIcon } from "@phosphor-icons/react";

import { IconButton } from "../primitives";
import { useImageZoom, type ImageSize } from "./use-image-zoom";

/** An image file in the side panel, with its zoom toolbar (useImageZoom). */
export function ImageViewer(props: { src: string; alt: string }): JSX.Element {
  const [natural, setNatural] = useState<ImageSize | undefined>();
  const [loadError, setLoadError] = useState(false);
  const zoom = useImageZoom({ src: props.src, natural });

  useEffect(() => {
    setNatural(undefined);
    setLoadError(false);
  }, [props.src]);

  return (
    <div className="file-image-viewer">
      <div className="file-viewer-toolbar" role="toolbar" aria-label="Image zoom">
        <IconButton label="Zoom out" icon={MinusIcon} onClick={zoom.zoomOut} />
        <span className="file-viewer-zoom-value">{zoom.percent}%</span>
        <IconButton label="Zoom in" icon={PlusIcon} onClick={zoom.zoomIn} />
        <button type="button" className="file-viewer-text-button" aria-pressed={zoom.fitted} onClick={zoom.showFitted}>
          <ArrowsOutSimpleIcon size={13} aria-hidden /> Fit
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
        aria-label={`${props.alt}, ${zoom.percent}%. Plus and minus zoom, 0 fits, arrow keys move.`}
        onKeyDown={zoom.onKeyDown}
        onDoubleClick={zoom.onDoubleClick}
        {...zoom.dragHandlers}
      >
        {loadError ? (
          <p className="file-panel-message">This image could not be shown.</p>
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
