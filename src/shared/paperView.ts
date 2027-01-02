/** What the User has open of a chat's papers (POST PaperViewRequest): kept in the server's memory for PAPER_VIEW_LASTS_MS.
 *  A server of before it answers 404, and a device then tells it nothing. */
export const HUB_PAPER_VIEW_PATH = "/v3/paper-view";
export const PAPER_VIEW_LASTS_MS = 60_000;
/** PaperViewRequest.at: a time that only grows while the program runs, however its clock is set meanwhile. */
export const saidAt = (): number => performance.timeOrigin + performance.now();
/** How often a device tells it again while the paper stays open. */
export const PAPER_VIEW_RENEW_MS = 20_000;
