import { useEffect, useState } from "react";

interface PicturePreview {
  /** Its address, once there is one. */
  src?: string;
  /** It is gone or cannot be read. */
  failed: boolean;
}

/** The addresses found since the app started; they stay the same. So a picture drawn again, in another place of its text, is there with that text. */
const addresses = new Map<string, string>();

/** A picture of the chat or of its papers, by its id, for an <img>: `fail` is its onError, `retry` reads it again. */
export function usePicturePreview(conversationId: string, attachmentId: string): PicturePreview & { fail: () => void; retry: () => void } {
  const key = `${conversationId} ${attachmentId}`;
  const [preview, setPreview] = useState<PicturePreview>(() => ({ src: addresses.get(key), failed: false }));
  const [tries, setTries] = useState(0);
  useEffect(() => {
    const known = addresses.get(key);
    if (known) return setPreview((shown) => (shown.src === known ? shown : { src: known, failed: false }));
    let isCurrent = true;
    const show = (read: PicturePreview): void => {
      if (read.src) addresses.set(key, read.src);
      if (isCurrent) setPreview(read);
    };
    window.consensus.chatImagePreviewUrl({ conversationId, attachmentId }).then((src) => show({ src, failed: false }), () => show({ failed: true }));
    return () => { isCurrent = false; };
  }, [key, conversationId, attachmentId, tries]);
  return {
    ...preview,
    fail: () => {
      addresses.delete(key);
      setPreview({ failed: true });
    },
    retry: () => {
      setPreview({ failed: false });
      setTries(tries + 1);
    }
  };
}
