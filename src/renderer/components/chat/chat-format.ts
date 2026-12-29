// Reused: toLocaleTimeString builds a formatter on every call, and every message row
// formats its time on every render. Rebuilt when the time zone changes, which a
// formatter does not follow by itself.
let chatTimeFormat: { format: Intl.DateTimeFormat; zoneOffset: number } | undefined;

export function formatChatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return date.toLocaleTimeString();
  }
  const zoneOffset = new Date().getTimezoneOffset();
  if (!chatTimeFormat || chatTimeFormat.zoneOffset !== zoneOffset) {
    chatTimeFormat = { format: new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit", hour12: false }), zoneOffset };
  }
  return chatTimeFormat.format.format(date);
}

/** The time, with the day in front of it when that is not today. */
export function formatChatMoment(value: string): string {
  const date = new Date(value);
  const today = date.toDateString() === new Date().toDateString();
  return today ? formatChatTime(value) : `${date.toLocaleDateString([], { day: "numeric", month: "short" })}, ${formatChatTime(value)}`;
}

/** The whole date and the time, for the tooltip of a time shown as a clock only. */
export function formatChatFullMoment(value: string): string {
  const day = new Date(value).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });
  return `${day}, ${formatChatTime(value)}`;
}

export function defaultImageFilename(mimeType: string): string {
  if (mimeType === "image/jpeg") {
    return "image.jpg";
  }
  if (mimeType === "image/webp") {
    return "image.webp";
  }
  return "image.png";
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}
