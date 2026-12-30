import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { HUB_SETUP_BLOB_PREFIX, HUB_SETUP_STEPS, parseHubServerBlob, type HubSetupState, type HubSetupStep } from "../../../shared/hubSetup";
import { AwsCommandBox, AwsDialog } from "./aws-dialog";
import { ADMIN_COMMAND_TEXT, AwsPasteField, cleanError } from "./aws-shared";
import { Spinner } from "@/components/ui/spinner";
import { Delayed } from "@/components/ui/delayed";
import { t, tc, useLocale, type AppText, tMessage } from "@/renderer/lib/i18n";
import { takeServerSetupRequest } from "../../app/server-setup-request";

const STEP_LABELS: Record<HubSetupStep, AppText> = {
  connecting: "Connect",
  preparing: "Packages",
  uploading: "Program",
  owner: "Owner",
  starting: "Start",
  certificate: "Certificate",
  checking: "Check"
};

const HUB_STATE_REFRESH_MS = 10_000;
/** Typing that pauses this long asks for the command for what was typed. */
const COMMAND_PAUSE_MS = 400;

/** Where a pasted line points, for the User to see before anything is copied
 *  there: read as Install reads it, so a line it refuses names no place. */
export function pastedDestination(text: string): string | undefined {
  try {
    const server = parseHubServerBlob(text);
    return t("{name} at {ip} ({region})", { name: server.instanceName, ip: server.ip, region: server.region });
  } catch {
    return undefined;
  }
}

/**
 * The User's own server: her chats and search are kept on a small server in
 * her AWS account. Setting it up is the AWS setup's shape: one
 * command to run in Terminal with an AWS administrator account, its last line
 * pasted here, and the app installs the rest over SSH.
 */
export function HubServerSection(): JSX.Element {
  useLocale();
  const [state, setState] = useState<HubSetupState>();
  const [open, setOpen] = useState(false);
  const [region, setRegion] = useState("us-east-1");
  const [addresses, setAddresses] = useState("");
  const [command, setCommand] = useState("");
  const [commandError, setCommandError] = useState<string>();
  const [blob, setBlob] = useState("");
  const [error, setError] = useState<string>();
  /** The line the start-over question was about: another line is asked anew. */
  const [askedBlob, setAskedBlob] = useState<string>();
  const mounted = useRef(true);
  /** The newest command asked for: an older answer arriving later is dropped. */
  const commandAsked = useRef(0);
  /** The fields the shown command was asked for ("" once they are edited). */
  const askedFor = useRef("");
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    const refresh = (): void => {
      void window.consensus.getHubSetupState().then((next) => { if (mounted.current) setState(next); }).catch(() => undefined);
    };
    refresh();
    // Whether the server answers changes on its own; an install reports its
    // own progress.
    const timer = window.setInterval(refresh, HUB_STATE_REFRESH_MS);
    const stop = window.consensus.onHubSetupProgress((next) => { if (mounted.current) setState(next); });
    return () => { window.clearInterval(timer); stop(); };
  }, []);

  const loadCommand = async (next: string, allowed = addresses): Promise<void> => {
    const asked = ++commandAsked.current;
    askedFor.current = `${next}\n${allowed}`;
    setCommandError(undefined);
    try {
      const result = await window.consensus.getHubSetupCommand({ region: next.trim(), allowedAddresses: allowed });
      if (mounted.current && asked === commandAsked.current) setCommand(result.command);
    } catch (cause) {
      if (mounted.current && asked === commandAsked.current) { setCommand(""); setCommandError(cleanError(cause)); }
    }
  };
  /** A command made for other fields is never left to copy; the new one is
   *  asked for once typing pauses. */
  const edit = (apply: () => void): void => {
    commandAsked.current += 1;
    askedFor.current = "";
    setCommand("");
    setCommandError(undefined);
    apply();
  };
  const installing = state?.status === "installing";
  /** The sidebar asked for the setup: it opens once the server is known, so
   *  its fields start from the list the server has. */
  const [asked, setAsked] = useState(false);
  const section = useRef<HTMLElement>(null);
  useEffect(() => { if (takeServerSetupRequest()) setAsked(true); }, []);
  useEffect(() => {
    if (!asked || !state) return;
    setAsked(false);
    section.current?.scrollIntoView({ block: "center" });
    setOpen(true);
  }, [asked, state]);
  useEffect(() => {
    if (!open || installing || askedFor.current === `${region}\n${addresses}`) return;
    const timer = window.setTimeout(() => void loadCommand(region, addresses), COMMAND_PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [region, addresses]);
  /** The fields start once per opening: from what the server has when no
   *  install runs, so an update under way is waited for, and a line that
   *  failed leaves what was typed. */
  const filled = useRef(false);
  useEffect(() => {
    if (!open) filled.current = false;
    if (!open || installing || filled.current) return;
    filled.current = true;
    const known = state?.server?.region ?? state?.defaultRegion;
    if (known) setRegion(known);
    // Set up again: the list the server has now, so it is not lost, with
    // this network's address when the server does not let it in.
    const listed = state?.server?.allowedAddresses;
    const allowed = listed ? [...listed, ...(state.refusedAddress ? [`${state.refusedAddress}/32`] : [])].join(", ") : addresses;
    setAddresses(allowed);
    void loadCommand(known ?? region, allowed);
  }, [open, installing]);

  const run = async (request: { blob?: string; startOver?: boolean }): Promise<void> => {
    setError(undefined);
    try {
      const next = await window.consensus.installHub(request);
      if (mounted.current) {
        setState(next);
        setAskedBlob(next.reason === "another-owner" ? request.blob : undefined);
        if (next.status === "ready") { setBlob(""); setOpen(false); }
      }
    } catch (cause) {
      if (mounted.current) setError(cleanError(cause));
    }
  };

  const ready = state?.status === "ready";
  const failed = state?.status === "failed" ? state.message : undefined;
  const askingStartOver = state?.status === "failed" && state.reason === "another-owner" && askedBlob !== undefined && askedBlob === blob;
  const updateAvailable = ready && Boolean(state?.server?.installedVersion && state.server.installedVersion !== state.bundledVersion);
  const current = state?.phase ? HUB_SETUP_STEPS.indexOf(state.phase as HubSetupStep) : -1;
  const failedStep = state?.status === "failed" ? current : -1;
  const onlyFrom = state?.server?.allowedAddresses?.length
    ? ` ${t("Reachable only from {addresses}.", { addresses: state.server.allowedAddresses.join(", ") })}`
    : "";
  const versionPart = state?.server?.installedVersion ? ` · ${t("version {version}", { version: state.server.installedVersion })}` : "";
  const running = state?.url
    ? `${t("Running at {url}{version}. The text of the chats and their search are kept there.", { url: state.url, version: versionPart })}${onlyFrom}`
    : undefined;
  const description = installing
    ? (state?.message ? tMessage(state.message) : t("Setting up…"))
    : running ?? t("Keep the text of the chats and their search on a small server in an AWS account, about $12 a month.");
  const refused = installing ? undefined : state?.refusedAddress;
  const unreachable = ready && !refused && state?.reachable === false;
  const destination = pastedDestination(blob);
  const actionLabel = t(installing ? "Show progress…" : refused ? "Allow this address…" : updateAvailable ? "Update…" : ready ? "Set up again…" : failed ? "Try again…" : "Set up…");
  return (
    <section ref={section} className="gen-section" data-testid="hub-server">
      <div className="gen-section-head">
        <h2 className="gen-section-title">{t("Server")}</h2>
      </div>
      <div className="gen-card">
        <div className="gen-row">
          <div className="gen-row-text">
            <div className="gen-row-title">{t("Lightsail server")}</div>
            <div className="gen-row-desc" data-testid="hub-server-status">{description}</div>
            {!open && (error || failed) ? <div className="gen-row-error" role="alert">{error ?? t("Setup stopped: {reason}", { reason: tMessage(failed ?? "") })}</div> : null}
            {refused ? <div className="gen-row-error" data-testid="hub-server-refused">{t("The server does not let this computer in: this network's address, {address}, is not among the allowed ones.", { address: refused })}</div> : null}
            {unreachable ? <div className="gen-row-error" data-testid="hub-server-unreachable">{t("This computer is not reaching the server right now; it keeps trying.")}</div> : null}
            {ready && !installing ? (state?.notices ?? []).map((notice) => (
              <div key={notice} className="gen-row-desc" data-testid="hub-server-notice">{tMessage(notice)}</div>
            )) : null}
          </div>
          <Button type="button" variant="outline" size="sm" data-testid="hub-server-setup"
            onClick={() => (updateAvailable && !refused ? void run({}) : setOpen(true))}>
            {installing ? <Delayed><Spinner size={14} /></Delayed> : null}
            {actionLabel}
          </Button>
        </div>
      </div>
      <AwsDialog
        open={open}
        title={t("Set up the server")}
        testId="hub-server-dialog"
        onClose={() => setOpen(false)}
        description={t("The command creates a small Lightsail server (2 GB, $12 a month) in the AWS account, or finds the one it made before, and lets this computer in. {adminCommand}, then paste its last line here. The app installs the rest and copies the text of the chats there the first time; attachments stay on this computer.", { adminCommand: t(ADMIN_COMMAND_TEXT) })}
        actions={<>
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>{t(installing ? "Hide" : "Cancel")}</Button>
          {askingStartOver ? (
            <Button type="button" size="sm" data-testid="hub-server-start-over" disabled={installing || !blob.trim()} onClick={() => void run({ blob, startOver: true })}>
              {t("Start over for this computer")}
            </Button>
          ) : (
            <Button type="button" size="sm" data-testid="hub-server-install" disabled={installing || !blob.trim()} onClick={() => void run({ blob })}>
              {installing ? <Delayed><Spinner size={14} /></Delayed> : null}
              {t(installing ? "Installing…" : "Install")}
            </Button>
          )}
        </>}
      >
        <label className="gen-aws-field">
          <span>{t("Region")}</span>
          <input className="gen-input" aria-label={t("AWS region")} value={region} disabled={installing}
            onChange={(event) => { const value = event.target.value; edit(() => setRegion(value)); }} />
        </label>
        <label className="gen-aws-field">
          <span>{t("Allowed addresses")}</span>
          <input className="gen-input" aria-label={t("Allowed addresses")} data-testid="hub-server-addresses" value={addresses} disabled={installing}
            placeholder={t("Any address")} onChange={(event) => { const value = event.target.value; edit(() => setAddresses(value)); }} />
        </label>
        <div className="gen-row-desc">{t("The server lets in only these IPv4 addresses or ranges, separated by commas, such as 203.0.113.7 or 203.0.113.0/24. Empty: any address.")}</div>
        <AwsCommandBox command={command} error={commandError} label={t("Copy server setup command")} testId="hub-server-command" />
        <AwsPasteField value={blob} disabled={installing} onChange={setBlob} ariaLabel={t("Server setup result")} placeholder={`${HUB_SETUP_BLOB_PREFIX}…`} testId="hub-server-paste" />
        {destination ? <div className="gen-row-desc" data-testid="hub-server-destination">{t("Installs on {destination}.", { destination })}</div> : null}
        {installing || state?.status === "failed" ? (
          <ol className="gen-aws-progress" data-testid="hub-server-progress" aria-label={t("Server setup progress")}>
            {HUB_SETUP_STEPS.map((step, index) => {
              const done = index < current;
              const className = done ? "is-done" : index === current && installing ? "is-current" : index === failedStep ? "is-failed" : "";
              return (
                <li key={step} className={className}>
                  <span aria-hidden>{done ? "✓" : index === failedStep ? "✕" : index + 1}</span>
                  <span>{tc("server", STEP_LABELS[step])}</span>
                </li>
              );
            })}
          </ol>
        ) : null}
        {installing ? <div className="gen-row-desc" data-testid="hub-server-message">{state?.message ? tMessage(state.message) : undefined}</div> : null}
        {error || failed ? <div className="gen-row-error" role="alert" data-testid="hub-server-error">{error ?? failed}</div> : null}
      </AwsDialog>
    </section>
  );
}
