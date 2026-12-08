import type { Envelope } from "@sentry/core";
import { USAGE_REPORTS_TURNED_OFF, usageReportsTurnedOffAttributes, type UsageSignalAttributes } from "../../shared/usageSignals";
import { isOnlySignalEnvelope } from "./crashReportEnvelope";

/** How long closing the client waits for what is on its way out. */
const CLOSE_FLUSH_MS = 2000;
/** A send makes the SDK's offline queue look at itself again 100 ms later,
 *  which writes its file back; what reports kept is removed after that. */
const QUEUE_RETRY_SETTLE_MS = 500;

/** The part of the Sentry SDK that closing reports uses. */
export interface ClosingSentry {
  getClient(): { getOptions(): { enabled?: boolean } } | undefined;
  close(timeout?: number): PromiseLike<boolean>;
  logger: { info(message: string, attributes?: UsageSignalAttributes): void };
}

let onlySignal: string | undefined;

/** While reports are being turned off in Settings: the one usage signal that
 *  may still leave. */
export function closingSignal(): string | undefined {
  return onlySignal;
}

/** Whether the transport may still send an envelope after reports stopped:
 *  only the turned-off signal, alone, while the client closes. */
export function mayLeaveAfterStop(envelope: Envelope): boolean {
  return onlySignal !== undefined && isOnlySignalEnvelope(envelope, onlySignal);
}

/**
 * Closes the client so nothing more leaves. With `turnedOff` the signal that
 * reports were turned off is logged first, and close sends it as the last
 * record: the client stays enabled until then (a disabled client sends
 * nothing), while the envelope hook and the transport refuse everything else.
 */
export async function closeReporting(sdk: ClosingSentry, turnedOff?: { teamDevice: boolean }): Promise<void> {
  const client = sdk.getClient();
  if (!client) return;
  if (turnedOff) {
    onlySignal = USAGE_REPORTS_TURNED_OFF;
    try {
      sdk.logger.info(USAGE_REPORTS_TURNED_OFF, usageReportsTurnedOffAttributes(turnedOff.teamDevice));
    } catch {
      // Reporting must never break turning it off.
    }
  } else {
    client.getOptions().enabled = false;
  }
  try {
    await sdk.close(CLOSE_FLUSH_MS);
  } catch {
    // Closed or not, nothing more leaves: the transport refuses while off.
  } finally {
    client.getOptions().enabled = false;
    if (turnedOff) onlySignal = undefined;
  }
  if (turnedOff) await new Promise((resolve) => setTimeout(resolve, QUEUE_RETRY_SETTLE_MS));
}
