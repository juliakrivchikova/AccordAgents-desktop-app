import { useCallback, useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";

import type { ArtifactsState } from "../artifacts/use-artifacts";
import type { PanelBackAction } from "../files/file-panel";
import { forgetPanelReturn, panelReturnOf, readPanelScrollWith } from "./chat-panel-back";
import { putPanelScroll, readPanelScroll } from "./chat-panel-scroll";
import {
  backChatSlotPanel,
  chatSlotHasBack,
  getChatSlotPanel,
  isChatRightPanelKind,
  subscribeChatSlotPanels,
  type ChatSlotPanel
} from "./chat-right-panel-store";
import type { ChatRightPanelState } from "./use-chat-right-panel";

/** The sessions view has no threads, and its artifacts are listed in the side
 *  panel's own list; the classic view has only threads beside artifacts and files. */
const shownInSessions = (panel: ChatSlotPanel): boolean =>
  panel.kind !== "thread" && !(panel.kind === "artifacts" && !panel.selectedId);
const shownInClassic = (panel: ChatSlotPanel): boolean => panel.kind === "thread" || !isChatRightPanelKind(panel);

/** Where Back goes when nothing was shown before (the panel opened first, or
 *  the app restarted): the list this panel is opened from. */
export function panelAbove(panel: ChatSlotPanel, inSessions: boolean): ChatSlotPanel | undefined {
  if (panel.kind === "project") return panel.path ? { kind: "project" } : undefined;
  if (panel.kind === "members" || panel.kind === "browser") return undefined;
  if (inSessions) return { kind: "members" };
  if ((panel.kind === "file" || panel.kind === "changes") && panel.returnThreadRootId) return { kind: "thread", rootId: panel.returnThreadRootId };
  return panel.kind === "artifacts" && panel.selectedId ? { kind: "artifacts" } : undefined;
}

/**
 * The side panel's Back (the User, 2026-12-26): what the panel showed before
 * comes back, where it was scrolled. The window's own Back changes screens
 * and never steps through the panel (app/navigation-history.ts).
 */
export function useChatPanelBack(props: {
  conversationId: string;
  inSessions: boolean;
  /** The chat view's root element. */
  root: () => HTMLElement | null;
  rightPanel: Pick<ChatRightPanelState, "reset">;
  artifacts: Pick<ArtifactsState, "leavePanel">;
}): PanelBackAction | undefined {
  const { conversationId, inSessions, root } = props;
  const { reset } = props.rightPanel;
  const { leavePanel } = props.artifacts;
  const accepts = inSessions ? shownInSessions : shownInClassic;
  const slot = useSyncExternalStore(subscribeChatSlotPanels, () => getChatSlotPanel(conversationId));
  const hasVisit = useSyncExternalStore(subscribeChatSlotPanels, () => chatSlotHasBack(conversationId, accepts));
  const returned = useSyncExternalStore(subscribeChatSlotPanels, () => panelReturnOf(conversationId));

  useEffect(() => {
    const stop = readPanelScrollWith(conversationId, () => readPanelScroll(root()));
    return () => {
      stop();
      forgetPanelReturn(conversationId);
    };
  }, [conversationId, root]);

  useLayoutEffect(
    () => (returned?.scroll ? putPanelScroll(root, returned.scroll) : undefined),
    [returned, root]
  );

  const back = useCallback(() => {
    const shown = getChatSlotPanel(conversationId);
    if (!shown) return;
    reset();
    leavePanel();
    backChatSlotPanel(conversationId, accepts, panelAbove(shown, inSessions));
  }, [accepts, conversationId, inSessions, leavePanel, reset]);

  const available = Boolean(slot && (hasVisit || panelAbove(slot, inSessions)));
  return useMemo(() => (available ? { onClick: back } : undefined), [available, back]);
}
