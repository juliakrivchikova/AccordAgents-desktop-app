import type { AppState } from "./app-state";
import type { AppNavigation } from "./use-app-navigation";

/** Focuses the first of these controls that can take it. A collapsed sidebar
 *  is inert (and may hold a twin of a title row's control); its expand toggle
 *  stands in for it. */
export function focusShownControl(...testIds: string[]): void {
  const controls = [...testIds, "sidebar-expand-toggle"].flatMap((testId) =>
    Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)));
  controls.find((control) => !control.closest("[inert]") && !control.matches(":disabled"))?.focus();
}

export function useSidebarFocusSwitch(state: AppState, navigation: AppNavigation) {
  // A control that hides itself (a sidebar toggle, Settings, Back)
  // hands focus to its counterpart, so the keyboard and VoiceOver keep their
  // place. Only after a keyboard press: after a mouse click the moved focus
  // would draw a focus ring nobody asked for.
  const focusAfterSwitch = (testId: string): void => {
    if (!(document.activeElement instanceof HTMLElement) || !document.activeElement.matches(":focus-visible")) {
      return;
    }
    window.requestAnimationFrame(() => focusShownControl(testId));
  };
  const collapseSidebar = (): void => {
    state.setSidebarCollapsed(true);
    focusAfterSwitch("sidebar-expand-toggle");
  };
  const expandSidebar = (): void => {
    state.setSidebarCollapsed(false);
    focusAfterSwitch("sidebar-collapse-toggle");
  };
  const closeSettings = (): void => {
    navigation.returnToChats();
    focusAfterSwitch("sidebar-settings");
  };
  return { focusAfterSwitch, collapseSidebar, expandSidebar, closeSettings };
}
