import { useState } from "react";

import { Fold, FoldCaret } from "@/components/ui/fold";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { MachineProgramReport } from "../../../shared/machineProgram";
import { compareVersions } from "../../../shared/machineInstall";
import { useAsyncAction } from "../../lib/use-async-action";
import { AwsWaiting } from "./aws-dialog";
import { Row } from "./aws-row";

/** What the program row says (mockups v16 F1–F4). */
export interface MachineProgramView {
  title: string;
  desc?: string;
  /** Something runs now: the line gets the waiting mark. */
  waiting?: boolean;
  error?: string;
  retry?: boolean;
  log?: { version: string; text: string };
}

/** A machine's reason as the end of a sentence: "…: it failed 3 times." */
function clause(reason: string): string {
  const text = reason.trim().replace(/\.+$/, "");
  if (!text) return text;
  // "It did not…" reads "it did not…", "SSH…" keeps its capitals.
  return text.length > 1 && text[1] === text[1]!.toLowerCase() ? text[0]!.toLowerCase() + text.slice(1) : text;
}

/**
 * The program a machine updates itself with, in one row of its page: what
 * runs, what comes and what it waits for, and a release that did not work
 * (agreement «единый механизм…», 2.6). `retried` is the release Try again was
 * pressed for, until it runs.
 */
export function machineProgramView(report: MachineProgramReport, place: "VM" | "instance", retried?: string): MachineProgramView {
  const running = report.running.version;
  const title = t("Version {version}", { version: running });
  const placeName = t(place);
  const newer = (version: string) => !running || compareVersions(version, running) > 0;
  const back = report.rolledBack;
  if (back && newer(back.version)) {
    return {
      title, retry: true,
      error: t("Version {back} did not work, so the {place} went back to {running}: {reason}. It is not installed again by itself.", {
        back: back.version,
        place: placeName,
        running,
        reason: clause(back.reason)
      }),
      ...(back.log ? { log: { version: back.version, text: back.log } } : {})
    };
  }
  const failed = report.failed;
  if (failed && newer(failed.version)) {
    return { title, retry: true, error: t("Could not switch to version {version}: {reason}.", { version: failed.version, reason: clause(failed.reason) }) };
  }
  const pending = report.pending;
  if (retried && pending?.version === retried) return { title, waiting: true, desc: t("Installing version {version} again…", { version: retried }) };
  if (report.trialSince) {
    const before = report.confirmed?.version ? report.confirmed.version : t("the version before");
    return {
      title,
      waiting: true,
      desc: t("On trial: agents wait until it has run for 2 minutes. If it fails, the {place} goes back to {before} by itself.", {
        place: placeName,
        before
      })
    };
  }
  if (pending) {
    const version = pending.version;
    switch (pending.state) {
      case "downloading": return { title, waiting: true, desc: t("Downloading version {version}…", { version }) };
      case "installing": return { title, waiting: true, desc: t("Preparing version {version}…", { version }) };
      case "ready": return { title, desc: t("Version {version} is ready. It takes over as soon as no agent is working on the {place}.", { version, place: placeName }) };
      case "waiting":
        if (pending.waitsFor === "server") return { title, desc: t("Version {version} waits until the server runs it. The server updates first, after AccordAgents on this computer.", { version }) };
        if (pending.waitsFor === "space") return { title, desc: t("Version {version} waits for free space: there is not enough free disk space on the {place} to install it.", { version, place: placeName }) };
        return { title, desc: pending.reason ? t("Version {version} waits: {reason}.", { version, reason: clause(pending.reason) }) : t("Version {version} waits.", { version }) };
    }
  }
  return { title, desc: t("Up to date. Updates install by themselves when no agent is working.") };
}

/** The row, with Try again (the operation program.retry) and the log of a
 *  release that was swapped back. */
export const MachineProgramRow = (props: { machineId: string; report: MachineProgramReport; place: "VM" | "instance"; connected: boolean; testId: string }): JSX.Element => {
  useLocale();
  const [retried, setRetried] = useState<string>();
  const retrying = useAsyncAction();
  const [logOpen, setLogOpen] = useState(false);
  const view = machineProgramView(props.report, props.place, retried);
  const target = props.report.rolledBack?.version ?? props.report.failed?.version;
  const error = [view.error, retrying.error ? tMessage(retrying.error) : undefined].filter(Boolean).join(" ");
  return (
    <Row testId={props.testId} title={view.title}
      desc={view.desc ? view.waiting ? <AwsWaiting>{view.desc}</AwsWaiting> : view.desc : undefined}
      error={error || undefined}
      action={view.retry ? { label: t("Try again"), onClick: () => void retrying.run(async () => { await window.consensus.retryMachineProgram(props.machineId); setRetried(target); }), disabled: retrying.pending || !props.connected, testId: `${props.testId}-retry` } : undefined}
      extra={view.log ? <>
        <button type="button" className="gen-program-log-toggle" aria-expanded={logOpen} onClick={() => setLogOpen(!logOpen)}>
          {t("Log of version {version}", { version: view.log.version })}
          <FoldCaret size={12} />
        </button>
        <Fold open={logOpen}><pre className="gen-program-log">{view.log.text}</pre></Fold>
      </> : undefined} />
  );
};
