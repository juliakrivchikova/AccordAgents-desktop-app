import { resetChatSlotPanelStoreForTests } from "./chat-right-panel-store";

export function resetStorage(): void {
  window.localStorage.clear();
  resetChatSlotPanelStoreForTests();
}
