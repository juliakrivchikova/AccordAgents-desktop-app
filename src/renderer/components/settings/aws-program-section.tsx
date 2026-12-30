import { useState } from "react";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { AwsWorkerStatus } from "../../../shared/types";
import { AwsWaiting } from "./aws-dialog";
import { machineRuntimeText, type AwsMachineRuntime } from "./use-aws-machine-runtime";
import { cleanError } from "./aws-shared";
import { Card, Row } from "./aws-row";
import { MachineProgramRow } from "./machine-program-row";

/** "the machine's disk is full" reads as a sentence end in "failed: …". */
export function updateFailureText(target: string | undefined, reason: string | undefined): string {
  const cause = (reason ?? "").trim().replace(/^Runtime (update|setup) failed:\s*/i, "").replace(/\.+$/, "");
  if (!cause) {
    return target ? t("The update to {target} failed.", { target }) : t("The last update failed.");
  }
  // "The update failed: npm…", but "…failed: SSH…" keeps its capitals.
  const first = cause.length > 1 && cause[1] === cause[1].toLowerCase() ? cause[0].toLowerCase() : cause[0];
  const formattedCause = `${first}${cause.slice(1)}`;
  return target
    ? t("The update to {target} failed: {cause}.", { target, cause: formattedCause })
    : t("The last update failed: {cause}.", { cause: formattedCause });
}

/**
 * The program this desktop runs on the instance: which version it is, an
 * update in progress, waiting, or failed (with its cause and a retry), and
 * whether it is connected to this computer.
 */
export function AwsProgramSection(props: {
  status: AwsWorkerStatus;
  runtime: AwsMachineRuntime;
  onStatus: (status: AwsWorkerStatus) => void;
  /** Another action on the instance runs; installing waits for it. */
  locked?: boolean;
}): JSX.Element {
  useLocale();
  const { status, runtime } = props;
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string>();
  const running = status.state === "running";
  const version = runtime.runningVersion;
  const title = version ? t("Version {version}", { version }) : runtime.machine ? t("Version unknown") : t("Not installed yet");
  // Without a machine, this installs the program the way setup does.
  const retry = async (): Promise<void> => {
    setRetrying(true);
    setRetryError(undefined);
    try { props.onStatus(await window.consensus.reconnectAwsMachine(runtime.machine?.id)); }
    catch (cause) { setRetryError(cleanError(cause)); }
    finally { setRetrying(false); }
  };

  let versionRow: JSX.Element;
  const program = runtime.machine?.lastReport?.program;
  if (running && runtime.machine && program) {
    // A program that updates itself says how it stands (mockups v16 F1–F4).
    versionRow = <MachineProgramRow machineId={runtime.machine.id} report={program} place="instance"
      connected={Boolean(runtime.link?.connected)} testId="aws-program-version" />;
  } else if (!running) {
    versionRow = <Row title={title} desc={runtime.machine ? t("Starts with the instance.") : t("Setting the instance up installs it.")} />;
  } else if (retrying || runtime.runtime?.state === "updating") {
    versionRow = <Row title={title} desc={<AwsWaiting>{runtime.runtime?.state === "updating" ? machineRuntimeText(runtime.runtime) : runtime.machine ? t("Retrying the update…") : t("Installing the cloud program…")}</AwsWaiting>} />;
  } else if (runtime.runtime?.state === "failed") {
    versionRow = (
      <Row title={title} testId="aws-program-version"
        error={[updateFailureText(runtime.desktopVersion, runtime.failure ?? machineRuntimeText(runtime.runtime)), retryError ? tMessage(retryError) : undefined].filter(Boolean).join(" ")}
        action={runtime.machine ? { label: t("Retry update"), onClick: () => void retry(), testId: "aws-program-retry" } : undefined} />
    );
  } else if (runtime.runtime?.state === "pending") {
    versionRow = <Row title={title} testId="aws-program-version"
      desc={runtime.desktopVersion ? t("Update to {version} waits until no agent is working; it installs by itself.", { version: runtime.desktopVersion }) : machineRuntimeText(runtime.runtime)} />;
  } else if (!runtime.machine) {
    // Setup installs it; this is for an instance it could not finish on.
    versionRow = <Row title={title} testId="aws-program-version"
      desc={retryError ? undefined : t("Members cannot work in the cloud and automatic stop does not work until it is installed.")}
      error={retryError ? tMessage(retryError) : undefined}
      action={runtime.loaded ? { label: t("Install"), disabled: props.locked, onClick: () => void retry(), testId: "aws-program-install" } : undefined} />;
  } else {
    versionRow = <Row title={title} testId="aws-program-version"
      desc={t("Up to date. Updates install by themselves when no agent is working.")} />;
  }

  const connection = !running ? undefined
    : runtime.link?.connected ? { desc: t("Connected to this computer.") }
      : runtime.unavailable ? { error: t("The connection could not be checked.") }
        : !runtime.loaded ? { desc: <AwsWaiting>{t("Checking the connection…")}</AwsWaiting> }
          : runtime.machine ? { desc: <AwsWaiting>{t("Reconnecting to this computer…")}</AwsWaiting> }
            : { desc: t("Not set up yet. It sets itself up once this instance is chosen in a member's settings.") };
  return (
    <Card title={t("Cloud program")}>
      {versionRow}
      {connection ? (
        <>
          <div className="gen-card-divider" />
          <Row title={t("Connection")} testId="aws-cloud-run-readiness" desc={connection.desc}
            error={connection.error} />
        </>
      ) : null}
    </Card>
  );
}
