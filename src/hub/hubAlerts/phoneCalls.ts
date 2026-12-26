import { URGENT_ALERT_CALL_ATTEMPTS, URGENT_ALERT_CALL_RETRY_MS } from "../../shared/urgentAlerts";
import { AlertChannelError, TWILIO_FINAL_STATUSES, spokenAlert, type TwilioKeys } from "../alertChannels";
import { messageOf } from "./alertText";
import { OPEN_STATES } from "./constants";
import type { PhoneCallLook } from "./phoneLine";
import type { AlertRecord, PhoneCall, StoredPhone } from "./types";
import type { HubAlertModules } from "./modules";
import type { HubAlertDependencies } from "./dependencies";

/** Twilio not answering about a call for this long: it counts as ended. */
const LOST_CALL_MS = 10 * 60_000;
/** The same for one Twilio never said it placed: the next one is due sooner. */
const LOST_START_MS = 60_000;

/** Alerts as phone calls. */
export class PhoneCalls {
  readonly polls = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly alerts: Pick<HubAlertModules, "alertFlow" | "alertRecords" | "alertSettings" | "phoneLine" | "telegramAlerts">,
    private readonly deps: Pick<HubAlertDependencies, "log" | "now" | "options">
  ) {}

  async placeCall(alertId: string): Promise<void> {
    const settings = await this.alerts.alertSettings.settings();
    const placing = await this.alerts.alertRecords.serialize(async () => {
      const record = await this.alerts.alertRecords.record(alertId);
      if (!record || !OPEN_STATES.includes(record.view.state) || record.call || record.nextCallAt === undefined) return undefined;
      if (await this.deps.options.storage.conversationTombstones().isDeleted(record.conversationId)) {
        // Its chat is gone: nobody can close it any more, so nothing rings.
        delete record.nextCallAt;
        delete record.view.callAt;
        record.view.state = "unanswered";
        await this.alerts.alertRecords.save(record);
        this.deps.log("hub.alert.chat-deleted", { alertId });
        return undefined;
      }
      if (!settings.phone) {
        // The phone was disconnected while it waited: Telegram is all there is.
        delete record.nextCallAt;
        delete record.view.callAt;
        record.view.phone = false;
        record.view.state = "waiting";
        await this.alerts.alertRecords.save(record);
        await this.alerts.alertRecords.writeCard(record);
        return undefined;
      }
      // One call at a time: this one is placed when the line is free.
      if (this.alerts.phoneLine.heldUntil() !== undefined) return undefined;
      // Kept before Twilio is asked: Got it meanwhile stops this call, and a
      // restart finds it.
      const call = this.alerts.phoneLine.newCall(settings.phone);
      delete record.nextCallAt;
      delete record.view.callAt;
      record.call = call;
      record.view.callMode = "keypad";
      record.view.calls.push({ attempt: record.view.calls.length + 1, startedAt: this.deps.now().toISOString(), status: "queued" });
      record.view.state = "calling";
      try {
        await this.alerts.alertRecords.save(record);
      } catch (error) {
        this.alerts.phoneLine.release(call.ref);
        throw error;
      }
      await this.alerts.alertRecords.writeCard(record);
      return { record, call: { ...call }, keys: settings.phone };
    });
    if (!placing) return;
    void this.alerts.telegramAlerts.editTelegram(placing.record).catch(() => undefined);
    if (await this.place(placing.record, placing.call, placing.keys)) this.pollCall(alertId, placing.call.ref);
  }

  /** Asks Twilio for the call; true once it is under way. */
  private async place(record: AlertRecord, call: PhoneCall, keys: TwilioKeys): Promise<boolean> {
    const alertId = record.view.id;
    let seen: PhoneCallLook = { status: "queued", pressed: false };
    try {
      await this.alerts.phoneLine.place(keys, call, spokenAlert(record.announcedAs ?? record.requester, record.chatTitle, record.text));
    } catch (error) {
      seen = { status: "failed", pressed: false, refused: error instanceof AlertChannelError ? error : new AlertChannelError("Twilio could not be reached.", 0) };
      this.deps.log("hub.alert.call.failed", { alertId, message: messageOf(error) });
    }
    return this.note(alertId, call, keys, seen);
  }

  /** A call that ended without Got it: another in a few minutes, or none left. */
  private afterCallEnded(record: AlertRecord): void {
    delete record.call;
    if (record.view.calls.length < URGENT_ALERT_CALL_ATTEMPTS) {
      const retryMs = this.deps.options.callRetryMs ?? URGENT_ALERT_CALL_RETRY_MS;
      record.nextCallAt = this.deps.now().getTime() + retryMs;
      record.view.callAt = new Date(record.nextCallAt).toISOString();
      record.view.state = "calling";
    } else {
      record.view.state = "unanswered";
      delete record.view.callAt;
    }
  }

  pollCall(alertId: string, ref: string): void {
    if (this.alerts.alertFlow.closed) return;
    this.stopPolling(alertId);
    let failingSince: number | undefined;
    const tick = (): void => {
      this.polls.delete(alertId);
      void this.checkCall(alertId, ref, failingSince).then((again) => {
        failingSince = undefined;
        if (again && !this.alerts.alertFlow.closed) {
          const poll = setTimeout(tick, this.deps.options.callPollMs ?? 4_000);
          poll.unref?.();
          this.polls.set(alertId, poll);
        }
      }, (error: unknown) => {
        failingSince ??= this.deps.now().getTime();
        this.deps.log("hub.alert.poll.error", { alertId, message: messageOf(error) });
        // Another alert does not wait long for a call nothing is known of.
        this.alerts.alertFlow.reschedule();
        if (!this.alerts.alertFlow.closed) {
          const poll = setTimeout(tick, (this.deps.options.callPollMs ?? 4_000) * 3);
          poll.unref?.();
          this.polls.set(alertId, poll);
        }
      });
    };
    const poll = setTimeout(tick, this.deps.options.callPollMs ?? 4_000);
    poll.unref?.();
    this.polls.set(alertId, poll);
  }

  stopPolling(alertId: string): void {
    const poll = this.polls.get(alertId);
    if (poll) clearTimeout(poll);
    this.polls.delete(alertId);
  }

  /** One look at a call; true while it goes on. */
  private async checkCall(alertId: string, ref: string, failingSince: number | undefined): Promise<boolean> {
    const record = await this.alerts.alertRecords.record(alertId);
    if (record?.call?.ref !== ref) {
      this.over(ref);
      return false;
    }
    const call = record.call;
    const keys = await this.keysOf(call);
    if (!keys) {
      // The phone was disconnected while it rang.
      void this.endCall(call);
      return this.note(alertId, call, keys, { status: "canceled", pressed: false });
    }
    let seen: PhoneCallLook;
    try {
      seen = await this.alerts.phoneLine.look(keys, call);
    } catch (error) {
      const known = (call.run || call.callSid) && !(error instanceof AlertChannelError && error.status === 404);
      if (failingSince === undefined || this.deps.now().getTime() - failingSince < (known ? LOST_CALL_MS : LOST_START_MS)) throw error;
      seen = { status: "failed", pressed: false, ...(error instanceof AlertChannelError ? { refused: error } : {}) };
    }
    if (seen.pressed) {
      this.alerts.phoneLine.release(ref);
      await this.alerts.alertFlow.acknowledge(alertId, "call");
      return false;
    }
    // Got it meanwhile: it is not placed again.
    const going = await this.note(alertId, call, keys, seen);
    return going && seen.lost ? this.place(record, call, keys) : going;
  }

  /** Writes down how a call stands; true while it goes on. */
  private async note(alertId: string, call: PhoneCall, keys: TwilioKeys | undefined, seen: PhoneCallLook): Promise<boolean> {
    const noted = await this.alerts.alertRecords.serialize(async () => {
      const record = await this.alerts.alertRecords.record(alertId);
      if (!record || record.call?.ref !== call.ref) return { going: false };
      const before = JSON.stringify(record);
      const shown = record.view.calls.at(-1);
      record.call = call;
      if (shown) shown.status = seen.status;
      if (!TWILIO_FINAL_STATUSES.has(seen.status)) {
        // Queued, ringing or talking all read "Calling now": the card is
        // written again only when the call ends.
        if (JSON.stringify(record) !== before) await this.alerts.alertRecords.save(record);
        return { going: true };
      }
      if (shown) {
        shown.endedAt = this.deps.now().toISOString();
        if (seen.refused) shown.error = seen.refused.message;
      }
      this.afterCallEnded(record);
      this.alerts.phoneLine.release(call.ref);
      await this.alerts.alertRecords.save(record);
      await this.alerts.alertRecords.writeCard(record);
      return { going: false, record };
    });
    if (seen.refused && keys) await this.alerts.alertSettings.keysRefused(seen.refused, keys);
    if (noted.record) {
      this.alerts.alertFlow.reschedule();
      void this.alerts.telegramAlerts.editTelegram(noted.record).catch(() => undefined);
    }
    return noted.going;
  }

  /** Got it came another way, or the phone is gone: the call stops. */
  async endCall(call: PhoneCall): Promise<void> {
    await this.alerts.phoneLine.hangUp(await this.keysOf(call).catch(() => undefined), call);
    this.over(call.ref);
  }

  /** The line is free: another alert's call may be due. */
  private over(ref: string): void {
    this.alerts.phoneLine.release(ref);
    this.alerts.alertFlow.reschedule();
  }

  /** The account a call was placed with, unless another is connected now. */
  private async keysOf(call: PhoneCall): Promise<StoredPhone | undefined> {
    const { phone } = await this.alerts.alertSettings.settings();
    return phone?.accountSid === call.accountSid ? phone : undefined;
  }
}
