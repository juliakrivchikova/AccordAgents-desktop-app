import { useEffect, useRef, useState } from "react";

import type { BrowserChatState, BrowserDevServers, BrowserEvent, BrowserPreferences } from "../../../shared/browser";

/** What the main process holds for `key`: read once, then kept current from its events. */
function useBrowserData<T>(key: string, read: () => Promise<T>, pick: (event: BrowserEvent) => T | undefined): T | undefined {
  const [held, setHeld] = useState<{ key: string; value: T }>();
  const latest = useRef({ read, pick });
  latest.current = { read, pick };
  useEffect(() => {
    let current = true;
    const take = (value: T): void => {
      if (current) setHeld({ key, value });
    };
    // An event that comes while the first read is on its way is the newer one.
    let told = false;
    const stop = window.consensus.onBrowserEvent((event) => {
      const value = latest.current.pick(event);
      if (value === undefined) return;
      told = true;
      take(value);
    });
    latest.current.read().then((value) => { if (!told) take(value); }, (error: unknown) => console.error("Failed to read the browser's state.", error));
    return () => {
      current = false;
      stop();
    };
  }, [key]);
  return held?.key === key ? held.value : undefined;
}

export function useBrowserTabs(conversationId: string): BrowserChatState | undefined {
  return useBrowserData(conversationId, () => window.consensus.browserState(conversationId),
    (event) => event.type === "tabs" && event.state.conversationId === conversationId ? event.state : undefined);
}

export function useDevServers(conversationId: string): BrowserDevServers | undefined {
  return useBrowserData(conversationId, () => window.consensus.browserServers(conversationId),
    (event) => event.type === "servers" && event.conversationId === conversationId ? event.servers : undefined);
}

export function useBrowserPreferences(): BrowserPreferences | undefined {
  return useBrowserData("preferences", () => window.consensus.browserPreferences(),
    (event) => event.type === "preferences" ? event.preferences : undefined);
}
