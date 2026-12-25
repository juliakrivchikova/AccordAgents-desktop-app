import { useEffect, useReducer } from "react";

/** The time as it is drawn: every second until `until` and once more then, and only while something shows it. */
export const useTimeUntil = (until: number): number => {
  const [, tick] = useReducer((ticks: number) => ticks + 1, 0);
  const now = Date.now();
  useEffect(() => {
    if (!(until > now)) return;
    const timer = setTimeout(tick, Math.min(1000, until - now));
    return () => clearTimeout(timer);
  }, [until, now]);
  return now;
};
