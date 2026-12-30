import { type AppText, appSentence } from "./i18n/appText";

/** How long ago, in the fewest characters: "now", "5m", "3h", "2d", "4w",
 *  "6mo", "1y". Used where a list row has room for little (the sidebar, the
 *  recent chats on New chat, the phone's lists). */
export function formatCompactRelativeTime(value: string, nowMs = Date.now()): AppText {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    return "";
  }
  const diffSeconds = Math.max(0, Math.floor((nowMs - timestamp) / 1000));
  if (diffSeconds < 60) {
    return "now";
  }
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) {
    return appSentence(`${diffMinutes}m`);
  }
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return appSentence(`${diffHours}h`);
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 14) {
    return appSentence(`${diffDays}d`);
  }
  const diffWeeks = Math.floor(diffDays / 7);
  if (diffWeeks < 8) {
    return appSentence(`${diffWeeks}w`);
  }
  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths < 12) {
    return appSentence(`${Math.max(1, diffMonths)}mo`);
  }
  return appSentence(`${Math.max(1, Math.floor(diffDays / 365))}y`);
}

/** How long something works or has worked: "12s", "3m 4s", "1h 2m". */
export function formatWorkedDuration(workedMs: number): AppText {
  const totalSeconds = Math.max(0, Math.floor(workedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return appSentence(`${hours}h ${minutes}m`);
  }
  if (minutes > 0) {
    return appSentence(`${minutes}m ${seconds}s`);
  }
  return appSentence(`${seconds}s`);
}
