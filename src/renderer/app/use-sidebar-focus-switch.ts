import type { AppState } from "./app-state";
import type { AppNavigation } from "./use-app-navigation";

export function useSidebarFocusSwitch(state: AppState, navigation: AppNavigation) {
  // A control that hides itself (a sidebar toggle, Settings, Back)
  // hands focus to its counterpart, so the keyboard and VoiceOver keep their
  // place. Only after a keyboard press: after a mouse click the moved focus
  // would draw a focus ring nobody asked for.
  const focusAfterSwitch = (testId: string): void => {
    if (!(document.activeElement instanceof HTMLElement) || !document.activeElement.matches(":focus-visible")) {
      return;
    }
    window.requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
      // A collapsed sidebar is inert; its expand toggle stands in for it.
      (target && !target.closest("[inert]") ? target : document.querySelector<HTMLElement>('[data-testid="sidebar-expand-toggle"]'))?.focus();
    });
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
