import { URGENT_ALERT_RING_SECONDS } from "../shared/urgentAlerts";
import { AlertChannelError, speakable, twilioRequest, voiceFor, type AlertFetch, type TwilioKeys } from "./alertChannels";

/**
 * Alert calls as runs of one Twilio Studio flow. Twilio itself asks for the
 * key on the call and keeps it; the server reads it there. So nothing ever
 * connects to the server: 1 is heard on a server that answers only listed
 * addresses, and on the one inside the app, as on any other.
 */

/** The one flow calls run through, found in the account by this name, so a
 *  restart, a move to another server or a lost answer never makes a second.
 *  A definition changed later takes a new name. */
export const ALERTS_FLOW_NAME = "AccordAgents urgent alerts";

/** One call as Studio runs it ("execution" in its API). */
export interface StudioRun {
  flow: string;
  sid: string;
  /** When it started, by Twilio's clock, in ms since the epoch. */
  createdAt: number;
  active: boolean;
}

/** What a run is started with; the flow reads it as `flow.data`. */
export interface StudioCallData extends Record<string, string> {
  /** The server's own name of the call: finds a run whose start was not
   *  answered. */
  ref: string;
  message: string;
  voice: string;
  language: string;
}

export function studioCallData(ref: string, spoken: string): StudioCallData {
  // Studio reads the text as markup: what could open a tag is left out.
  const message = speakable(spoken).replace(/[<>&]/g, " ");
  return { ref, message, ...voiceFor(message) };
}

export class TwilioStudio {
  constructor(
    private readonly keys: TwilioKeys,
    private readonly fetchImpl: AlertFetch = fetch,
    private readonly baseUrl = "https://studio.twilio.com"
  ) {}

  private request<T>(method: "GET" | "POST", path: string, form?: Record<string, string>): Promise<T> {
    return twilioRequest<T>(this.keys, this.fetchImpl, method, `${this.baseUrl}/v2${path}`, form);
  }

  /** The alerts' flow in this account, made when there is none. */
  async flow(): Promise<string> {
    let query = "?PageSize=100";
    while (query) {
      const page: { flows?: Array<{ sid?: unknown; friendly_name?: unknown }>; meta?: { next_page_url?: string | null } } = await this.request("GET", `/Flows${query}`);
      const kept = page.flows?.find((flow) => flow.friendly_name === ALERTS_FLOW_NAME && typeof flow.sid === "string");
      if (kept) return String(kept.sid);
      query = page.meta?.next_page_url ? new URL(page.meta.next_page_url).search : "";
    }
    const made = await this.request<{ sid?: unknown }>("POST", "/Flows", {
      FriendlyName: ALERTS_FLOW_NAME, Status: "published", Definition: JSON.stringify(alertsFlowDefinition())
    });
    if (typeof made.sid !== "string") throw new AlertChannelError("Twilio did not say which flow it made.", 0);
    return made.sid;
  }

  async start(flow: string, from: string, to: string, data: StudioCallData): Promise<StudioRun> {
    return parseRun(flow, await this.request("POST", `/Flows/${flow}/Executions`, { From: from, To: to, Parameters: JSON.stringify(data) }));
  }

  async run(flow: string, sid: string): Promise<StudioRun> {
    return parseRun(flow, await this.request("GET", `/Flows/${flow}/Executions/${sid}`));
  }

  /** The latest runs started since a moment, the newest first. */
  async runsSince(flow: string, since: number): Promise<StudioRun[]> {
    const from = new Date(since).toISOString().replace(/\.\d+Z$/, "+00:00");
    const raw = await this.request<{ executions?: Array<Record<string, unknown>> }>("GET", `/Flows/${flow}/Executions?${new URLSearchParams({ DateCreatedFrom: from, PageSize: "20" }).toString()}`);
    return (raw.executions ?? []).map((entry) => parseRun(flow, entry));
  }

  /** What the run was started with, and the keys pressed on it so far. */
  async heard(run: Pick<StudioRun, "flow" | "sid">): Promise<{ ref?: string; keys: string[] }> {
    const raw = await this.request<{ context?: { flow?: { data?: { ref?: unknown } }; widgets?: Record<string, { Digits?: unknown } | undefined> } }>(
      "GET", `/Flows/${run.flow}/Executions/${run.sid}/Context`);
    const ref = raw.context?.flow?.data?.ref;
    return {
      ...(typeof ref === "string" ? { ref } : {}),
      keys: Object.values(raw.context?.widgets ?? {}).map((widget) => widget?.Digits).filter((digits) => digits !== undefined && digits !== null).map(String)
    };
  }

  /** Nothing more of the run happens. It does not hang up a call by itself. */
  async end(run: Pick<StudioRun, "flow" | "sid">): Promise<void> {
    await this.request("POST", `/Flows/${run.flow}/Executions/${run.sid}`, { Status: "ended" });
  }
}

function parseRun(flow: string, raw: Record<string, unknown>): StudioRun {
  const createdAt = Date.parse(String(raw.date_created ?? ""));
  return { flow, sid: String(raw.sid ?? ""), createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(), active: raw.status !== "ended" };
}

// ---------------------------------------------------------------------------
// The flow

const PROMPT = "Press 1 to confirm. Press 2 to hear it again.";

/** Reads the alert, asks for 1 (twice when nothing is pressed), says "Got
 *  it" to a 1 and reads the alert again on any other key. */
export function alertsFlowDefinition(): Record<string, unknown> {
  const english = { voice: "Polly.Joanna", language: "en-US" };
  return {
    description: "Calls of AccordAgents urgent alerts. Made and used by the AccordAgents server.",
    initial_state: "Trigger",
    flags: { allow_concurrent_calls: true },
    states: [
      {
        name: "Trigger", type: "trigger",
        transitions: [{ event: "incomingMessage" }, { event: "incomingCall" }, { event: "incomingRequest", next: "call" }],
        properties: { offset: { x: 0, y: 0 } }
      },
      {
        name: "call", type: "make-outgoing-call-v2",
        transitions: [{ event: "answered", next: "alert" }, { event: "busy" }, { event: "noAnswer" }, { event: "failed" }],
        properties: {
          from: "{{flow.channel.address}}", to: "{{contact.channel.address}}", timeout: URGENT_ALERT_RING_SECONDS,
          record: false, detect_answering_machine: false, offset: { x: 0, y: 200 }
        }
      },
      ...ask("alert", "{{flow.data.message}}", { voice: "{{flow.data.voice}}", language: "{{flow.data.language}}" }, 1, "prompt", 400),
      ...ask("prompt", PROMPT, english, 8, "reminder", 600),
      ...ask("reminder", PROMPT, english, 8, "goodbye", 800),
      spoken("confirmed", "Got it. Goodbye.", 400),
      spoken("goodbye", "Goodbye.", 1_000)
    ]
  };

  /** Says something and waits for a key: 1 confirms, another key starts over. */
  function ask(name: string, say: string, voice: { voice: string; language: string }, waitSeconds: number, otherwise: string, y: number): object[] {
    const digits = `{{widgets.${name}.Digits}}`;
    return [
      {
        name, type: "gather-input-on-call",
        // "speech" stays unconnected: Studio then does not listen for speech,
        // so a "Hello?" does not cut the alert short.
        transitions: [{ event: "keypress", next: `${name}_key` }, { event: "speech" }, { event: "timeout", next: otherwise }],
        properties: { say, ...voice, loop: 1, timeout: waitSeconds, number_of_digits: 1, stop_gather: true, finish_on_key: "#", gather_language: "en", offset: { x: 0, y } }
      },
      {
        name: `${name}_key`, type: "split-based-on",
        transitions: [
          { event: "noMatch", next: "alert" },
          { event: "match", next: "confirmed", conditions: [{ friendly_name: "1 pressed", arguments: [digits], type: "equal_to", value: "1" }] }
        ],
        properties: { input: digits, offset: { x: 400, y } }
      }
    ];
  }

  function spoken(name: string, say: string, y: number): object {
    return { name, type: "say-play", transitions: [{ event: "audioComplete" }], properties: { say, ...english, loop: 1, offset: { x: 800, y } } };
  }
}
