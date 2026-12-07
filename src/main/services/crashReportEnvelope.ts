import type { Client, Envelope, Integration } from "@sentry/core";
import { scrubSerializedUsageLogs } from "../../shared/crashReportPrivacy";
import { moveTeamDeviceSessions } from "./teamDevice";

export interface OutgoingEnvelopeOptions {
  /** One of the team's own installations (teamDevice.ts). */
  teamDevice: boolean;
  /** Set while reports are being turned off: this usage signal is the only
   *  record that may still leave, everything else is removed. */
  onlySignal?: string;
}

type EnvelopeItems = Array<[{ type?: string; item_count?: number } | undefined, unknown]>;

/** The kinds of record the app sends: error events (main process and window,
 *  both through beforeSend), sessions, usage logs, and the SDK's counts of
 *  what it dropped. Anything else (feedback, metrics, spans, transactions,
 *  replays, attachments) is built past beforeSend, so it does not leave. */
const SENT_ITEM_TYPES: ReadonlySet<string> = new Set(["event", "session", "sessions", "log", "client_report"]);

/**
 * The last look at everything on its way out. Only the kinds of record the
 * app sends go, a team device's sessions move to their own environment, and
 * every log, whatever path it took (the window's logs and scope attributes
 * skip beforeSendLog), is checked again.
 */
export function prepareOutgoingEnvelope(items: EnvelopeItems, options: OutgoingEnvelopeOptions): void {
  if (options.teamDevice) moveTeamDeviceSessions(items);
  const only = options.onlySignal;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const [header, payload] = items[index];
    const type = header?.type ?? "";
    if (only !== undefined ? type !== "log" : !SENT_ITEM_TYPES.has(type)) {
      items.splice(index, 1);
      continue;
    }
    if (!header || type !== "log") continue;
    const logItems = (payload as { items?: unknown[] } | undefined)?.items;
    const scrubbed = Array.isArray(logItems) ? scrubSerializedUsageLogs(logItems) : [];
    const logs = only !== undefined ? scrubbed.filter((log) => log.body === only) : scrubbed;
    if (logs.length === 0) {
      items.splice(index, 1);
    } else {
      (payload as { items: unknown[] }).items = logs;
      header.item_count = logs.length;
    }
  }
}

/**
 * Whether an envelope holds this one usage signal and nothing else: what the
 * transport still lets through while reports are being turned off. Anything
 * the SDK queued or retries on its own timer fails it.
 */
export function isOnlySignalEnvelope(envelope: Envelope, signal: string): boolean {
  const items = envelope[1] as unknown as EnvelopeItems;
  if (items.length !== 1) return false;
  const [header, payload] = items[0];
  if (header?.type !== "log") return false;
  const logs = (payload as { items?: unknown[] } | undefined)?.items;
  if (!Array.isArray(logs) || logs.length !== 1) return false;
  const log = logs[0] as { body?: unknown; attributes?: { milestone?: { value?: unknown } } } | null;
  return log?.body === signal && log.attributes?.milestone?.value === signal;
}

export interface OutgoingEnvelopeIntegrationOptions {
  teamDevice: boolean;
  /** Read for every envelope; see OutgoingEnvelopeOptions.onlySignal. */
  onlySignal?: () => string | undefined;
}

/**
 * Installs the last look before any integration is set up: the session
 * integration sends the launch's first session while the SDK is still
 * starting, before code after init could listen.
 */
export function outgoingEnvelopeIntegration(options: OutgoingEnvelopeIntegrationOptions): Integration {
  return {
    name: "AccordAgentsOutgoingEnvelope",
    beforeSetup(client: Client) {
      client.on("beforeEnvelope", (envelope) => {
        prepareOutgoingEnvelope(envelope[1] as unknown as EnvelopeItems, {
          teamDevice: options.teamDevice,
          onlySignal: options.onlySignal?.()
        });
      });
    }
  };
}
