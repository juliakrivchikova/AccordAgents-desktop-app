import { Fragment, useEffect, useRef, useState } from "react";
import { CheckIcon, XIcon } from "@phosphor-icons/react";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { CloudRunWorkerSetupProgress } from "../../../shared/types";
import { AwsWaiting } from "./aws-dialog";
import { Row } from "./aws-row";
import { setupItems } from "./aws-setup-items";
import { cleanError } from "./aws-shared";
import type { AwsSetupChecks } from "./use-aws-setup-checks";
import { Delayed } from "@/components/ui/delayed";

/**
 * Everything the agents need on the instance, checked by the app itself
 * (Machines runs the checks) and after every fix: problems first with their
 * fix, then what is ready. Their accounts are in Accounts.
 */
export function AwsSetupSection(props: { running: boolean; checks: AwsSetupChecks; settingUp?: boolean }): JSX.Element | null {
  useLocale();
  const { report, checking, error } = props.checks;
  const [setupRunning, setSetupRunning] = useState(false);
  const [progress, setProgress] = useState<CloudRunWorkerSetupProgress>();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const apply = (next: CloudRunWorkerSetupProgress): void => {
      const finished = next.stage === "complete" || next.stage === "error";
      setSetupRunning(!finished);
      setProgress(finished ? undefined : next);
    };
    const off = window.consensus.onCloudRunSetupProgress((next) => { if (mounted.current) apply(next); });
    void window.consensus.getCloudRunSetupProgress?.().then((next) => { if (next && mounted.current) apply(next); }).catch(() => undefined);
    return off;
  }, []);

  const runSetup = async (): Promise<void> => {
    setSetupRunning(true);
    props.checks.fail(undefined);
    try {
      props.checks.accept(await window.consensus.setupCloudRunWorker());
    } catch (cause) {
      props.checks.fail(cleanError(cause));
    } finally {
      if (mounted.current) { setSetupRunning(false); setProgress(undefined); }
    }
  };

  const items = report ? setupItems(report.checks) : [];
  const failing = items.filter((item) => !item.ok);
  const required = failing.filter((item) => item.required).length;
  if (!props.running) return null;
  const ordered = [...failing, ...items.filter((item) => item.ok)];
  const meta = setupRunning ? <AwsWaiting>{progress?.message ? tMessage(progress.message) : t("Setting up…")}</AwsWaiting>
    : checking ? <Delayed><AwsWaiting>{t("Checking…")}</AwsWaiting></Delayed>
    : report ? required
      ? t("{required} of {total} need attention", { required, total: items.length })
      : failing.length
        ? t("Ready · {optional} optional", { optional: failing.length })
        : t("All {total} ready", { total: items.length }) : undefined;
  return (
    <section className="gen-section" data-testid="aws-setup">
      <div className="gen-section-head">
        <h2 className="gen-section-title">{t("Setup")}</h2>
        {meta ? <span className="gen-section-meta" data-testid="aws-setup-meta">{meta}</span> : null}
      </div>
      <div className="gen-card">
        {!report ? (
          <Row title={t("Checks")} desc={error ? undefined : <AwsWaiting>{t("Checking what the agents need on the instance…")}</AwsWaiting>} error={error ? tMessage(error) : undefined} />
        ) : (
          <>
            {error ? <div className="gen-row gen-row-stack"><div className="gen-row-error">{tMessage(error)}</div></div> : null}
            {ordered.map((item, index) => (
              <Fragment key={item.key}>
                {index || error ? <div className="gen-card-divider" /> : null}
                <Row testId={`aws-setup-${item.key}`}
                  title={<><span className={`gen-aws-mark ${item.ok ? "is-ok" : item.required ? "is-fail" : "is-warn"}`} role="img" aria-label={item.ok ? t("Ready") : t("Needs attention")}>{item.ok ? <CheckIcon size={14} aria-hidden /> : <XIcon size={14} aria-hidden />}</span>{item.label}</>}
                  desc={item.ok || !item.required ? item.detail : undefined}
                  error={!item.ok && item.required ? item.detail : undefined}
                  action={item.fix ? {
                    label: setupRunning ? t("Working…") : item.fix === "install" ? t("Install") : t("Fix"),
                    // A setup running on the page installs already.
                    disabled: setupRunning || checking || Boolean(props.settingUp),
                    onClick: () => void runSetup(),
                    testId: `aws-setup-${item.key}-fix`
                  } : undefined} />
              </Fragment>
            ))}
          </>
        )}
      </div>
    </section>
  );
}
