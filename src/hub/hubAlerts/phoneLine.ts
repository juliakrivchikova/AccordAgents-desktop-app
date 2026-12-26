import { randomBytes } from "node:crypto";
import { URGENT_ALERT_RING_SECONDS, type UrgentAlertCallStatus } from "../../shared/urgentAlerts";
import { AlertChannelError, TWILIO_FINAL_STATUSES, TwilioClient, type TwilioCall } from "../alertChannels";
import { TwilioStudio, studioCallData, type StudioRun } from "../twilioStudio";
import { callTwiml, delay, messageOf } from "./alertText";
import type { PhoneCall, PhoneNumbers } from "./types";
import type { HubAlertDependencies } from "./dependencies";

/** How long a run whose start was not answered is looked for, and how long a
 *  run may go on without a call, before the call is placed another way. */
const LOST_AFTER_MS = 30_000;

/** Looks at a call that ended before "1 was not pressed" is believed: Studio
 *  may write the last key down a moment after. More when it does not answer. */
const LOOKS_AFTER_END = 2;
const LOOKS_AFTER_END_UNREAD = 5;

const HANG_UP_TRIES = 5;

/** What one look at a call found. */
export interface PhoneCallLook {
  status: UrgentAlertCallStatus;
  /** 1 was pressed on it. */
  pressed: boolean;
  /** Why it could not be placed. */
  refused?: AlertChannelError;
}

/** The start of a run went unanswered: it may ring all the same. */
class RunUnanswered extends Error {}

/**
 * Places a call that asks for 1, says how it goes, and hangs it up. The call
 * runs in Twilio Studio (twilioStudio.ts); one Studio does not take is placed
 * as a plain call, so the phone rings all the same (no key is heard on it)
 * or Twilio says why it can't. Twilio lets one run go at a time from one
 * number to another, so the callers place one call at a time.
 */
export class PhoneLine {
  /** The alerts' flow of each account, looked up once. */
  private readonly flows = new Map<string, Promise<string>>();

  constructor(private readonly deps: Pick<HubAlertDependencies, "fetchImpl" | "log" | "now" | "options">) {}

  /** A call about to be placed; kept before Twilio is asked, so one whose
   *  answer is lost (or that a restart cut off) is found again. */
  newCall(): PhoneCall {
    return { ref: randomBytes(12).toString("base64url"), startedAt: this.deps.now().getTime() };
  }

  /** Places it, noting in `call` how it is found again. Fails when Twilio
   *  refuses it. */
  async place(phone: PhoneNumbers, call: PhoneCall, spoken: string): Promise<void> {
    try {
      const { flow, sid, createdAt } = await this.startRun(phone, call.ref, spoken);
      call.run = { flow, sid, createdAt };
    } catch (error) {
      this.deps.log("hub.alert.studio.start-failed", { message: messageOf(error), unanswered: error instanceof RunUnanswered });
      if (!(error instanceof RunUnanswered)) await this.placePlain(phone, call, spoken);
    }
  }

  async look(phone: PhoneNumbers, call: PhoneCall, spoken: string): Promise<PhoneCallLook> {
    if (!call.run && !call.plain && !await this.findRun(phone, call)) {
      if (this.age(call) < this.lostAfterMs()) return { status: "queued", pressed: false };
      return this.placeAgain(phone, call, spoken);
    }
    if (!call.callSid && call.run) {
      // Read before the calls are: one that ended has its call listed by now.
      const run = await this.studio(phone).run(call.run.flow, call.run.sid);
      const placed = await this.findCall(phone, call.run);
      if (!placed) {
        if (run.active && this.age(call) < this.lostAfterMs()) return { status: "queued", pressed: false };
        if (run.active) await this.endRun(phone, run);
        call.again = true;
        return this.placeAgain(phone, call, spoken);
      }
      call.callSid = placed.sid;
    }
    const { status } = await this.twilio(phone).call(call.callSid ?? "");
    if (!call.run || (status !== "in-progress" && status !== "completed")) return { status, pressed: false };
    const keys = await this.studio(phone).heard(call.run).then((heard) => heard.keys, (error: unknown) => {
      this.deps.log("hub.alert.studio.read-failed", { message: messageOf(error) });
      return undefined;
    });
    if (keys?.includes("1")) return { status, pressed: true };
    if (status === "completed") {
      call.looksAfterEnd = (call.looksAfterEnd ?? 0) + 1;
      if (call.looksAfterEnd < (keys ? LOOKS_AFTER_END : LOOKS_AFTER_END_UNREAD)) return { status: "in-progress", pressed: false };
      this.deps.log("hub.alert.studio.no-confirmation", { keysHeard: keys?.length ?? -1 });
    }
    return { status, pressed: false };
  }

  /** Ends the call, whether it rings, talks or is only being placed. */
  async hangUp(phone: PhoneNumbers, call: PhoneCall): Promise<void> {
    if (!call.run && !call.plain) await this.findRun(phone, call);
    const { run } = call;
    let runEnded = !run;
    for (let attempt = 0; attempt < HANG_UP_TRIES; attempt += 1) {
      const found = call.callSid ? await this.twilio(phone).call(call.callSid) : run ? await this.findCall(phone, run) : undefined;
      if (!found && !run) return;
      if (found && TWILIO_FINAL_STATUSES.has(found.status)) break;
      if (found) await this.twilio(phone).endCall(found.sid, found.status === "queued" || found.status === "ringing" || found.status === "initiated");
      if (run && !runEnded) {
        await this.endRun(phone, run);
        runEnded = true;
      }
      // Looked at again: it may have been answered, or come up, meanwhile.
      await delay((this.deps.options.callPollMs ?? 4_000) / 4);
    }
    if (run && !runEnded) await this.endRun(phone, run);
  }

  // --- Twilio ----------------------------------------------------------------------

  private async startRun(phone: PhoneNumbers, ref: string, spoken: string): Promise<StudioRun> {
    const studio = this.studio(phone);
    const start = async (flow: string): Promise<StudioRun> => {
      try {
        return await studio.start(flow, phone.from, phone.to, studioCallData(ref, spoken));
      } catch (error) {
        if (error instanceof AlertChannelError && (error.status === 0 || error.status >= 500)) throw new RunUnanswered(error.message);
        throw error;
      }
    };
    const flow = await this.flow(phone);
    try {
      return await start(flow);
    } catch (error) {
      if (!(error instanceof AlertChannelError)) throw error;
      if (error.status === 404) {
        // The flow was deleted in the Twilio Console.
        this.flows.delete(phone.accountSid);
        return start(await this.flow(phone));
      }
      const other = error.details.conflicting_execution_sid;
      if (error.status !== 409 || typeof other !== "string") throw error;
      // Calls are placed one at a time, so this one is a leftover: a call
      // whose start was not answered, or one just confirmed.
      const { sid, createdAt } = await studio.run(flow, other);
      await this.hangUp(phone, { ref: "", startedAt: 0, run: { flow, sid, createdAt } });
      return start(flow);
    }
  }

  /** Started once more when nothing came of the first start, then plain. */
  private async placeAgain(phone: PhoneNumbers, call: PhoneCall, spoken: string): Promise<PhoneCallLook> {
    const plain = call.again === true;
    call.again = true;
    call.startedAt = this.deps.now().getTime();
    delete call.run;
    try {
      await (plain ? this.placePlain(phone, call, spoken) : this.place(phone, call, spoken));
      return { status: "queued", pressed: false };
    } catch (error) {
      if (!(error instanceof AlertChannelError)) throw error;
      return { status: "failed", pressed: false, refused: error };
    }
  }

  private async placePlain(phone: PhoneNumbers, call: PhoneCall, spoken: string): Promise<void> {
    const placed = await this.twilio(phone).createCall({ to: phone.to, from: phone.from, twiml: callTwiml(spoken), ringSeconds: URGENT_ALERT_RING_SECONDS });
    if (!placed.sid) throw new AlertChannelError("Twilio did not say which call it placed.", 0);
    call.plain = true;
    call.callSid = placed.sid;
  }

  /** The run of a call whose start was not answered, by the call's own name. */
  private async findRun(phone: PhoneNumbers, call: PhoneCall): Promise<boolean> {
    const flow = await this.flow(phone);
    // Minutes to spare: the two clocks may differ.
    for (const run of await this.studio(phone).runsSince(flow, call.startedAt - 5 * 60_000)) {
      if ((await this.studio(phone).heard(run)).ref !== call.ref) continue;
      call.run = { flow, sid: run.sid, createdAt: run.createdAt };
      return true;
    }
    return false;
  }

  /** The call a run placed: the first between the two numbers since it began
   *  (Studio does not say which it is until somebody answers). */
  private async findCall(phone: PhoneNumbers, run: Pick<StudioRun, "createdAt">): Promise<TwilioCall | undefined> {
    const calls = await this.twilio(phone).callsBetween(phone.from, phone.to);
    return calls.filter((call) => (call.createdAt ?? 0) >= run.createdAt).at(-1);
  }

  private async endRun(phone: PhoneNumbers, run: Pick<StudioRun, "flow" | "sid">): Promise<void> {
    await this.studio(phone).end(run).catch((error: unknown) => {
      // 409: it had ended by itself.
      if (!(error instanceof AlertChannelError) || error.status !== 409) this.deps.log("hub.alert.studio.end-failed", { message: messageOf(error) });
    });
  }

  private flow(phone: PhoneNumbers): Promise<string> {
    const known = this.flows.get(phone.accountSid);
    if (known) return known;
    const flow = this.studio(phone).flow();
    this.flows.set(phone.accountSid, flow);
    flow.catch(() => this.flows.delete(phone.accountSid));
    return flow;
  }

  private age(call: PhoneCall): number {
    return this.deps.now().getTime() - call.startedAt;
  }

  private lostAfterMs(): number {
    return this.deps.options.callLostMs ?? LOST_AFTER_MS;
  }

  private twilio(phone: PhoneNumbers): TwilioClient {
    return new TwilioClient(phone.accountSid, phone.authToken, this.deps.fetchImpl, this.deps.options.twilioBaseUrl);
  }

  private studio(phone: PhoneNumbers): TwilioStudio {
    return new TwilioStudio(phone, this.deps.fetchImpl, this.deps.options.twilioBaseUrl);
  }
}
