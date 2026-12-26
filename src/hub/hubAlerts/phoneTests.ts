import { randomBytes } from "node:crypto";
import { URGENT_ALERT_TEST_STALE_MS, type UrgentAlertCallStatus, type UrgentAlertPhoneTest } from "../../shared/urgentAlerts";
import { AlertChannelError, TWILIO_FINAL_STATUSES } from "../alertChannels";
import { messageOf } from "./alertText";
import { sameKeys, testKeyOf } from "./twilioKeys";
import type { PhoneNumbers, PhoneTestRun } from "./types";
import type { HubAlertModules } from "./modules";
import type { HubAlertDependencies } from "./dependencies";

/** How long a finished test call is remembered, and how many at most. */
const PHONE_TEST_KEEP_MS = 60 * 60_000;

const PHONE_TEST_KEEP_MAX = 20;
const PHONE_TEST_SPOKEN = "This is a test call from AccordAgents. Urgent alerts will be read out like this.";
const PHONE_TEST_NOT_HEARD = "The phone was called, but Twilio Studio didn't take the call, so 1 on it can't be heard.";

/** Test calls from Settings. */
export class PhoneTests {
  readonly tests = new Map<string, PhoneTestRun>();
  readonly testPolls = new Set<ReturnType<typeof setTimeout>>();
  /** A test call being placed (before it is kept): one at a time. */
  private testStarting = false;
  /** The newest test call of each account, number and phone: only its result
   *  is that phone's last test (an older one that ends late does not
   *  overwrite it; a test of other numbers does not stop it). */
  private readonly latestTests = new Map<string, string>();

  constructor(
    private readonly alerts: Pick<HubAlertModules, "alertFlow" | "alertRecords" | "alertSettings" | "phoneCalls" | "phoneLine">,
    private readonly deps: Pick<HubAlertDependencies, "log" | "now" | "options">
  ) {}

  // --- test calls -----------------------------------------------------------------

  /** Whether a test call is under way (one whose end never came stops
   *  counting once no call could last). */
  ringing(): boolean {
    const now = this.deps.now().getTime();
    return this.testStarting || [...this.tests.values()].some((run) => run.result.state === "calling" && now - run.startedAt < URGENT_ALERT_TEST_STALE_MS);
  }

  /** Calls her with a short test: 1 on it proves calls reach her. Its result
   *  lands in the settings when it is a test of exactly the saved phone.
   *  Nothing while another call is under way: each is billed, and two would
   *  ring over each other. */
  async startTest(phone: PhoneNumbers): Promise<PhoneTestRun | undefined> {
    if (this.ringing()) return undefined;
    this.testStarting = true;
    try {
      // In turn with the alerts: one placed just now is seen here, and one
      // that comes due sees this test.
      if (await this.alerts.alertRecords.serialize(() => this.alerts.phoneCalls.calling())) return undefined;
      return await this.placeTest(phone);
    } finally {
      this.testStarting = false;
      // An alert's call that came due meanwhile.
      this.alerts.alertFlow.reschedule();
    }
  }

  private async placeTest(phone: PhoneNumbers): Promise<PhoneTestRun> {
    const run: PhoneTestRun = {
      id: randomBytes(9).toString("base64url"),
      phone,
      call: this.alerts.phoneLine.newCall(),
      result: { state: "calling", at: this.deps.now().toISOString() },
      startedAt: this.deps.now().getTime()
    };
    this.keepTest(run);
    this.latestTests.set(testKeyOf(run), run.id);
    try {
      await this.alerts.phoneLine.place(phone, run.call, PHONE_TEST_SPOKEN);
    } catch (error) {
      await this.refused(run, error);
      return run;
    }
    await this.recordTest(run);
    this.pollTest(run, 0);
    return run;
  }

  /** Twilio did not place it. No answer, Twilio's own trouble, too many
   *  requests: the call may have gone out all the same, so how it went is
   *  unknown, not failed. */
  private async refused(run: PhoneTestRun, error: unknown): Promise<void> {
    const status = error instanceof AlertChannelError ? error.status : 0;
    const unknown = status === 0 || status === 429 || status >= 500;
    run.result = {
      state: "failed",
      at: this.deps.now().toISOString(),
      error: error instanceof AlertChannelError ? error.message : "Twilio could not be reached.",
      ...(unknown ? { lost: true } : {})
    };
    await this.alerts.alertSettings.keysRefused(error, run.phone);
    await this.recordTest(run);
  }

  private keepTest(run: PhoneTestRun): void {
    const now = this.deps.now().getTime();
    for (const [id, kept] of this.tests) {
      // A call still "calling" after an hour never ended for us: gone too.
      if (now - kept.startedAt > PHONE_TEST_KEEP_MS) this.tests.delete(id);
    }
    // Over the limit: the oldest finished ones go (one at a time rings, so
    // there is always a finished one to drop).
    for (const [id, kept] of this.tests) {
      if (this.tests.size < PHONE_TEST_KEEP_MAX) break;
      if (kept.result.state !== "calling") this.tests.delete(id);
    }
    this.tests.set(run.id, run);
  }

  private pollTest(run: PhoneTestRun, failures: number): void {
    if (this.alerts.alertFlow.closed) return;
    const timer = setTimeout(() => {
      this.testPolls.delete(timer);
      void this.alerts.phoneLine.look(run.phone, run.call, PHONE_TEST_SPOKEN)
        .then(async (seen) => {
          if (seen.pressed) await this.finishTest(run, { state: "pressed", at: this.deps.now().toISOString() });
          else if (seen.refused) await this.refused(run, seen.refused);
          else if (TWILIO_FINAL_STATUSES.has(seen.status)) await this.finishTest(run, this.resultOf(run, seen.status));
          else this.pollTest(run, 0);
        }, async (error: unknown) => {
          this.deps.log("hub.alert.test.poll-error", { message: messageOf(error) });
          // The keys were refused mid-call: that is known, and says the phone
          // needs attention. Lost for a few minutes: unknown, not "calling" for ever.
          if (error instanceof AlertChannelError && error.badCredentials) await this.refused(run, error);
          else if (failures >= 30) await this.finishTest(run, { state: "failed", at: this.deps.now().toISOString(), lost: true });
          else this.pollTest(run, failures + 1);
        })
        .catch((error: unknown) => this.deps.log("hub.alert.test.error", { message: messageOf(error) }));
    }, this.deps.options.callPollMs ?? 4_000);
    timer.unref?.();
    this.testPolls.add(timer);
  }

  /** How a test call nobody pressed 1 on went. */
  private resultOf(run: PhoneTestRun, status: UrgentAlertCallStatus): UrgentAlertPhoneTest {
    const at = this.deps.now().toISOString();
    if (run.call.plain && status === "completed") return { state: "failed", at, error: PHONE_TEST_NOT_HEARD };
    return { state: status === "completed" ? "not-pressed" : status === "busy" ? "busy" : status === "failed" ? "failed" : "no-answer", at };
  }

  private async finishTest(run: PhoneTestRun, result: UrgentAlertPhoneTest): Promise<void> {
    run.result = result;
    await this.recordTest(run);
  }

  /** A test of exactly the saved account, number and phone is its last test. */
  private async recordTest(run: PhoneTestRun): Promise<void> {
    // Over: an alert's call that waited for it is placed.
    if (run.result.state !== "calling") this.alerts.alertFlow.reschedule();
    if (this.latestTests.get(testKeyOf(run)) !== run.id) return;
    await this.alerts.alertSettings.updateSettings((current) => {
      const phone = current.phone;
      if (phone && sameKeys(phone, run.phone) && phone.from === run.phone.from && phone.to === run.phone.to) phone.lastTest = { ...run.result };
    }).catch((error: unknown) => this.deps.log("hub.alert.test.record-failed", { message: messageOf(error) }));
  }
}
