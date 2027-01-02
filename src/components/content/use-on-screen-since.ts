import { useCallback, useEffect, useRef } from "react";

/**
 * When what is drawn came on the User's screen, asked as something happens to
 * it; none while it is not there: `isShown` is false (behind another tab,
 * under another screen), or its window is minimized or covered, or the phone
 * put away. Where the keys are does not matter: she reads in one window while
 * she writes in another (the User, 2027-01-02).
 */
export function useOnScreenSince(isShown: boolean): () => number | undefined {
  const came = useRef({ isShown, at: Date.now() });
  if (came.current.isShown !== isShown) came.current = { isShown, at: Date.now() };
  useEffect(() => {
    const look = (): void => { if (document.visibilityState !== "hidden") came.current = { ...came.current, at: Date.now() }; };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  return useCallback(() => (came.current.isShown && document.visibilityState !== "hidden" ? came.current.at : undefined), []);
}
