import { useContext, useEffect } from "react";
import { PAPER_VIEW_RENEW_MS } from "../../shared/paperView";
import type { PaperViewRequest } from "../../shared/types";
import { ScreenContext, usePhone } from "../app/nav";
import { failureOf } from "../protocol/failures";
import type { Server } from "../protocol/server";

/** Servers of before this, which have no use for it: not told again until the app is opened anew. */
const deaf = new WeakSet<Server>();

/** Tells her server that she has this Draft before her, again and again while she does: a member's change then waits for her word. */
export const usePaperView = (conversationId: string, artifactId: string, isDraft: boolean): void => {
  const { server } = usePhone();
  const { top } = useContext(ScreenContext);
  const isRead = isDraft && top;
  useEffect(() => {
    if (!isRead) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tell = (view: PaperViewRequest["view"]): void => {
      if (deaf.has(server)) return;
      // Not heard, it is told again in a moment; the last word her server does without.
      server.paperView({ conversationId, artifactId, view }).catch((error: unknown) => { if (failureOf(error).status === 404) deaf.add(server); });
    };
    const reading = (): void => {
      tell("reading");
      timer = setTimeout(reading, PAPER_VIEW_RENEW_MS);
    };
    const look = (): void => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") tell("closed");
      else reading();
    };
    look();
    document.addEventListener("visibilitychange", look);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
      tell("closed");
    };
  }, [server, conversationId, artifactId, isRead]);
};
