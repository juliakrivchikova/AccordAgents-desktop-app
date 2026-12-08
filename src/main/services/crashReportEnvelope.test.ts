import assert from "node:assert/strict";
import test from "node:test";
import {
  Client, createTransport, logger, makeOfflineTransport, makeSession, resolvedSyncPromise, setCurrentClient,
  type BaseTransportOptions, type ClientOptions, type Envelope, type Event, type Integration, type OfflineTransportOptions
} from "@sentry/core";
import { scrubUsageLog } from "../../shared/crashReportPrivacy";
import { USAGE_REPORTS_TURNED_OFF } from "../../shared/usageSignals";
import { isOnlySignalEnvelope, outgoingEnvelopeIntegration, prepareOutgoingEnvelope } from "./crashReportEnvelope";
import { closeReporting, closingSignal, mayLeaveAfterStop } from "./crashReportShutdown";

class RecordingClient extends Client {
  constructor(options: ClientOptions) {
    super(options);
  }

  eventFromException(): PromiseLike<Event> {
    return resolvedSyncPromise({});
  }

  eventFromMessage(): PromiseLike<Event> {
    return resolvedSyncPromise({});
  }
}

// Like the Electron SDK's session integration with sendOnCreate: the first
// session leaves while the client is still being set up.
const sessionAtSetup: Integration = {
  name: "SessionAtSetup",
  setup(client) {
    client.captureSession(makeSession({ release: "AccordAgents@1.11.9+mac", environment: "production" }));
  }
};

function startClient(teamDevice: boolean): Envelope[] {
  const sent: Envelope[] = [];
  const client = new RecordingClient({
    dsn: "https://public@o1.ingest.de.sentry.io/1",
    integrations: [sessionAtSetup, outgoingEnvelopeIntegration({ teamDevice })],
    transport: () => ({
      send: (envelope: Envelope) => {
        sent.push(JSON.parse(JSON.stringify(envelope)) as Envelope);
        return resolvedSyncPromise({});
      },
      flush: () => resolvedSyncPromise(true)
    }),
    stackParser: () => [],
    release: "AccordAgents@1.11.9+mac",
    environment: "production"
  });
  client.init();
  return sent;
}

function sessionEnvironments(sent: Envelope[]): unknown[] {
  return sent.flatMap((envelope) => (envelope[1] as Array<[{ type?: string }, { attrs?: { environment?: unknown } }]>)
    .filter(([header]) => header.type === "session")
    .map(([, payload]) => payload.attrs?.environment));
}

test("a team device's very first session, sent while the SDK starts, already goes to team", () => {
  assert.deepEqual(sessionEnvironments(startClient(true)), ["team"]);
  assert.deepEqual(sessionEnvironments(startClient(false)), ["production"], "a real installation keeps its channel");
});

test("the last look moves sessions and still drops logs that are not usage signals", () => {
  const session = { sid: "s", attrs: { release: "AccordAgents@1.11.9+mac", environment: "beta" } };
  const logs = {
    items: [
      { body: "first_chat", attributes: { milestone: { value: "first_chat", type: "string" }, team_device: { value: true, type: "boolean" }, chat_title: { value: "Acme", type: "string" } } },
      { body: "Sending prompt to @taylor", attributes: {} }
    ]
  };
  const header = { type: "log", item_count: 2 };
  const items: Array<[{ type?: string; item_count?: number }, unknown]> = [[{ type: "session" }, session], [header, logs], [{ type: "log" }, { items: [{ body: "x" }] }]];
  prepareOutgoingEnvelope(items, { teamDevice: true });
  assert.equal(session.attrs.environment, "team");
  assert.equal(items.length, 2, "a log item with nothing left is removed");
  assert.equal(header.item_count, 1);
  assert.deepEqual(logs.items, [{ body: "first_chat", attributes: { milestone: { value: "first_chat", type: "string" }, team_device: { value: true, type: "boolean" } } }]);

  const kept = { sid: "s", attrs: { environment: "beta" } };
  prepareOutgoingEnvelope([[{ type: "session" }, kept]], { teamDevice: false });
  assert.equal(kept.attrs.environment, "beta");
});

test("a first turn's records leave with their own attributes only, whatever path they took", () => {
  const value = (v: unknown, type = typeof v === "boolean" ? "boolean" : typeof v === "number" ? "integer" : "string") => ({ value: v, type });
  const waiting = {
    milestone: value("first_turn_waiting"), team_device: value(false), provider_family: value("claude-code"), elapsed: value("2m"),
    turn_state: value("waiting_for_user"), waiting_for: value("permission"), output_seen: value(true), window_in_front: value(false)
  };
  const outcome = {
    milestone: value("first_turn_outcome"), turn_outcome: value("not_started"), failure_kind: value("not_ready"), attempt: value(1), waiting_for: value("none")
  };
  const logs = {
    items: [
      { body: "first_turn_waiting", attributes: { ...waiting, attempt: value(1), turn_outcome: value("failed"), chat_title: value("Acme") } },
      { body: "first_turn_outcome", attributes: { ...outcome, elapsed: value("10m"), output_seen: value(true) } },
      { body: "first_turn_waiting", attributes: { milestone: value("first_turn_waiting"), elapsed: value("5m"), waiting_for: value("Bash: rm -rf"), output_seen: value("yes") } },
      { body: "daily_active", attributes: { milestone: value("daily_active"), waiting_for: value("permission"), window_in_front: value(true) } }
    ]
  };
  prepareOutgoingEnvelope([[{ type: "log", item_count: 4 }, logs]], { teamDevice: false });
  assert.deepEqual(logs.items, [
    { body: "first_turn_waiting", attributes: waiting },
    { body: "first_turn_outcome", attributes: outcome },
    { body: "first_turn_waiting", attributes: { milestone: value("first_turn_waiting") } },
    { body: "daily_active", attributes: { milestone: value("daily_active") } }
  ]);
});

/** A client with the SDK's own offline queue over a transport whose request
 *  ends as `request` says: what the quit's wait (crashReporting.ts
 *  flushUsageSignals) is told when it flushes. */
function quitStand(request: () => Promise<{ statusCode: number }>) {
  const queue: Envelope[] = [];
  let requests = 0;
  const client = new RecordingClient({
    dsn: "https://public@o1.ingest.de.sentry.io/1",
    integrations: [outgoingEnvelopeIntegration({ teamDevice: false })],
    transport: makeOfflineTransport((options: BaseTransportOptions) => createTransport(options, () => {
      requests += 1;
      return request();
    })),
    transportOptions: {
      flushAtStartup: false,
      createStore: () => ({
        push: async (envelope) => { queue.push(envelope); },
        unshift: async (envelope) => { queue.unshift(envelope); },
        shift: async () => undefined
      }),
      shouldStore: () => true
    } as Partial<OfflineTransportOptions>,
    stackParser: () => [],
    enableLogs: true,
    beforeSendLog: (log) => scrubUsageLog(log),
    release: "AccordAgents@1.11.20+mac",
    environment: "production"
  });
  setCurrentClient(client);
  client.init();
  logger.info("first_turn_outcome", { milestone: "first_turn_outcome", turn_outcome: "interrupted", waiting_for: "permission", attempt: 1 });
  return { client, queue, requests: () => requests };
}

test("the quit's wait is told the record left once it was sent or kept for the next start, and not while it is on its way", async () => {
  const sent = quitStand(() => new Promise((resolve) => setTimeout(() => resolve({ statusCode: 200 }), 50)));
  assert.equal(await sent.client.flush(1000), true);
  assert.equal(sent.requests(), 1);

  // Offline: the SDK keeps it and sends it at the next start; the app must
  // not send it again then.
  const offline = quitStand(() => new Promise((_resolve, reject) => setTimeout(() => reject(new Error("ENOTFOUND")), 20)));
  assert.equal(await offline.client.flush(1000), true);
  assert.equal(offline.queue.length, 1);

  // Still on its way when the wait ends: the app sends it again at the next start.
  const slow = quitStand(() => new Promise((resolve) => setTimeout(() => resolve({ statusCode: 200 }), 400)));
  assert.equal(await slow.client.flush(100), false);
  await slow.client.flush(1000);
});

test("only the kinds of record the app sends leave; feedback, metrics, spans and the like do not", () => {
  const event = { message: "error" };
  const items: Array<[{ type?: string; item_count?: number }, unknown]> = [
    [{ type: "event" }, event],
    [{ type: "feedback" }, { contexts: { device: { memory_size: 1 } } }],
    [{ type: "trace_metric" }, {}],
    [{ type: "span" }, {}],
    [{ type: "transaction" }, {}],
    [{ type: "attachment" }, "bytes"],
    [{ type: "session" }, { sid: "s", attrs: { environment: "beta" } }],
    [{ type: "client_report" }, {}],
    [{}, {}]
  ];
  prepareOutgoingEnvelope(items, { teamDevice: false });
  assert.deepEqual(items.map(([header]) => header.type), ["event", "session", "client_report"]);
  assert.equal(items[0][1], event, "an error event goes as beforeSend left it");
});

test("while reports are turned off, only the turned-off signal leaves, alone and scrubbed", () => {
  const signal = {
    body: "reports_turned_off",
    attributes: {
      milestone: { value: "reports_turned_off", type: "string" },
      team_device: { value: true, type: "boolean" },
      "user.id": { value: "6f1c1a52-6f3b-4d7a-9d55-3f1e0f6f2b10", type: "string" },
      locale: { value: "ru-RU", type: "string" }
    }
  };
  const logs = { items: [{ body: "first_chat", attributes: { milestone: { value: "first_chat", type: "string" } } }, signal] };
  const header = { type: "log", item_count: 2 };
  const items: Array<[{ type?: string; item_count?: number }, unknown]> = [
    [{ type: "event" }, { message: "error" }],
    [{ type: "session" }, { sid: "s", attrs: { environment: "beta" } }],
    [{ type: "client_report" }, {}],
    [header, logs],
    [{ type: "log", item_count: 1 }, { items: [{ body: "first_reply", attributes: { milestone: { value: "first_reply", type: "string" } } }] }]
  ];
  prepareOutgoingEnvelope(items, { teamDevice: false, onlySignal: USAGE_REPORTS_TURNED_OFF });
  assert.equal(items.length, 1);
  assert.equal(header.item_count, 1);
  assert.deepEqual(logs.items, [{
    body: "reports_turned_off",
    attributes: {
      milestone: { value: "reports_turned_off", type: "string" },
      team_device: { value: true, type: "boolean" },
      "user.id": { value: "6f1c1a52-6f3b-4d7a-9d55-3f1e0f6f2b10", type: "string" }
    }
  }], "the other usage signals and the language go");

  const nothing: Array<[{ type?: string }, unknown]> = [[{ type: "session" }, {}], [{ type: "event" }, {}]];
  prepareOutgoingEnvelope(nothing, { teamDevice: false, onlySignal: USAGE_REPORTS_TURNED_OFF });
  assert.deepEqual(nothing, []);
});

test("the transport lets through an envelope only when it is the one signal and nothing else", () => {
  const log = (body: string) => ({ body, attributes: { milestone: { value: body, type: "string" } } });
  const envelope = (...items: unknown[]) => [{}, items] as unknown as Envelope;
  assert.equal(isOnlySignalEnvelope(envelope([{ type: "log" }, { items: [log("reports_turned_off")] }]), USAGE_REPORTS_TURNED_OFF), true);
  assert.equal(isOnlySignalEnvelope(envelope([{ type: "log" }, { items: [log("reports_turned_off"), log("first_chat")] }]), USAGE_REPORTS_TURNED_OFF), false);
  assert.equal(isOnlySignalEnvelope(envelope([{ type: "log" }, { items: [log("reports_turned_off")] }], [{ type: "session" }, {}]), USAGE_REPORTS_TURNED_OFF), false);
  assert.equal(isOnlySignalEnvelope(envelope([{ type: "log" }, { items: [log("first_chat")] }]), USAGE_REPORTS_TURNED_OFF), false);
  assert.equal(isOnlySignalEnvelope(envelope([{ type: "log" }, { items: [{ body: "reports_turned_off", attributes: {} }] }]), USAGE_REPORTS_TURNED_OFF), false);
  assert.equal(isOnlySignalEnvelope(envelope([{ type: "event" }, {}]), USAGE_REPORTS_TURNED_OFF), false);
  assert.equal(isOnlySignalEnvelope(envelope(), USAGE_REPORTS_TURNED_OFF), false);
});

function logBodies(envelope: Envelope): unknown[] {
  return (envelope[1] as Array<[{ type?: string }, { items?: Array<{ body?: unknown }> }]>)
    .flatMap(([header, payload]) => header.type === "log" ? (payload.items ?? []).map((log) => log.body) : [header.type]);
}

interface Stand {
  client: RecordingClient;
  delivered: Envelope[];
  queue: Envelope[];
  stop(): void;
}

/** A client wired as crashReporting.ts wires it: the envelope hook, and the
 *  offline queue with its shouldSend and shouldStore. */
function startStand(): Stand {
  let active = true;
  const delivered: Envelope[] = [];
  const queue: Envelope[] = [];
  const offline: Partial<OfflineTransportOptions> = {
    flushAtStartup: false,
    createStore: () => ({
      push: async (envelope) => { queue.push(envelope); },
      unshift: async (envelope) => { queue.unshift(envelope); },
      shift: async () => queue.shift()
    }),
    shouldSend: (envelope) => active || mayLeaveAfterStop(envelope),
    shouldStore: () => active
  };
  const client = new RecordingClient({
    dsn: "https://public@o1.ingest.de.sentry.io/1",
    integrations: [outgoingEnvelopeIntegration({ teamDevice: true, onlySignal: closingSignal })],
    transport: makeOfflineTransport((_options: BaseTransportOptions) => ({
      send: (envelope: Envelope) => {
        delivered.push(JSON.parse(JSON.stringify(envelope)) as Envelope);
        return resolvedSyncPromise({});
      },
      flush: () => resolvedSyncPromise(true)
    })),
    transportOptions: offline,
    stackParser: () => [],
    enableLogs: true,
    beforeSendLog: (log) => scrubUsageLog(log),
    release: "AccordAgents@1.11.20+mac",
    environment: "production"
  });
  setCurrentClient(client);
  client.init();
  // An earlier launch's signal waits in the queue; this launch's step is
  // still in the buffer when reports stop.
  queue.push([{}, [[{ type: "log" }, { items: [{ body: "first_reply", attributes: { milestone: { value: "first_reply", type: "string" } } }] }]]] as unknown as Envelope);
  logger.info("first_chat", { milestone: "first_chat", team_device: true, locale: "ru-RU" });
  return { client, delivered, queue, stop: () => { active = false; } };
}

const sentry = (client: RecordingClient) => ({ getClient: () => client, close: (timeout?: number) => client.close(timeout), logger });

/** After the stop: the queue's own retry runs, then the app goes on logging. */
async function goOn(client: RecordingClient): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 300));
  logger.info("first_reply", { milestone: "first_reply", team_device: true });
  client.captureSession(makeSession({ release: "AccordAgents@1.11.20+mac", environment: "production" }));
  await client.flush(100);
  await new Promise((resolve) => setTimeout(resolve, 300));
}

test("turning reports off sends the signal as the last envelope: nothing buffered, queued or captured after it leaves", async () => {
  const stand = startStand();
  stand.stop();
  const closed = closeReporting(sentry(stand.client), { teamDevice: true });
  assert.equal(closingSignal(), USAGE_REPORTS_TURNED_OFF);
  stand.client.captureSession(makeSession({ release: "AccordAgents@1.11.20+mac", environment: "production" }));
  await closed;
  assert.equal(closingSignal(), undefined);
  assert.equal(stand.client.getOptions().enabled, false);
  await goOn(stand.client);

  assert.deepEqual(stand.delivered.map(logBodies), [["reports_turned_off"]]);
  const [, [[, payload]]] = stand.delivered[0] as unknown as [unknown, Array<[unknown, { items: Array<{ attributes: Record<string, { value: unknown }> }> }]>];
  assert.deepEqual(Object.keys(payload.items[0].attributes).filter((key) => !key.startsWith("sentry.")).sort(), ["milestone", "team_device"]);
  assert.equal(payload.items[0].attributes.team_device.value, true);
  assert.deepEqual(stand.queue, [], "nothing is kept for a later launch");
});

test("reports stopped for any other reason send nothing at all", async () => {
  const stand = startStand();
  stand.stop();
  await closeReporting(sentry(stand.client));
  assert.equal(stand.client.getOptions().enabled, false);
  await goOn(stand.client);
  assert.deepEqual(stand.delivered, []);
});
