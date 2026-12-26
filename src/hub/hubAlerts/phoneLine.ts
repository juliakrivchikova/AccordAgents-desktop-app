import { randomBytes } from "node:crypto";
import { URGENT_ALERT_RING_SECONDS, type UrgentAlertCallStatus } from "../../shared/urgentAlerts";
import { AlertChannelError, TWILIO_FINAL_STATUSES, TwilioClient, type TwilioCall, type TwilioKeys } from "../alertChannels";
import { TwilioStudio, studioCallData, type StudioRun } from "../twilioStudio";
import { callTwiml, delay, messageOf } from "./alertText";
import type { CallNumbers, PhoneCall } from "./types";
import type { HubAlertModules } from "./modules";
import type { HubAlertDependencies } from "./dependencies";

/** How long a run whose start was not answered is looked for, and how long a
 *  run may go on without a call, before the call is placed again. */
const LOST_AFTER_MS = 30_000;

/** Placing a call takes less, however slow Twilio is. */
const PLACING_MS = 5 * 60_000;

/** Looks at a call that ended before "1 was not pressed" is believed: Studio
 *  may write the last key down a moment after. More when it does not answer. */
const LOOKS_AFTER_END = 2;
const LOOKS_AFTER_END_UNREAD = 5;

/** How long a call is being hung up while Twilio fails, in polls of it, and
 *  how many tries it gets however long each takes. */
const HANG_UP_POLLS = 15;
const HANG_UP_TRIES = 5;
/** The same for a leftover that stands in the way of the next call. */
const LEFTOVER_POLLS = 3;
/** Looks for the end of a call 1 was pressed on, half a poll apart. */
const GOODBYE_LOOKS = 10;
/** Times Studio is asked when it has a moment's trouble. */
const STUDIO_TRIES = 3;
/** Looks that find no call of an ended run before there is none. */
const LOOKS_FOR_CALL = 5;

/** What one look at a call found. */
export interface PhoneCallLook {
  status: UrgentAlertCallStatus;
  /** 1 was pressed on it. */
  pressed: boolean;
  /** Nothing came of it: `place` it again. */
  lost?: boolean;
  /** Why it could not be placed. */
  refused?: AlertChannelError;
}

/** A call that holds the line. */
interface Held {
  /** The call as whoever last asked Twilio about it knows it, and with
   *  which keys: the phone may be disconnected while it rings. */
  call: PhoneCall;
  keys?: TwilioKeys;
  /** When it stops holding the line unless Twilio says it goes on. */
  until: number;
  /** Being placed; false when Twilio got nothing to ring. */
  placing?: Promise<boolean>;
  /** Being hung up; it frees the line itself, as does the goodbye. */
  hangingUp?: Promise<void>;
  goodbye?: boolean;
}

/** The start of a run went unanswered: it may ring all the same. */
class RunUnanswered extends Error {}
/** The call was hung up before it was placed. */
class HungUp extends Error {}

/**
 * The phone line: one call at a time, as Twilio lets one run go from one
 * number to another. It places a call that asks for 1, says how it goes and
 * hangs it up. The call runs in Twilio Studio (twilioStudio.ts); one Studio
 * does not take is placed as a plain call, so the phone rings all the same
 * (no key is heard on it) or Twilio says why it can't.
 */
export class PhoneLine {
  /** The calls under way, by the server's names of them. */
  private readonly held = new Map<string, Held>();
  /** The alerts' flow of each account, looked up once. */
  private readonly flows = new Map<string, Promise<string>>();

  constructor(private readonly alerts: Pick<HubAlertModules, "alertFlow">, private readonly deps: Pick<HubAlertDependencies, "fetchImpl" | "log" | "now" | "options">) {}

  /** When the line is free at the latest; undefined when it is free now. */
  heldUntil(): number | undefined {
    const latest = Math.max(0, ...[...this.held.values()].map((held) => held.until));
    return latest > this.now() ? latest : undefined;
  }

  /** A call about to be placed; it holds the line from here on. Kept before
   *  Twilio is asked, so one whose answer is lost (or that a restart cut off)
   *  is found again. */
  newCall(phone: CallNumbers): PhoneCall {
    const call: PhoneCall = { ...numbersOf(phone), ref: randomBytes(12).toString("base64url"), startedAt: this.now() };
    this.hold(call);
    return call;
  }

  /** A call holds the line: one about to be placed, or found after a restart. */
  hold(call: PhoneCall): void {
    this.known(call).until = this.now() + this.quietMs();
  }

  /** The call as the line knows it: the kept copy is older when saving it
   *  failed. */
  latest(kept: PhoneCall): PhoneCall {
    return this.held.get(kept.ref)?.call ?? kept;
  }

  private known(call: PhoneCall, keys?: TwilioKeys): Held {
    const held: Held = this.held.get(call.ref) ?? { call, until: 0 };
    held.call = call;
    if (keys) held.keys = keys;
    this.held.set(call.ref, held);
    return held;
  }

  /** The call is over. */
  release(ref: string): void {
    const held = this.held.get(ref);
    if (held && !held.hangingUp && !held.goodbye) this.free(ref);
  }

  /** Another alert's call may have waited for the line. */
  private free(ref: string): void {
    this.held.delete(ref);
    this.alerts.alertFlow.reschedule();
  }

  /** Places it, noting in `call` how it is found again, or places it again
   *  after a look said it is lost. Fails when Twilio refuses it. */
  async place(keys: TwilioKeys, call: PhoneCall, spoken: string): Promise<void> {
    const held = this.known(call, keys);
    held.until = this.now() + PLACING_MS;
    const placing = this.placeNow(keys, held, spoken);
    held.placing = placing.then(() => true, () => false);
    try {
      await placing;
    } catch (error) {
      if (!(error instanceof HungUp)) throw error;
    } finally {
      delete held.placing;
      held.until = this.now() + this.quietMs();
      // Sooner than an alert that waits was told.
      this.alerts.alertFlow.reschedule();
    }
  }

  /** How it goes. Fails when Twilio does not say. */
  async look(keys: TwilioKeys, call: PhoneCall): Promise<PhoneCallLook> {
    const held = this.known(call, keys);
    const seen = await this.read(keys, call);
    if (!held.hangingUp) held.until = this.now() + this.quietMs();
    if (seen.pressed && !held.goodbye && !TWILIO_FINAL_STATUSES.has(seen.status)) {
      held.goodbye = true;
      void this.goodbye(keys, call).finally(() => this.free(call.ref));
    }
    return seen;
  }

  /** "Got it. Goodbye." is said to its end before the next call. */
  private async goodbye(keys: TwilioKeys, call: PhoneCall): Promise<void> {
    for (let looks = 0; looks < GOODBYE_LOOKS; looks += 1) {
      await delay((this.deps.options.callPollMs ?? 4_000) / 2);
      const now = await this.twilio(keys).call(call.callSid ?? "").catch(() => undefined);
      if (now && TWILIO_FINAL_STATUSES.has(now.status)) return;
    }
  }

  /** Ends the call, whether it rings, talks or is only being placed, trying
   *  on for a while when Twilio does not answer; the line is free then.
   *  Without keys (the phone was disconnected): with those it was placed
   *  with, unless a restart forgot them. */
  async hangUp(keys: TwilioKeys | undefined, given: PhoneCall): Promise<void> {
    const held = this.held.get(given.ref) ?? this.known(given, keys);
    held.until = this.now() + this.quietMs();
    held.hangingUp ??= (async () => {
      // What is being placed right now is known once Twilio answers.
      if (await held.placing === false) return;
      const usable = keys ?? held.keys;
      if (usable) await this.stop(usable, held.call, HANG_UP_POLLS);
    })().finally(() => this.free(given.ref));
    await held.hangingUp;
  }

  // --- a call's course ---------------------------------------------------------

  private async placeNow(keys: TwilioKeys, held: Held, spoken: string): Promise<void> {
    const { call } = held;
    // Studio had its chance: its run placed no call, or never came up, twice.
    const plain = Boolean(call.run) || (call.starts ?? 0) >= 2;
    call.starts = (call.starts ?? 0) + 1;
    if (call.run) {
      // Its call may still come up, and would ring beside the next one.
      if (!call.run.ended) await this.stop(keys, call, HANG_UP_POLLS);
      delete call.run;
      delete call.callSid;
    }
    call.startedAt = this.now();
    if (plain) return this.placePlain(keys, held, spoken);
    try {
      const { flow, sid, createdAt } = await this.patiently(() => this.startRun(keys, held, spoken));
      call.run = { flow, sid, createdAt, knownAt: this.now() };
    } catch (error) {
      if (error instanceof HungUp) throw error;
      this.deps.log("hub.alert.studio.start-failed", { message: messageOf(error), unanswered: error instanceof RunUnanswered });
      // Looked for from now on: Twilio may have taken its time to fail.
      if (error instanceof RunUnanswered) call.startedAt = this.now();
      else await this.placePlain(keys, held, spoken);
    }
  }

  private async read(keys: TwilioKeys, call: PhoneCall): Promise<PhoneCallLook> {
    if (!call.run && !call.plain && !await this.findRun(keys, call)) return this.waited(call.startedAt);
    if (!call.callSid && call.run) {
      // Read before the calls are: one that ended has its call listed by now.
      const run = await this.studio(keys).run(call.run.flow, call.run.sid);
      const placed = await this.findCall(keys, call);
      if (!placed) {
        if (run.active) return this.waited(call.run.knownAt);
        call.run.ended = true;
        return { status: "queued", pressed: false, lost: true };
      }
      call.callSid = placed.sid;
    }
    const { status } = await this.twilio(keys).call(call.callSid ?? "");
    if (!call.run || (status !== "in-progress" && status !== "completed")) return { status, pressed: false };
    const pressed = await this.studio(keys).heard(call.run).then((heard) => heard.keys, (error: unknown) => {
      this.deps.log("hub.alert.studio.read-failed", { message: messageOf(error) });
      return undefined;
    });
    if (pressed?.includes("1")) return { status, pressed: true };
    if (status === "completed") {
      call.looksAfterEnd = (call.looksAfterEnd ?? 0) + 1;
      if (call.looksAfterEnd < (pressed ? LOOKS_AFTER_END : LOOKS_AFTER_END_UNREAD)) return { status: "in-progress", pressed: false };
      this.deps.log("hub.alert.studio.no-confirmation", { keysHeard: pressed?.length ?? -1 });
    }
    return { status, pressed: false };
  }

  /** Not there yet, or lost once it is waited for long enough. */
  private waited(since: number): PhoneCallLook {
    return { status: "queued", pressed: false, ...(this.now() - since < this.lostAfterMs() ? {} : { lost: true }) };
  }

  /** Ends the run and the call it placed. A request Twilio does not answer is
   *  made again until the call is over. */
  private async stop(keys: TwilioKeys, call: PhoneCall, polls: number): Promise<void> {
    const pollMs = this.deps.options.callPollMs ?? 4_000;
    const giveUpAt = Date.now() + polls * pollMs;
    const done = { run: false, looks: 0 };
    for (let tries = 1; ; tries += 1) {
      const over = await this.stopOnce(keys, call, done).catch((error: unknown) => {
        this.deps.log("hub.alert.call.end-failed", { message: messageOf(error) });
        return false;
      });
      if (over) return;
      if (tries >= HANG_UP_TRIES && Date.now() >= giveUpAt) break;
      // Looked at again: it may have been answered, or come up, meanwhile.
      await delay(tries < LOOKS_FOR_CALL ? pollMs / 4 : pollMs);
    }
    this.deps.log("hub.alert.call.end-gave-up", {});
  }

  /** One try; true once nothing of the call is left. */
  private async stopOnce(keys: TwilioKeys, call: PhoneCall, done: { run: boolean; looks: number }): Promise<boolean> {
    // Its start was not answered: it may ring yet, until it counts as lost.
    if (!call.run && !call.plain && !await this.findRun(keys, call)) return this.waited(call.startedAt).lost === true;
    // The run first: one that has not placed its call places none then.
    if (call.run && !done.run) done.run = await this.endRun(keys, call.run);
    const found = call.callSid ? await this.twilio(keys).call(call.callSid) : await this.findCall(keys, call);
    if (!found) return done.run && (done.looks += 1) >= LOOKS_FOR_CALL;
    call.callSid = found.sid;
    if (TWILIO_FINAL_STATUSES.has(found.status)) return true;
    await this.twilio(keys).endCall(found.sid, found.status === "queued" || found.status === "ringing" || found.status === "initiated");
    return false;
  }

  // --- Twilio ----------------------------------------------------------------------

  /** A moment's trouble does not cost the call its keys. Only for what
   *  started no run: that one is looked for instead (RunUnanswered). */
  private async patiently<T>(ask: () => Promise<T>): Promise<T> {
    for (let tries = 1; ; tries += 1) {
      try {
        return await ask();
      } catch (error) {
        const passing = error instanceof AlertChannelError && (error.status === 0 || error.status === 429 || error.status >= 500);
        if (!passing || tries >= STUDIO_TRIES) throw error;
        await delay((this.deps.options.callPollMs ?? 4_000) / 4);
      }
    }
  }

  private async startRun(keys: TwilioKeys, held: Held, spoken: string): Promise<StudioRun> {
    const { call } = held;
    const studio = this.studio(keys);
    const start = async (flow: string): Promise<StudioRun> => {
      if (held.hangingUp) throw new HungUp();
      const run = await studio.start(flow, call.from, call.to, studioCallData(call.ref, spoken)).catch((error: unknown) => {
        if (error instanceof AlertChannelError && (error.status === 0 || error.status >= 500)) throw new RunUnanswered(error.message);
        throw error;
      });
      // Taken, but the answer was cut off.
      if (!run.sid) throw new RunUnanswered("Twilio did not say which run it started.");
      return run;
    };
    const flow = await this.flow(keys);
    try {
      return await start(flow);
    } catch (error) {
      if (!(error instanceof AlertChannelError)) throw error;
      if (error.status === 404) {
        // The flow was deleted in the Twilio Console.
        this.flows.delete(keys.accountSid);
        return start(await this.flow(keys));
      }
      const other = error.details.conflicting_execution_sid;
      if (error.status !== 409 || typeof other !== "string") throw error;
      // The line is free, so this one is a leftover: a call whose start was
      // not answered, or one the server stopped following.
      const { sid, createdAt } = await studio.run(flow, other);
      await this.stop(keys, { ...numbersOf(call), ref: "", startedAt: 0, run: { flow, sid, createdAt, knownAt: this.now() } }, LEFTOVER_POLLS);
      return start(flow);
    }
  }

  private async placePlain(keys: TwilioKeys, held: Held, spoken: string): Promise<void> {
    if (held.hangingUp) throw new HungUp();
    const { call } = held;
    const placed = await this.twilio(keys).createCall({ to: call.to, from: call.from, twiml: callTwiml(spoken), ringSeconds: URGENT_ALERT_RING_SECONDS });
    if (!placed.sid) throw new AlertChannelError("Twilio did not say which call it placed.", 0);
    call.plain = true;
    call.callSid = placed.sid;
  }

  /** The run of a call whose start was not answered, by the call's own name. */
  private async findRun(keys: TwilioKeys, call: PhoneCall): Promise<boolean> {
    const flow = await this.flow(keys);
    // Minutes to spare: the two clocks may differ.
    for (const run of await this.studio(keys).runsSince(flow, call.startedAt - 5 * 60_000)) {
      if ((await this.studio(keys).heard(run)).ref !== call.ref) continue;
      call.run = { flow, sid: run.sid, createdAt: run.createdAt, knownAt: this.now() };
      return true;
    }
    return false;
  }

  /** The call a run placed: the first between the two numbers since it began
   *  (Studio does not say which it is until somebody answers). */
  private async findCall(keys: TwilioKeys, { from, to, run }: PhoneCall): Promise<TwilioCall | undefined> {
    const calls = await this.twilio(keys).callsBetween(from, to);
    return calls.filter((call) => run && (call.createdAt ?? 0) >= run.createdAt).at(-1);
  }

  /** False when Twilio did not do it. */
  private async endRun(keys: TwilioKeys, run: Pick<StudioRun, "flow" | "sid">): Promise<boolean> {
    try {
      await this.studio(keys).end(run);
      return true;
    } catch (error) {
      // It had ended by itself, or is gone with its flow.
      if (error instanceof AlertChannelError && (error.status === 409 || error.status === 404)) return true;
      this.deps.log("hub.alert.studio.end-failed", { message: messageOf(error) });
      return false;
    }
  }

  private flow(keys: TwilioKeys): Promise<string> {
    const known = this.flows.get(keys.accountSid);
    if (known) return known;
    const flow = this.studio(keys).flow();
    this.flows.set(keys.accountSid, flow);
    flow.catch(() => this.flows.delete(keys.accountSid));
    return flow;
  }

  private now(): number {
    return this.deps.now().getTime();
  }

  private lostAfterMs(): number {
    return this.deps.options.callLostMs ?? LOST_AFTER_MS;
  }

  /** How long a call holds the line when Twilio says nothing about it. */
  private quietMs(): number {
    return 2 * this.lostAfterMs();
  }

  private twilio(keys: TwilioKeys): TwilioClient {
    return new TwilioClient(keys.accountSid, keys.authToken, this.deps.fetchImpl, this.deps.options.twilioBaseUrl);
  }

  private studio(keys: TwilioKeys): TwilioStudio {
    return new TwilioStudio(keys, this.deps.fetchImpl, this.deps.options.twilioBaseUrl);
  }
}

function numbersOf({ accountSid, from, to }: CallNumbers): CallNumbers {
  return { accountSid, from, to };
}
