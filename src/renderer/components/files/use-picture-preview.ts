import { useEffect, useState } from "react";

interface PicturePreview {
  /** Its address, once there is one. */
  src?: string;
  /** It is gone or cannot be read. */
  failed: boolean;
}

/** A picture of the chat or of its papers, by its id, for an <img>: `fail` is its onError, `retry` reads it again. */
export function usePicturePreview(conversationId: string, attachmentId: string): PicturePreview & { fail: () => void; retry: () => void } {
  const [preview, setPreview] = useState<PicturePreview>({ failed: false });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let isCurrent = true;
    const show = (read: PicturePreview): void => { if (isCurrent) setPreview(read); };
    window.consensus.chatImagePreviewUrl({ conversationId, attachmentId }).then((src) => show({ src, failed: false }), () => show({ failed: true }));
    return () => { isCurrent = false; };
  }, [conversationId, attachmentId, tries]);
  return {
    ...preview,
    fail: () => setPreview({ failed: true }),
    retry: () => {
      setPreview({ failed: false });
      setTries(tries + 1);
    }
  };
}
