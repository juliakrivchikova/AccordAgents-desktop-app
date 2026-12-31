import { t, useLocale, type AppText, tMessage } from "@/renderer/lib/i18n";
import { AWS_WORKER_INSTANCE_TYPE_SPECS } from "../../../shared/cloudRuns";
import { isWindowsPlatform } from "../../lib/platform";
import type { AwsWorkerActualSpec, AwsWorkerOperationSnapshot } from "../../../shared/types";

/** The reason only: Electron prefixes errors thrown in the main process. */
export { cleanIpcError as cleanError } from "../../lib/ipc-error";

/** What each confirmed action does to the shared instance, stated before the
 *  click rather than discovered after it. */
export const CONFIRM_TEXT: Record<"stop" | "delete" | "recreate", string> = {
  get stop() {
    return t("Stopping interrupts members running on this instance and takes it away from every computer using it until it is started again.");
  },
  get delete() {
    return t("Deleting terminates the instance and its disk for every computer using it. Cloud environments, sessions and sign-ins on it are lost.");
  },
  get recreate() {
    return t("Recreating terminates the current instance and its disk, then creates a new one at the requested size. Cloud environments, sessions and sign-ins on it are lost.");
  }
};

export const adminCommandShell = (): string => isWindowsPlatform() ? "PowerShell" : t("Terminal");

/** How every AWS dialog that needs the setup command asks for it. On Windows
 *  the command is a PowerShell one, which Command Prompt cannot run. */
export const ADMIN_COMMAND_TEXT: AppText = isWindowsPlatform()
  ? "Run this command once in PowerShell with an AWS administrator account"
  : "Run this command once in Terminal with an AWS administrator account";

/** An instance type's processors and memory, the way AWS lists them. */
export function instanceTypeSpecs(instanceType: string, actual?: AwsWorkerActualSpec): string {
  const known = (AWS_WORKER_INSTANCE_TYPE_SPECS as Record<string, string | undefined>)[instanceType];
  if (known) return tMessage(known);
  return [
    actual?.vCpu ? t("{count} vCPU", { count: actual.vCpu }) : "",
    actual?.memoryMiB ? t("{size} GB RAM", { size: Math.round(actual.memoryMiB / 1024) }) : ""
  ].filter(Boolean).join(" · ");
}

/** The box for the setup command's result. */
export function AwsPasteField(props: {
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  testId?: string;
}): JSX.Element {
  useLocale();
  return (
    <label className="gen-aws-field">
      <span>{t("Paste the result")}</span>
      <textarea className="gen-input gen-aws-paste" aria-label={props.ariaLabel ?? t("AWS setup result")} placeholder={props.placeholder ?? "accord-aws-v1:…"}
        data-testid={props.testId} value={props.value} disabled={props.disabled} onChange={(event) => props.onChange(event.target.value)} />
    </label>
  );
}

export function WorkerProgress({ operation }: { operation: AwsWorkerOperationSnapshot }): JSX.Element {
  useLocale();
  const phases = [
    { id: "starting", label: t("Starting") },
    { id: "waiting-running", label: t("Waiting for running") },
    { id: "setting-up", label: t("Setting up") },
    { id: "ready", label: t("Ready") }
  ] as const;
  const current = operation.phase === "needs-decision" || operation.phase === "error" ? -1 : phases.findIndex((phase) => phase.id === operation.phase);
  return (
    <ol className={`gen-aws-progress is-${operation.phase}`} data-testid="aws-worker-progress" aria-label={t("AWS worker start progress")}>
      {phases.map((phase, index) => (
        <li key={phase.id} className={index < current || operation.phase === "ready" ? "is-done" : index === current ? "is-current" : ""}>
          <span aria-hidden>{index < current || operation.phase === "ready" ? "✓" : index + 1}</span>
          <span>{phase.label}</span>
        </li>
      ))}
    </ol>
  );
}
