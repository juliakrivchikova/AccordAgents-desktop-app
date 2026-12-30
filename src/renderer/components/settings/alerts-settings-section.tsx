import { DeviceMobileIcon, PaperPlaneTiltIcon, HardDrivesIcon } from "@phosphor-icons/react";
import { useCallback, useContext, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  alertsBand,
  alertsFlowChannels,
  alertsPhoneProblem,
  alertsPhoneStatus,
  alertsPhoneTesting,
  alertsPhoneTestLine,
  alertsTelegramStatus,
  alertsTelegramTestLine
} from "../../../shared/urgentAlertSettings";
import { URGENT_ALERT_TEST_STALE_MS, type UrgentAlertSettingsView } from "../../../shared/urgentAlerts";
import { UrgentAlertActionsContext } from "../chat/urgent-alert-context";
import { TelegramConnectDialog } from "./alerts-connect-dialogs";
import { alertRequest, useSettingsWatch } from "./alerts-shared";
import { PhoneConnectDialog } from "./alerts-phone-dialog";
import { AlertsBandPlaceholder, AlertsCallContactRow, AlertsChannelRow, AlertsFlow, AlertsStatusBand } from "./alerts-settings-parts";
import { AwsConfirmDialog } from "./aws-dialog";
import { Spinner } from "@/components/ui/spinner";
import { Delayed } from "@/components/ui/delayed";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";

type Confirm = "remove-telegram" | "different-bot" | "remove-phone";

/** How long after Send test message the page keeps looking for its Got it. */
const TELEGRAM_TEST_WATCH_MS = 2 * 60_000;
/** How long the page keeps looking for a bot's Start or Got it once she left
 *  it unfinished (the page left open does not ask her server for ever). */
const TELEGRAM_FINISH_WATCH_MS = 10 * 60_000;

/**
 * Settings → Alerts, as the User approved it on 2026-11-15 (five reviews,
 * mockup "Settings → Alerts · new page"): a line on top only when an alert
 * would not fully reach her now (2026-11-18), what happens when one comes in
 * (with the wait),
 * and one card for where alerts go, each channel's status beside its name.
 * Everything is kept and done on her server; this page only asks it.
 */
export function AlertsSettingsSection(): JSX.Element {
  useLocale();
  const actions = useContext(UrgentAlertActionsContext);
  const [settings, setSettings] = useState<UrgentAlertSettingsView | undefined>();
  const [loadError, setLoadError] = useState<{ code: string; message: string } | undefined>();
  const [watchFrom, setWatchFrom] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState<"telegram" | "phone" | undefined>();
  const [busy, setBusy] = useState<string | undefined>();
  const [rowError, setRowError] = useState<{ row: "telegram" | "phone" | "wait"; text: string } | undefined>();
  const [confirm, setConfirm] = useState<Confirm | undefined>();
  const [confirmError, setConfirmError] = useState<string | undefined>();

  const load = useCallback(async () => {
    setLoading(true);
    setWatchFrom(Date.now());
    const result = await alertRequest<UrgentAlertSettingsView>({ action: "settings" });
    setLoading(false);
    if (result.ok) {
      setSettings(result.value);
      setLoadError(undefined);
    } else {
      setLoadError(result.error);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const telegram = settings?.telegram;
  const phone = settings?.phone;
  // The page keeps asking while something is under way elsewhere: a test call
  // ringing, a bot waiting for Start or Got it, a test message's Got it.
  // A bot she left unfinished, or one Telegram refused (pressing Start in it
  // ends that), is looked at for a while after the page opened.
  // The while counts from when the error (or the unfinished bot) appeared,
  // not from when the page opened.
  const telegramWaits = Boolean(telegram && (!telegram.connected || telegram.error));
  const telegramError = telegram?.error;
  useEffect(() => { if (telegramWaits) setWatchFrom(Date.now()); }, [telegramWaits, telegramError]);
  const testSentAt = telegram?.lastTest && !telegram.lastTest.gotIt ? Date.parse(telegram.lastTest.at) : Number.NaN;
  // A test ringing, or one whose placing went unanswered (it may still ring,
  // and 1 on it still counts), is watched as long as a call could last.
  const lastPhoneTest = settings?.phone?.lastTest;
  const phoneTestAt = settings && (alertsPhoneTesting(settings) || (lastPhoneTest?.state === "failed" && lastPhoneTest.lost))
    ? Date.parse(lastPhoneTest?.at ?? "") : Number.NaN;
  const deadlines = [
    phoneTestAt + URGENT_ALERT_TEST_STALE_MS,
    telegramWaits ? watchFrom + TELEGRAM_FINISH_WATCH_MS : Number.NaN,
    testSentAt + TELEGRAM_TEST_WATCH_MS
  ].filter((at) => Number.isFinite(at) && at > Date.now());
  const watchUntil = deadlines.length ? Math.max(...deadlines) : undefined;
  useSettingsWatch(Boolean(settings) && !dialog && watchUntil !== undefined, setSettings, watchUntil);

  async function act(name: string, row: "telegram" | "phone" | "wait", run: () => ReturnType<typeof alertRequest<UrgentAlertSettingsView>>): Promise<boolean> {
    setBusy(name);
    setRowError(undefined);
    const result = await run();
    setBusy(undefined);
    if (!result.ok) {
      setRowError({ row, text: result.error.message });
      // What failed may have changed what the server knows (a refused bot,
      // refused keys): the page shows it at once, not after a reload, and the
      // channel's own line then says it (this one would outlive that line).
      const failed = result.error.message;
      void alertRequest<UrgentAlertSettingsView>({ action: "settings" }).then((fresh) => {
        if (!fresh.ok) return;
        setSettings(fresh.value);
        const own = row === "telegram" ? fresh.value.telegram?.error : row === "phone" ? fresh.value.phone?.error : undefined;
        if (own) setRowError((current) => (current?.row === row && current.text === failed ? undefined : current));
      });
      return false;
    }
    setSettings(result.value);
    return true;
  }

  async function confirmed(): Promise<void> {
    const which = confirm;
    if (!which) return;
    setBusy("confirm");
    setConfirmError(undefined);
    const result = await alertRequest<UrgentAlertSettingsView>({ action: which === "remove-phone" ? "phone.disconnect" : "telegram.disconnect" });
    setBusy(undefined);
    if (!result.ok) return setConfirmError(result.error.message);
    setSettings(result.value);
    setConfirm(undefined);
    if (which === "different-bot") setDialog("telegram");
  }

  // A channel's own error already says what went wrong: not said twice.
  const ownError = (row: "telegram" | "phone" | "wait") => (row === "telegram" ? settings?.telegram?.error : row === "phone" ? settings?.phone?.error : undefined);
  const errorFor = (row: "telegram" | "phone" | "wait") => rowError?.row === row && !ownError(row) ? { text: tMessage(rowError.text), tone: "error" as const } : undefined;
  const band = settings ? alertsBand(settings) : undefined;
  const bandAction = band?.action === "reconnect-telegram" ? <Button type="button" size="sm" onClick={() => setDialog("telegram")}>{t("Reconnect Telegram")}</Button>
    : band?.action === "reconnect-phone" ? <Button type="button" size="sm" onClick={() => setDialog("phone")}>{t("Reconnect phone call")}</Button>
    : band?.action === "change-phone" ? <Button type="button" size="sm" onClick={() => setDialog("phone")}>{t("Change phone call")}</Button>
    : band?.action === "set-up-server" && actions ? <Button type="button" variant="outline" size="sm" onClick={() => actions.openServerSettings()}><HardDrivesIcon size={13} aria-hidden /> {t("Set up a server")}</Button>
    : undefined;

  const telegramStatus = settings ? alertsTelegramStatus(settings) : "not-set-up";
  const phoneStatus = settings ? alertsPhoneStatus(settings) : "not-set-up";
  const bot = telegram?.botUsername ? `@${telegram.botUsername}` : t("the bot");
  const testing = settings ? alertsPhoneTesting(settings) : false;
  const telegramTestLine = settings ? alertsTelegramTestLine(settings) : undefined;
  const phoneTestLine = settings ? alertsPhoneTestLine(settings) : undefined;
  return (
    <div className="alerts-settings" data-testid="alerts-settings">
      <p className="alerts-intro">
        {t("When a member raises an urgent alert, it comes to Telegram with a")} <b>{t("Got it")}</b> {t("button. If Got it isn't pressed in time, a call reads it out; press 1 on the call for Got it.")}
      </p>
      {/* When everything works the flow and the Ready pills say it: the band
          comes only when something needs her (the User, 2026-11-18). */}
      {band ? (band.kind === "ok" ? null : <AlertsStatusBand band={band} action={bandAction} />)
        : <AlertsBandPlaceholder loading={loading} error={loadError} onRetry={() => void load()} />}

      {settings ? <>
        <AlertsFlow
          waitMinutes={settings.waitMinutes}
          {...alertsFlowChannels(settings)}
          busy={Boolean(busy)}
          onWait={(minutes) => void act("wait", "wait", () => alertRequest({ action: "wait", minutes }))}
        />
        {rowError?.row === "wait" ? <div className="gen-row-error" role="alert">{tMessage(rowError.text)}</div> : null}

        <section className="gen-section">
          <div className="gen-section-head"><h2 className="gen-section-title">{t("Where alerts go")}</h2></div>
          <div className="gen-card">
            <AlertsChannelRow
              testId="alerts-telegram"
              icon={<PaperPlaneTiltIcon size={17} />}
              name="Telegram"
              status={telegramStatus}
              lines={telegramStatus === "not-set-up" ? [{ text: t("A personal bot sends each alert with a Got it button.") }, errorFor("telegram")]
                : telegramStatus === "not-finished" ? [{ text: telegram?.step === "test" ? t("Waiting for Got it on the test message from {bot}", { bot }) : t("Waiting for Start in {bot}", { bot }) }, errorFor("telegram")]
                : [
                  { text: `${bot}${telegram?.chatName ? ` → ${telegram.chatName}` : ""}` },
                  telegram?.error ? { text: tMessage(telegram.error), tone: "error" } : { text: telegramTestLine ? t(telegramTestLine) : "" },
                  errorFor("telegram")
                ]}
              action={telegramStatus === "ready"
                ? <Button type="button" variant="outline" size="sm" disabled={Boolean(busy)} data-testid="alerts-telegram-test"
                  onClick={() => void act("telegram.test", "telegram", () => alertRequest({ action: "telegram.test" }))}>
                  {busy === "telegram.test" ? <Delayed><Spinner size={13} /></Delayed> : null}{t("Send test message")}
                </Button>
                : <Button type="button" size="sm" data-testid="alerts-connect-telegram" onClick={() => setDialog("telegram")}>
                  {t(telegramStatus === "attention" ? "Reconnect" : telegramStatus === "not-finished" ? "Continue" : "Connect Telegram")}
                </Button>}
              menu={telegram ? [
                ...(telegramStatus === "ready" || telegramStatus === "not-finished" ? [{ label: "Use a different bot" as const, onSelect: () => { setConfirmError(undefined); setConfirm("different-bot"); } }] : []),
                { label: "Remove", danger: true, onSelect: () => { setConfirmError(undefined); setConfirm("remove-telegram"); } }
              ] : undefined}
            />
            <div className="gen-card-divider" />
            <AlertsChannelRow
              testId="alerts-phone"
              icon={<DeviceMobileIcon size={17} />}
              name="Phone call"
              status={phoneStatus}
              lines={!phone ? [{ text: t("Calls if Got it isn't pressed in Telegram.") }, { text: t("Needs a Twilio account · optional") }]
                : [
                  { text: t("Calls {to} from {from}", { to: phone.to, from: phone.from }) },
                  phone.error ? { text: tMessage(phone.error), tone: "error" }
                    : { text: [t("On the call, press 1 for Got it"), phoneTestLine ? t(phoneTestLine) : undefined].filter(Boolean).join(" · "), ...(alertsPhoneProblem(phone) ? { tone: "error" as const } : {}) },
                  phone.trial ? { text: t("Twilio trial: calls reach only numbers verified in Twilio and start with Twilio's notice."), tone: "warn" } : undefined,
                  errorFor("phone")
                ]}
              action={!phone
                ? <Button type="button" variant="outline" size="sm" data-testid="alerts-connect-phone" onClick={() => setDialog("phone")}>{t("Connect phone call")}</Button>
                : phone.error
                  ? <Button type="button" size="sm" data-testid="alerts-connect-phone" onClick={() => setDialog("phone")}>{t("Reconnect")}</Button>
                  : <Button type="button" variant={phoneStatus === "ready" ? "outline" : "default"} size="sm" disabled={Boolean(busy) || testing} data-testid="alerts-phone-test"
                    onClick={() => void act("phone.test", "phone", () => alertRequest({ action: "phone.test" }))}>
                    {busy === "phone.test" || testing ? <Delayed><Spinner size={13} /></Delayed> : null}{t("Test call")}
                  </Button>}
              menu={phone ? [
                ...(phone.error ? [] : [{ label: "Change" as const, onSelect: () => setDialog("phone") }]),
                { label: "Remove", danger: true, onSelect: () => { setConfirmError(undefined); setConfirm("remove-phone"); } }
              ] : undefined}
            />
            {phone?.from ? <AlertsCallContactRow /> : null}
          </div>
        </section>
      </> : null}

      <TelegramConnectDialog open={dialog === "telegram"} settings={settings} onSettings={setSettings} onClose={() => { setDialog(undefined); void load(); }} />
      <PhoneConnectDialog open={dialog === "phone"} settings={settings} onSettings={setSettings} onClose={() => { setDialog(undefined); void load(); }} />
      <AwsConfirmDialog
        open={Boolean(confirm)}
        title={t(confirm === "remove-phone" ? "Remove phone call?" : confirm === "different-bot" ? "Use a different bot?" : "Remove Telegram?")}
        description={confirm === "remove-phone"
          ? t("Alerts won't call. The Twilio account and its numbers stay as they are; a number bought for alerts keeps costing until it is released in Twilio.")
          : confirm === "different-bot"
            ? t("Alerts stop coming from {bot} until the new bot is connected.", { bot })
            : t("Alerts won't come in Telegram. {bot} stays in Telegram; it can be deleted in @BotFather.", { bot })}
        confirmLabel={t(confirm === "different-bot" ? "Continue" : "Remove")}
        danger={confirm !== "different-bot"}
        pending={busy === "confirm"}
        error={confirmError}
        testId="alerts-confirm"
        onConfirm={() => void confirmed()}
        onClose={() => setConfirm(undefined)}
      />
    </div>
  );
}
