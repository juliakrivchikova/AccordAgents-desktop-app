/** Calls back when the app comes to the front or leaves it, and when the phone has a network again. Returns how to stop. */
export const onForeground = (hear: () => void): (() => void) => {
  const restored = (event: PageTransitionEvent): void => {
    if (event.persisted) hear();
  };
  document.addEventListener("visibilitychange", hear);
  window.addEventListener("pageshow", restored);
  window.addEventListener("online", hear);
  return () => {
    document.removeEventListener("visibilitychange", hear);
    window.removeEventListener("pageshow", restored);
    window.removeEventListener("online", hear);
  };
};
