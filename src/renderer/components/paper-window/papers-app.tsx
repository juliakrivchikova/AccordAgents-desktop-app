import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { t, useLocale } from "@/renderer/lib/i18n";
import type { ArtifactFocus, PaperTab, ReadingPlace } from "../../../shared/types";
import { sealComposerDrafts, unsealComposerDrafts } from "../../app/composer-draft-seal";
import { flushComposerDrafts } from "../../app/composer-draft-store";
import { useWindowSettings } from "../../app/use-window-settings";
import { isMacPlatform } from "../../lib/platform";
import { artifactErrorText } from "../artifacts/artifact-error-banner";
import { ListedChatsContext, OpenChatContext } from "../chat/listed-chats-context";
import { useWindowFullScreen } from "../shell/use-window-full-screen";
import { useChatSummaries } from "../tasks/board/use-board";
import { openTaskChat } from "../tasks/open-task-chat";
import { PaperChatScope } from "./paper-chat-scope";
import { PaperPane } from "./paper-pane";
import { PaperTabsRow } from "./paper-tabs-row";
import { usePaperTabs } from "./use-paper-tabs";

/** Two texts side by side need so much (the User, 2027-01-01). */
const NARROW = "(max-width: 899px)";

function useNarrow(): boolean {
  const [isNarrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches);
  useEffect(() => {
    const query = window.matchMedia(NARROW);
    const look = (): void => setNarrow(query.matches);
    look();
    query.addEventListener("change", look);
    return () => query.removeEventListener("change", look);
  }, []);
  return isNarrow;
}

/** What she typed here is written before the app closes, as in its own window (useFileEditLifecycle). */
function useDraftsWritten(): void {
  useEffect(() => window.consensus.onFlushFileEdits((requestId) => {
    sealComposerDrafts(requestId);
    void flushComposerDrafts().finally(() => window.consensus.fileEditsFlushed(requestId));
  }), []);
  useEffect(() => window.consensus.onFileEditsFlushCancelled(unsealComposerDrafts), []);
}

const openChat = (conversationId: string): void => void openTaskChat({ conversationId });

/** The tabs of each chat: they share what the chat has. */
function byChat(tabs: readonly PaperTab[]): [conversationId: string, tabs: PaperTab[]][] {
  const chats = new Map<string, PaperTab[]>();
  for (const tab of tabs) chats.set(tab.conversationId, [...chats.get(tab.conversationId) ?? [], tab]);
  return [...chats];
}

/** A window of papers (the User, 2027-01-02): the papers of any chats, a tab each. */
export const PapersApp = (): JSX.Element => {
  useLocale();
  const isFullScreen = useWindowFullScreen();
  const isNarrow = useNarrow();
  const settings = useWindowSettings();
  const chats = useChatSummaries();
  const { state, change } = usePaperTabs();
  useDraftsWritten();

  const [slots, setSlots] = useState<ReadonlyMap<string, HTMLElement>>(new Map());
  const onSlot = useCallback((artifactId: string, slot: HTMLElement | null) => {
    setSlots((current) => {
      const next = new Map(current);
      if (slot) next.set(artifactId, slot);
      else next.delete(artifactId);
      return next;
    });
  }, []);
  const places = useRef(new Map<string, () => ReadingPlace | undefined>());
  const onPlace = useCallback((artifactId: string, read: (() => ReadingPlace | undefined) | undefined) => {
    if (read) places.current.set(artifactId, read);
    else places.current.delete(artifactId);
  }, []);
  const placeOf = useCallback((artifactId: string) => places.current.get(artifactId)?.(), []);

  const now = useRef(state);
  now.current = state;
  const asked = useRef(0);
  const followed = useRef(new Set<number>());
  const takeFocus = useCallback((seq: number) => !followed.current.has(seq) && Boolean(followed.current.add(seq)), []);
  const openPaper = useCallback((artifactId: string, focus?: ArtifactFocus) => {
    const press = ++asked.current;
    const open = ({ conversationId, name }: Pick<PaperTab, "conversationId" | "name">): void =>
      void window.consensus.openPaperWindow({ conversationId, artifactId, name, focus, beside: true });
    const here = now.current?.tabs.find((tab) => tab.artifactId === artifactId);
    if (here) return open(here);
    void window.consensus.artifactChat(artifactId).then((chat) => {
      // Her server may be slow to say: by then she pressed another one.
      if (press !== asked.current) return;
      if (!chat.ok) toast.error(artifactErrorText(chat.error));
      else open({ conversationId: chat.value, name: t("Paper") });
    });
  }, []);

  const groups = useMemo(() => byChat(state?.tabs ?? []), [state?.tabs]);
  return (
    <div className="app-shell-root paper-window" data-platform={isMacPlatform() && !isFullScreen ? "mac" : undefined} data-testid="paper-window">
      {state && <PaperTabsRow state={state} change={change} placeOf={placeOf} onSlot={onSlot} />}
      <main className="paper-panes">
        <ListedChatsContext.Provider value={chats}><OpenChatContext.Provider value={openChat}>
          {groups.map(([conversationId, tabs]) => (
            <PaperChatScope key={conversationId} conversationId={conversationId} settings={settings} openPaper={openPaper}>
              {(chat, papers) => tabs.map((tab) => (
                <PaperPane key={tab.artifactId} tab={tab} slot={slots.get(tab.artifactId) ?? null} isActive={tab.artifactId === state?.active} isAlone={state?.tabs.length === 1} others={state?.others ?? []} chat={chat} summary={papers.get(tab.artifactId)}
                  takeFocus={takeFocus} isNarrow={isNarrow} change={change} onPlace={onPlace} />
              ))}
            </PaperChatScope>
          ))}
        </OpenChatContext.Provider></ListedChatsContext.Provider>
      </main>
    </div>
  );
};
