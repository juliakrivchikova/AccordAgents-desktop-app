export { formatWorkedDuration as lengthOf } from "../../shared/timeWords";

const CLOCK = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit", hour12: false });
const DAY_AND_CLOCK = new Intl.DateTimeFormat([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

const shown = (format: Intl.DateTimeFormat, moment: string): string => Number.isNaN(Date.parse(moment)) ? "" : format.format(new Date(moment));

/** "14:02". Empty for a moment the server did not give. */
export const clockOf = (moment: string): string => shown(CLOCK, moment);
/** "24 Dec, 14:02", for what is read on another day. */
export const dayAndClockOf = (moment: string): string => shown(DAY_AND_CLOCK, moment);
