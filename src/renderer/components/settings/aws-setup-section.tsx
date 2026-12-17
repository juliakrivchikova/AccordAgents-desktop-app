import { Fragment, useEffect, useRef, useState } from "react";
import { CheckIcon, XIcon } from "@phosphor-icons/react";
import type { CloudCliKind, CloudRunWorkerSetupProgress } from "../../../shared/types";
import { AwsWaiting } from "./aws-dialog";
import { Row } from "./aws-row";
import { setupItems } from "./aws-setup-items";
import { AwsSignInDialog, type AwsSignInRequest } from "./aws-sign-in-dialog";
import { cleanError } from "./aws-shared";
import type { AwsSetupChecks } from "./use-aws-setup-checks";
import { Delayed } from "@/components/ui/delayed";
import { isCloudCliKind } from "../../../shared/cloudRunPreparation";

/**
 * Everything the agents need on the instance, checked by the app itself
 * (Machines runs the checks) and after every fix: problems first with their
 * fix, then what is ready. Signing a provider in opens the provider's own
 * sign-in.
 */
export function AwsSetupSection(props: { running: boolean; checks: AwsSetupChecks; settingUp?: boolean }): JSX.Element | null {
  const { report, checking, error } = props.checks;
  const [setupRunning, setSetupRunning] = useState(false);
  const [progress, setProgress] = useState<CloudRunWorkerSetupProgress>();
  const [signIn, setSignIn] = useState<{ provider: CloudCliKind; open: boolean }>();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const apply = (next: CloudRunWorkerSetupProgress): void => {
      const finished = next.stage === "complete" || next.stage === "error";
      setSetupRunning(!finished);
      setProgress(finished ? undefined : next);
      if (next.authUrl && !finished) setSignIn({ provider: isCloudCliKind(next.authProvider) ? next.authProvider : "codex-cli", open: true });
    };
    const off = window.consensus.onCloudRunSetupProgress((next) => { if (mounted.current) apply(next); });
    void window.consensus.getCloudRunSetupProgress?.().then((next) => { if (next && mounted.current) apply(next); }).catch(() => undefined);
    return off;
  }, []);

  const runSetup = async (provider?: CloudCliKind): Promise<void> => {
    setSetupRunning(true);
    props.checks.fail(undefined);
    if (provider) setSignIn({ provider, open: true });
    try {
      props.checks.accept(await window.consensus.setupCloudRunWorker(undefined, { signIn: provider ?? "none" }));
    } catch (cause) {
      props.checks.fail(cleanError(cause));
    } finally {
      if (mounted.current) { setSetupRunning(false); setProgress(undefined); setSignIn(undefined); }
    }
  };

  const items = report ? setupItems(report.checks) : [];
  const failing = items.filter((item) => !item.ok);
  const required = failing.filter((item) => item.required).length;
  if (!props.running) return null;
  const ordered = [...failing, ...items.filter((item) => item.ok)];
  const meta = setupRunning ? <AwsWaiting>{progress?.message ?? "Setting up…"}</AwsWaiting>
    : checking ? <Delayed><AwsWaiting>Checking…</AwsWaiting></Delayed>
    : report ? required ? `${required} of ${items.length} need attention` : failing.length ? `Ready · ${failing.length} optional` : `All ${items.length} ready` : undefined;
  return (
    <section className="gen-section" data-testid="aws-setup">
      <div className="gen-section-head">
        <h2 className="gen-section-title">Setup</h2>
        {meta ? <span className="gen-section-meta" data-testid="aws-setup-meta">{meta}</span> : null}
      </div>
      <div className="gen-card">
        {!report ? (
          <Row title="Checks" desc={error ? undefined : <AwsWaiting>Checking what the agents need on the instance…</AwsWaiting>} error={error} />
        ) : (
          <>
            {error ? <div className="gen-row gen-row-stack"><div className="gen-row-error">{error}</div></div> : null}
            {ordered.map((item, index) => (
              <Fragment key={item.key}>
                {index || error ? <div className="gen-card-divider" /> : null}
                <Row testId={`aws-setup-${item.key}`}
                  title={<><span className={`gen-aws-mark ${item.ok ? "is-ok" : item.required ? "is-fail" : "is-warn"}`} role="img" aria-label={item.ok ? "Ready" : "Needs attention"}>{item.ok ? <CheckIcon size={14} aria-hidden /> : <XIcon size={14} aria-hidden />}</span>{item.label}</>}
                  desc={item.ok || !item.required ? item.detail : undefined}
                  error={!item.ok && item.required ? item.detail : undefined}
                  action={item.fix ? {
                    label: item.fix === "sign-in" ? "Sign in…" : setupRunning ? "Working…" : item.fix === "install" ? "Install" : "Fix",
                    // A setup running on the page installs and signs in already.
                    disabled: setupRunning || checking || Boolean(props.settingUp),
                    onClick: () => void runSetup(item.fix === "sign-in" ? item.provider : undefined),
                    testId: `aws-setup-${item.key}-fix`
                  } : undefined} />
              </Fragment>
            ))}
          </>
        )}
      </div>
      <AwsSignInDialog open={Boolean(signIn?.open)} provider={signIn?.provider ?? "codex-cli"}
        request={progress as AwsSignInRequest | undefined} onClose={() => setSignIn((current) => current ? { ...current, open: false } : current)} />
    </section>
  );
}
