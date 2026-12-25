const CLOCK = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit", hour12: false });
const DAY_AND_CLOCK = new Intl.DateTimeFormat([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

const shown = (format: Intl.DateTimeFormat, moment: string): string => Number.isNaN(Date.parse(moment)) ? "" : format.format(new Date(moment));

/** "14:02". Empty for a moment the server did not give. */
export const clockOf = (moment: string): string => shown(CLOCK, moment);
/** "24 Dec, 14:02", for what is read on another day. */
export const dayAndClockOf = (moment: string): string => shown(DAY_AND_CLOCK, moment);

/** "now", "5m", "3h", "2d". */
export const shortAge = (at: string, now: number): string => {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (!(minutes >= 1)) return "now";
  if (minutes < 60) return `${minutes}m`;
  return minutes < 24 * 60 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / (24 * 60))}d`;
};

/** "12s", "3m 4s", "1h 2m": how long a turn or a task works or has worked. */
export const lengthOf = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return `${seconds}s`;
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};
