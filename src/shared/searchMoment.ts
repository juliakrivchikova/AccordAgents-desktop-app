import type { MemoryError } from "./memory";

const MOMENT = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
export const BEFORE_RULE = "before is a moment in ISO 8601 with its time zone (2026-12-01T09:30:00Z, 2026-12-01T11:30:00+02:00) or a date (2026-12-01, midnight UTC).";

/** The moment a search is bounded by (`before`), as UTC ISO; undefined
 *  when none is asked. A time without its zone is refused: the member's
 *  device and the server may be in different zones. */
export function momentAsked(value: unknown): string | undefined | MemoryError {
  if (value === undefined) return undefined;
  const parts = typeof value === "string" ? MOMENT.exec(value) : null;
  const time = parts ? Date.parse(parts[0]) : Number.NaN;
  // Date.parse rolls 2026-02-30 over to March: the day must be the one written.
  const day = parts ? new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]))) : undefined;
  if (!parts || !day || !Number.isFinite(time) || day.getUTCMonth() !== Number(parts[2]) - 1 || day.getUTCDate() !== Number(parts[3])) {
    return { code: "invalid_request", message: BEFORE_RULE };
  }
  return new Date(time).toISOString();
}
