import { randomBytes } from "node:crypto";

/**
 * Twilio as an alert's calls see it: the account, the Calls API and Studio.
 * It runs the flow the server published, widget by widget, so a flow that
 * leads nowhere or reads the wrong variable fails here.
 */

export const ACCOUNT_SID = `AC${"1".repeat(32)}`;
export const AUTH_TOKEN = "a".repeat(32);

/** How a call goes. `end`: nobody answers, after `rings` reads of it.
 *  `keys`: answered, and what is pressed each time a key is asked for (""
 *  is silence, as after the last); `hold`: the line then stays open until
 *  `press` or `hangUp`. */
export type CallPlan = { end: "no-answer" | "busy" | "failed"; rings?: number } | { keys: string[]; hold?: boolean };

export interface StandInCall {
  sid: string;
  to: string;
  from: string;
  status: string;
  createdAt: string;
  /** What was read out on it, in order. */
  said: string[];
  /** Status reads so far. */
  reads: number;
  /** Ended from outside, not by the flow or the phone. */
  cut?: boolean;
  /** Reads until the flow's last words are said. */
  closing?: number;
  plan: CallPlan;
  run?: StandInRun;
}

interface Widget {
  name: string;
  type: string;
  transitions: Array<{ event: string; next?: string; conditions?: Array<{ arguments: string[]; type: string; value: string }> }>;
  properties: Record<string, unknown>;
}

interface StandInRun {
  sid: string;
  flow: { sid: string; states: Widget[]; initial: string };
  to: string;
  from: string;
  active: boolean;
  createdAt: string;
  context: { flow: { data: Record<string, unknown>; channel: { address: string } }; contact: { channel: { address: string } }; widgets: Record<string, Record<string, string>> };
  /** The widget the run waits in. */
  at?: Widget;
  /** That widget was read out already, on a line held open. */
  asked?: boolean;
}

const FINAL = new Set(["completed", "busy", "no-answer", "failed", "canceled"]);

export class TwilioStandIn {
  readonly calls: StandInCall[] = [];
  readonly flows: Array<{ sid: string; name: string; states: Widget[]; initial: string }> = [];
  readonly runs: StandInRun[] = [];
  /** How the next calls go, in order (then: they ring out unanswered). */
  readonly plans: CallPlan[] = [];
  /** Numbers bought, in order (each one is billed). */
  readonly bought: string[] = [];
  readonly faults = {
    /** Requests answered "Service Unavailable", once each ("GET /Calls.json"). */
    once: [] as RegExp[],
    /** This many lists of runs, and of calls, do not have the newest yet. */
    runsUnlisted: 0,
    callsUnlisted: 0,
    /** Twilio refuses the keys from now on. */
    revoked: false,
    /** This many reads of a call fail (a server that lost Twilio). */
    callReads: 0,
    /** The next start of a run goes through, but its answer is lost. */
    startUnanswered: false,
    /** The same, but the answer breaks off in the middle. */
    startCutOff: false,
    /** The flow's last words take this many reads of the call. */
    lastWords: 0,
    /** The next start of a run neither goes through nor is answered. */
    startLost: false,
    startDelayMs: 0,
    /** Studio takes no run. */
    studioRefuses: false,
    /** Studio starts the run, but cannot place its call. */
    runPlacesNoCall: false,
    /** Why the Calls API places no call. */
    callsRefused: undefined as string | undefined
  };

  constructor(private readonly options: { type?: "Trial" | "Full"; numbers?: string[]; verified?: string[] } = {}) {}

  /** The call going on now. */
  live(): StandInCall | undefined {
    return this.calls.find((call) => !FINAL.has(call.status));
  }

  /** A key pressed on a call that is held open. */
  press(call: StandInCall, key: string): void {
    if (call.run && call.status === "in-progress") this.go(call.run, [key], true);
  }

  hangUp(call: StandInCall): void {
    this.finish(call, "completed");
  }

  /** Answers a request to any of Twilio's services. */
  async answer(address: string, init?: RequestInit): Promise<Response> {
    const url = new URL(address);
    const auth = new Headers(init?.headers).get("authorization");
    if (this.faults.revoked || auth !== `Basic ${Buffer.from(`${ACCOUNT_SID}:${AUTH_TOKEN}`).toString("base64")}`) return refusal(401, "Authenticate");
    const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")).entries());
    const posted = init?.method === "POST";
    const failing = this.faults.once.findIndex((request) => request.test(`${init?.method ?? "GET"} ${url.pathname}`));
    if (failing >= 0) {
      this.faults.once.splice(failing, 1);
      return refusal(503, "Service Unavailable");
    }
    if (url.pathname.startsWith("/v2/Flows")) return this.studio(url, posted, form);
    const path = url.pathname.replace(`/2010-04-01/Accounts/${ACCOUNT_SID}`, "");
    if (path === ".json") return Response.json({ sid: ACCOUNT_SID, friendly_name: "My first account", type: this.options.type ?? "Trial", status: "active" });
    if (path === "/OutgoingCallerIds.json") return Response.json({ outgoing_caller_ids: (this.options.verified ?? ["+35799000222"]).map((phone_number) => ({ phone_number })) });
    if (path === "/AvailablePhoneNumbers/US/Local.json") return Response.json({ available_phone_numbers: [{ phone_number: `+1415555${String(300 + this.bought.length).padStart(4, "0")}` }] });
    if (path === "/IncomingPhoneNumbers.json") {
      if (!posted) return Response.json({ incoming_phone_numbers: (this.options.numbers ?? ["+14155550134"]).map((phone_number) => ({ phone_number, friendly_name: phone_number, capabilities: { voice: true } })) });
      this.bought.push(form.PhoneNumber);
      return Response.json({ phone_number: form.PhoneNumber, friendly_name: form.PhoneNumber }, { status: 201 });
    }
    return this.callsApi(path, url, posted, form);
  }

  // --- calls -------------------------------------------------------------------

  private callsApi(path: string, url: URL, posted: boolean, form: Record<string, string>): Response {
    if (path === "/Calls.json" && posted) {
      if (this.faults.callsRefused) return refusal(400, this.faults.callsRefused);
      const call = this.ring(form.From, form.To);
      call.said.push(...[...form.Twiml.matchAll(/<Say[^>]*>([^<]*)<\/Say>/g)].map((match) => match[1]));
      return Response.json({ ...shown(call), status: "queued" }, { status: 201 });
    }
    if (path === "/Calls.json") {
      const between = this.calls.filter((call) => call.from === url.searchParams.get("From") && call.to === url.searchParams.get("To"));
      const unlisted = this.faults.callsUnlisted > 0 ? this.faults.callsUnlisted-- && 1 : 0;
      return Response.json({ calls: between.reverse().slice(unlisted).map(shown) });
    }
    const call = this.calls.find((item) => path === `/Calls/${item.sid}.json`);
    if (!call) return refusal(404, "The requested resource was not found");
    if (posted) {
      call.cut = !FINAL.has(call.status);
      if (form.Status === "completed" || call.status === "queued" || call.status === "ringing") this.finish(call, form.Status);
      return Response.json(shown(call));
    }
    if (this.faults.callReads > 0) {
      this.faults.callReads -= 1;
      return refusal(503, "Service Unavailable");
    }
    call.reads += 1;
    if (call.closing !== undefined && (call.closing -= 1) <= 0) this.finish(call, "completed");
    if (call.status === "ringing" && call.reads > ("end" in call.plan ? call.plan.rings ?? 1 : 1)) this.pickUp(call);
    return Response.json(shown(call));
  }

  private ring(from: string, to: string): StandInCall {
    const call: StandInCall = { sid: `CA${hex()}`, from, to, status: "ringing", createdAt: new Date().toISOString(), said: [], reads: 0, plan: this.plans.shift() ?? { end: "no-answer" } };
    this.calls.push(call);
    return call;
  }

  private pickUp(call: StandInCall): void {
    if ("end" in call.plan) return this.finish(call, call.plan.end);
    call.status = "in-progress";
    if (!call.run) {
      if (!call.plan.hold) this.finish(call, "completed");
      return;
    }
    const placing = call.run.at;
    call.run.at = next(call.run, placing, "answered");
    this.go(call.run, [...call.plan.keys], call.plan.hold === true);
  }

  private finish(call: StandInCall, status: string): void {
    if (FINAL.has(call.status)) return;
    call.status = status;
    if (call.run) call.run.active = false;
  }

  // --- Studio ------------------------------------------------------------------

  private async studio(url: URL, posted: boolean, form: Record<string, string>): Promise<Response> {
    const [, , , flowSid, , runSid, context] = url.pathname.split("/");
    if (!flowSid) {
      if (!posted) return Response.json({ flows: this.flows.map((flow) => ({ sid: flow.sid, friendly_name: flow.name, status: "published" })), meta: { next_page_url: null } });
      const definition = JSON.parse(form.Definition) as { states: Widget[]; initial_state: string };
      const flow = { sid: `FW${hex()}`, name: form.FriendlyName, states: definition.states, initial: definition.initial_state };
      this.flows.push(flow);
      return Response.json({ sid: flow.sid, status: form.Status }, { status: 201 });
    }
    const flow = this.flows.find((item) => item.sid === flowSid);
    if (!flow) return refusal(404, "The requested resource was not found");
    if (!runSid && posted) return this.start(flow, form);
    if (!runSid) {
      const since = Date.parse(url.searchParams.get("DateCreatedFrom") ?? "");
      const unlisted = this.faults.runsUnlisted > 0 ? this.faults.runsUnlisted-- && 1 : 0;
      return Response.json({ executions: this.runs.filter((run) => run.flow === flow && Date.parse(run.createdAt) >= since).reverse().slice(unlisted).map(shownRun) });
    }
    const run = this.runs.find((item) => item.sid === runSid);
    if (!run) return refusal(404, "The requested resource was not found");
    if (context) return Response.json({ execution_sid: run.sid, context: run.context });
    if (posted) {
      if (!run.active) return refusal(409, "The execution has ended already");
      // Its call goes on, silent: ending a run does not hang it up.
      run.active = false;
      run.at = undefined;
    }
    return Response.json(shownRun(run));
  }

  private async start(flow: TwilioStandIn["flows"][number], form: Record<string, string>): Promise<Response> {
    if (this.faults.startDelayMs) await new Promise((resolve) => setTimeout(resolve, this.faults.startDelayMs));
    if (this.faults.studioRefuses) return refusal(403, "Studio is not available for this account");
    if (this.faults.startLost) {
      this.faults.startLost = false;
      return refusal(503, "Service Unavailable");
    }
    const other = this.runs.find((run) => run.active && run.to === form.To && run.from === form.From);
    if (other) return refusal(409, `Execution ${other.sid} is already active for this contact.`, { conflicting_execution_sid: other.sid });
    const run: StandInRun = {
      sid: `FN${hex()}`, flow, to: form.To, from: form.From, active: true, createdAt: new Date().toISOString(),
      context: { flow: { data: JSON.parse(form.Parameters) as Record<string, unknown>, channel: { address: form.From } }, contact: { channel: { address: form.To } }, widgets: {} }
    };
    this.runs.push(run);
    run.at = next(run, widget(run, flow.initial), "incomingRequest");
    if (this.faults.runPlacesNoCall) run.active = false;
    else if (run.at?.type === "make-outgoing-call-v2") this.ring(text(run, run.at.properties.from), text(run, run.at.properties.to)).run = run;
    if (this.faults.startUnanswered) {
      this.faults.startUnanswered = false;
      return refusal(503, "Service Unavailable");
    }
    if (this.faults.startCutOff) {
      this.faults.startCutOff = false;
      return new Response("{\"sid\": \"FN", { status: 201 });
    }
    return Response.json(shownRun(run), { status: 201 });
  }

  /** Runs on until a key is waited for on a held line, or to the flow's end. */
  private go(run: StandInRun, keys: string[], hold: boolean): void {
    const call = this.calls.find((item) => item.run === run);
    if (!call) throw new Error("The run has no call.");
    while (run.active && run.at) {
      const at: Widget = run.at;
      if (at.type === "gather-input-on-call") {
        if (!run.asked) call.said.push(text(run, at.properties.say));
        run.asked = hold && !keys.length;
        if (run.asked) return;
        const key = keys.shift() ?? "";
        if (key) run.context.widgets[at.name] = { Digits: key, CallSid: call.sid };
        run.at = next(run, at, key ? "keypress" : "timeout");
      } else if (at.type === "split-based-on") {
        const matched = at.transitions.find((way) => way.conditions?.every((condition) => text(run, condition.arguments[0]) === condition.value));
        run.at = matched ? widget(run, matched.next) : next(run, at, "noMatch");
      } else if (at.type === "say-play") {
        call.said.push(text(run, at.properties.say));
        run.at = next(run, at, "audioComplete");
      } else throw new Error(`The flow led to ${at.name}, a ${at.type}.`);
    }
    if (run.at || FINAL.has(call.status)) return;
    if (this.faults.lastWords) call.closing = this.faults.lastWords;
    else this.finish(call, "completed");
  }
}

function widget(run: StandInRun, name: string | undefined): Widget | undefined {
  if (!name) return undefined;
  const found = run.flow.states.find((state) => state.name === name);
  if (!found) throw new Error(`The flow has no widget ${name}.`);
  return found;
}

function next(run: StandInRun, from: Widget | undefined, event: string): Widget | undefined {
  const way = from?.transitions.find((transition) => transition.event === event);
  if (!way) throw new Error(`${from?.name ?? "The flow"} has no way out for ${event}.`);
  return widget(run, way.next);
}

/** A widget's text with its {{variables}} read from the run. */
function text(run: StandInRun, template: unknown): string {
  return String(template).replace(/\{\{([\w.]+)\}\}/g, (_match, path: string) =>
    String(path.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], run.context) ?? ""));
}

function hex(): string {
  return randomBytes(16).toString("hex");
}

function shown(call: StandInCall): Record<string, unknown> {
  return { sid: call.sid, from: call.from, to: call.to, status: call.status, date_created: call.createdAt };
}

function shownRun(run: StandInRun): Record<string, unknown> {
  return { sid: run.sid, flow_sid: run.flow.sid, status: run.active ? "active" : "ended", date_created: run.createdAt };
}

function refusal(status: number, message: string, details?: Record<string, unknown>): Response {
  return Response.json({ message, status, ...(details ? { details } : {}) }, { status });
}
