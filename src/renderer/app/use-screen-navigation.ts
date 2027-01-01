import { useEffect, useMemo, useRef, useState } from "react";

import { goBackToReadingPlace } from "../components/chat/chat-reading-place";
import type { ScreenNavigation } from "../components/shell/title-row-controls";
import type { AppState } from "./app-state";
import { EMPTY_HISTORY, arriveAt, placeKey, stepFrom, visitPlace, type AppPlace, type NavigationHistory, type NavigationStep } from "./navigation-history";
import { useNavigationShortcut } from "./navigation-shortcut";
import type { AppNavigation } from "./use-app-navigation";
import type { ConversationActions } from "./use-conversation-actions";
import { focusShownControl } from "./use-sidebar-focus-switch";

type ScreenState = Pick<AppState, "initializing" | "railView" | "activeSettingsSection" | "openingConversationId" | "conversation" | "summaries">;

/** A Back or Forward on its way; `over` once its screen opened, or did not. */
interface Travel {
  target: number;
  over: boolean;
  /** The button the keyboard pressed: its title row may be drawn anew with the screen, or have nowhere further to go. */
  pressed?: NavigationStep;
}

/** Keeps the keyboard on the buttons, unless it is somewhere else by now. */
function keepFocus(pressed: NavigationStep): void {
  window.requestAnimationFrame(() => {
    const focused = document.activeElement;
    if (focused && focused !== document.body && !focused.matches(":disabled")) return;
    focusShownControl(...(pressed < 0 ? ["screen-back", "screen-forward"] : ["screen-forward", "screen-back"]));
  });
}

/** The screen on show; none while the app starts or a chat is on its way (the one before it is still drawn). */
function shownPlace(state: ScreenState): AppPlace | undefined {
  if (state.railView === "settings") return { kind: "settings", section: state.activeSettingsSection };
  if (state.initializing || state.openingConversationId) return undefined;
  return state.conversation ? { kind: "chat", conversationId: state.conversation.id } : { kind: "new-chat" };
}

/**
 * Back and Forward through the window's screens: chats, New chat and
 * Settings. The screens are read off what is shown, so every way to open one
 * counts, a link or a search result too.
 */
export function useScreenNavigation(
  state: ScreenState,
  navigation: AppNavigation,
  actions: Pick<ConversationActions, "openConversation" | "newChatSession">
): ScreenNavigation {
  const [history, setHistory] = useState<NavigationHistory>(EMPTY_HISTORY);
  const [travel, setTravel] = useState<Travel | undefined>();
  const place = shownPlace(state);
  const shown = useRef(place);
  shown.current = place;
  const shownKey = place && placeKey(place);

  useEffect(() => {
    const now = shown.current;
    if (!now || (travel && !travel.over)) return;
    setHistory((current) => (travel ? arriveAt(current, travel.target, now) : visitPlace(current, now)));
    setTravel(undefined);
    if (travel?.pressed) keepFocus(travel.pressed);
  }, [shownKey, travel]);

  const open = async (target: AppPlace): Promise<void> => {
    if (target.kind === "settings") {
      navigation.returnToSettings(target.section);
    } else if (target.kind === "chat") {
      navigation.showView("chats");
      await actions.openConversation(target.conversationId, goBackToReadingPlace(target.conversationId));
    } else if (!state.conversation && !state.openingConversationId) {
      navigation.returnToChats();
    } else {
      // From Settings the new chat is shown once it is ready, unless the User went elsewhere meanwhile.
      const leaving = shownKey;
      const started = await actions.newChatSession();
      if (started && state.railView === "settings" && shown.current && placeKey(shown.current) === leaving) navigation.showView("chats");
    }
  };

  const from = travel?.target ?? history.index;
  const chatIds = useMemo(() => new Set(state.summaries.map((summary) => summary.id)), [state.summaries]);
  const reachable = (candidate: AppPlace): boolean => candidate.kind !== "chat" || chatIds.has(candidate.conversationId);
  const back = stepFrom(history, from, -1, reachable);
  const forward = stepFrom(history, from, 1, reachable);

  const go = (step: NavigationStep): void => {
    const target = step < 0 ? back : forward;
    if (target === undefined) return;
    const byKeyboard = document.activeElement?.matches('[data-testid="screen-back"]:focus-visible, [data-testid="screen-forward"]:focus-visible');
    const started: Travel = { target, over: false, ...(byKeyboard ? { pressed: step } : {}) };
    setTravel(started);
    void open(history.places[target]!).finally(() => setTravel((current) => (current === started ? { ...started, over: true } : current)));
  };
  useNavigationShortcut(go);

  const goRef = useRef(go);
  goRef.current = go;
  const canGoBack = back !== undefined;
  const canGoForward = forward !== undefined;
  return useMemo(() => ({
    back: canGoBack ? () => goRef.current(-1) : undefined,
    forward: canGoForward ? () => goRef.current(1) : undefined
  }), [canGoBack, canGoForward]);
}
