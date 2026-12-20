import { useState } from "react";
import { CaretDownIcon, CaretRightIcon } from "@phosphor-icons/react";
import type { MachineProgramReport } from "../../../shared/machineProgram";
import { compareVersions } from "../../../shared/machineInstall";
import { cleanIpcError } from "../../lib/ipc-error";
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
  const title = `Version ${running}`;
  const on = `the ${place}`;
  const newer = (version: string) => !running || compareVersions(version, running) > 0;
  const back = report.rolledBack;
  if (back && newer(back.version)) {
    return {
      title, retry: true,
      error: `Version ${back.version} did not work, so ${on} went back to ${running}: ${clause(back.reason)}. It is not installed again by itself.`,
      ...(back.log ? { log: { version: back.version, text: back.log } } : {})
    };
  }
  const failed = report.failed;
  if (failed && newer(failed.version)) return { title, retry: true, error: `Could not switch to version ${failed.version}: ${clause(failed.reason)}.` };
  const pending = report.pending;
  if (retried && pending?.version === retried) return { title, waiting: true, desc: `Installing version ${retried} again…` };
  if (report.trialSince) {
    const before = report.confirmed?.version ? report.confirmed.version : "the version before";
    return { title, waiting: true, desc: `On trial: agents wait until it has run for 2 minutes. If it fails, ${on} goes back to ${before} by itself.` };
  }
  if (pending) {
    const version = pending.version;
    switch (pending.state) {
      case "downloading": return { title, waiting: true, desc: `Downloading version ${version}…` };
      case "installing": return { title, waiting: true, desc: `Preparing version ${version}…` };
      case "ready": return { title, desc: `Version ${version} is ready. It takes over as soon as no agent is working on ${on}.` };
      case "waiting":
        if (pending.waitsFor === "server") return { title, desc: `Version ${version} waits until the server runs it. The server updates first, after AccordAgents on this computer.` };
        if (pending.waitsFor === "space") return { title, desc: `Version ${version} waits for free space: there is not enough free disk space on ${on} to install it.` };
        return { title, desc: pending.reason ? `Version ${version} waits: ${clause(pending.reason)}.` : `Version ${version} waits.` };
    }
  }
  return { title, desc: "Up to date. Updates install by themselves when no agent is working." };
}

/** The row, with Try again (the operation program.retry) and the log of a
 *  release that was swapped back. */
export const MachineProgramRow = (props: { machineId: string; report: MachineProgramReport; place: "VM" | "instance"; connected: boolean; testId: string }): JSX.Element => {
  const [retried, setRetried] = useState<string>();
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string>();
  const [logOpen, setLogOpen] = useState(false);
  const view = machineProgramView(props.report, props.place, retried);
  const target = props.report.rolledBack?.version ?? props.report.failed?.version;
  const retry = async (): Promise<void> => {
    setRetrying(true);
    setRetryError(undefined);
    try {
      await window.consensus.retryMachineProgram(props.machineId);
      setRetried(target);
    } catch (failure) {
      setRetryError(cleanIpcError(failure));
    } finally {
      setRetrying(false);
    }
  };
  const error = [view.error, retryError].filter(Boolean).join(" ");
  return (
    <Row testId={props.testId} title={view.title}
      desc={view.desc ? view.waiting ? <AwsWaiting>{view.desc}</AwsWaiting> : view.desc : undefined}
      error={error || undefined}
      action={view.retry ? { label: "Try again", onClick: () => void retry(), disabled: retrying || !props.connected, testId: `${props.testId}-retry` } : undefined}
      extra={view.log ? <>
        <button type="button" className="gen-program-log-toggle" aria-expanded={logOpen} onClick={() => setLogOpen(!logOpen)}>
          Log of version {view.log.version}
          {logOpen ? <CaretDownIcon size={12} aria-hidden /> : <CaretRightIcon size={12} aria-hidden />}
        </button>
        {logOpen ? <pre className="gen-program-log">{view.log.text}</pre> : null}
      </> : undefined} />
  );
};
