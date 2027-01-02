import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import type { ImageSize } from "./use-image-zoom";
import type { ChatAttachmentOpenItem, PictureChoice, ViewerPicture } from "./file-panel-context";

/** The picture the viewer shows and those it flips through. */
export interface OpenedPictures {
  pictures: readonly ViewerPicture[];
  currentId: string;
  /** All of the feed is listed: "5 of 6" can be said. */
  listed: boolean;
  /** They are options of a question. */
  choice?: PictureChoice;
}

export interface PictureViewerState {
  opened: OpenedPictures | undefined;
  openAttachment: (item: ChatAttachmentOpenItem) => void;
  openFile: (path: string, filename: string) => void;
  show: (pictureId: string) => void;
  close: () => void;
}

/** The chat's picture viewer: opened on one picture, it flips through its whole feed. */
export function usePictureViewer(conversationId: string): PictureViewerState {
  const [opened, setOpened] = useState<OpenedPictures | undefined>();
  // The last opening: a feed listed for an earlier one is dropped.
  const opening = useRef(0);

  const openAttachment = useCallback((item: ChatAttachmentOpenItem): void => {
    const token = ++opening.current;
    const { feed, beside = [], choice } = item;
    const listsIt = beside.some((picture) => picture.id === item.attachmentId);
    setOpened({
      pictures: listsIt ? beside : [{ id: item.attachmentId, filename: item.filename }],
      currentId: item.attachmentId,
      listed: !feed,
      ...(choice ? { choice } : {})
    });
    if (!feed) return;
    void window.consensus.listChatFeedPictures({ conversationId, feed }).catch(() => []).then((pictures) => {
      if (token !== opening.current) return;
      setOpened((current) => current && {
        ...current,
        pictures: pictures.some((picture) => picture.id === current.currentId) ? pictures : current.pictures,
        listed: true
      });
    });
  }, [conversationId]);

  const openFile = useCallback((path: string, filename: string): void => {
    opening.current += 1;
    setOpened({ pictures: [{ id: path, filename, path }], currentId: path, listed: true });
  }, []);

  const show = useCallback((pictureId: string): void => {
    setOpened((current) => current && { ...current, currentId: pictureId });
  }, []);

  const close = useCallback((): void => {
    opening.current += 1;
    setOpened(undefined);
  }, []);

  return { opened, openAttachment, openFile, show, close };
}

export interface LoadedPicture {
  src: string;
  natural: ImageSize;
  /** Kept while it is near, so the page shows it again without loading it. */
  image: HTMLImageElement;
  release?: () => void;
}

async function loadPicture(conversationId: string, picture: ViewerPicture): Promise<LoadedPicture> {
  let src: string;
  let release: (() => void) | undefined;
  if (picture.path) {
    const { url, realPath } = await window.consensus.readFilePreview({ conversationId, path: picture.path });
    if (!url) throw new Error("This file is not an image.");
    src = url;
    release = () => void window.consensus.releaseFilePreview(realPath).catch(() => undefined);
  } else {
    src = await window.consensus.chatImagePreviewUrl({ conversationId, attachmentId: picture.id });
  }
  const image = new Image();
  image.src = src;
  await image.decode();
  // An SVG without a size reports 0: give it one that can be fitted.
  return { src, image, release, natural: { width: image.naturalWidth || 800, height: image.naturalHeight || 600 } };
}

/** The shown picture, once loaded, with the ones next to it loaded ahead, so a flip shows them at once. */
export function useLoadedPicture(conversationId: string, pictures: readonly ViewerPicture[], index: number): LoadedPicture | "failed" | undefined {
  const loads = useRef(new Map<string, LoadedPicture | "loading" | "failed">());
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const near = [pictures[index], pictures[index + 1], pictures[index - 1]].filter((picture): picture is ViewerPicture => Boolean(picture));
  const nearRef = useRef(near);
  nearRef.current = near;
  const nearKey = near.map((picture) => picture.id).join("\n");

  useEffect(() => {
    const drop = (id: string): void => {
      const load = loads.current.get(id);
      loads.current.delete(id);
      if (typeof load === "object") load.release?.();
    };
    for (const id of [...loads.current.keys()]) {
      if (!nearRef.current.some((picture) => picture.id === id)) drop(id);
    }
    for (const picture of nearRef.current) {
      if (loads.current.has(picture.id)) continue;
      loads.current.set(picture.id, "loading");
      void loadPicture(conversationId, picture).catch(() => "failed" as const).then((loaded) => {
        if (loads.current.get(picture.id) !== "loading") {
          if (typeof loaded === "object") loaded.release?.();
          return;
        }
        loads.current.set(picture.id, loaded);
        redraw();
      });
    }
  }, [conversationId, nearKey]);

  useEffect(() => {
    const held = loads.current;
    return () => {
      for (const load of held.values()) if (typeof load === "object") load.release?.();
      held.clear();
    };
  }, []);

  const current = pictures[index] ? loads.current.get(pictures[index].id) : undefined;
  return current === "loading" ? undefined : current;
}
