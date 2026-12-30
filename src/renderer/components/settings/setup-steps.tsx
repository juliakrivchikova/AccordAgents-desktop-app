import { useEffect, useRef, useState } from "react";
import { CheckIcon, MinusIcon, XIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Delayed } from "@/components/ui/delayed";
import { Spinner } from "@/components/ui/spinner";
import { t, useLocale, type AppText, appSentence, tMessage } from "@/renderer/lib/i18n";
import type { AwsSetupStep, CloudCliKind } from "../../../shared/types";
import { CopyButton } from "../primitives";
import { AwsWaiting } from "./aws-dialog";
import { cleanError } from "./aws-shared";

/** One step of a setup the User follows: the AWS instance's or a remote VM's. */
export type SetupStep = Omit<AwsSetupStep, "id"> & { id: string };

/** The sign-in that waits on the User now, with its page and code. */
export interface SignInPrompt {
  authProvider?: CloudCliKind;
  authRequestId?: string;
  authUrl?: string;
  authCode?: string;
}

const CLI_NAME: Record<CloudCliKind, string> = { "codex-cli": "Codex", "claude-code": "Claude Code", "grok-cli": "Grok" };
const SIGN_IN_STEP: Record<CloudCliKind, string> = { "codex-cli": "sign-in-codex", "claude-code": "sign-in-claude", "grok-cli": "sign-in-grok" };

/**
 * Whether a setup's window shows. Hiding it leaves the setup running; a new
 * sign-in brings it back, because the setup then waits on the User. The same
 * setup started again shows anew, however it was left.
 */
export function useSetupWindow(operation: { operationId: string; authRequestId?: string } | undefined, live: boolean) {
  const [hidden, setHidden] = useState<{ operationId: string; authRequestId?: string }>();
  const wasLive = useRef(live);
  useEffect(() => {
    if (live && !wasLive.current) setHidden(undefined);
    wasLive.current = live;
  }, [live]);
  const waitsOnUser = Boolean(live && operation?.authRequestId && operation.authRequestId !== hidden?.authRequestId);
  const open = Boolean(operation) && (hidden?.operationId !== operation?.operationId || waitsOnUser);
  return {
    open,
    hide: () => { if (operation) setHidden({ operationId: operation.operationId, authRequestId: operation.authRequestId }); },
    show: () => setHidden(undefined)
  };
}

/**
 * The steps of a setup: the one that runs says what it is doing and for how
 * long; a sign-in that waits on the User shows what to do right in its row.
 * A skipped sign-in says where to sign in later (`later`).
 */
export function SetupSteps(props: {
  steps: SetupStep[];
  label: (id: string) => string;
  signIn: SignInPrompt;
  later: string;
  live: boolean;
  testId: string;
}): JSX.Element {
  useLocale();
  const now = useNow(props.live);
  const { signIn } = props;
  const waiting = signIn.authRequestId && signIn.authProvider ? SIGN_IN_STEP[signIn.authProvider] : undefined;
  return (
    <ol className="gen-aws-steps" data-testid={`${props.testId}-steps`}>
      {props.steps.map((step) => {
        const asking = step.state === "current" && step.id === waiting;
        const detail = stepDetail(step, props.later);
        return (
          <li key={step.id} className={`gen-aws-step is-${step.state}`} data-testid={`${props.testId}-step-${step.id}`} data-state={step.state}>
            <span className="gen-aws-step-mark" aria-hidden><StepMark state={step.state} /></span>
            <div className="gen-aws-step-text">
              <div className="gen-aws-step-title">
                {props.label(step.id)}
                {step.state === "current" && step.startedAt ? <span className="gen-aws-step-time">{t(elapsed(now, step.startedAt))}</span> : null}
              </div>
              {/* A sign-in on screen says itself what to do. */}
              {detail && !(asking && signIn.authUrl)
                ? <div className={step.state === "failed" ? "gen-row-error" : "gen-aws-step-detail"}>{detail}</div> : null}
              {asking ? <SignInPanel signIn={signIn} testId={`${props.testId}-sign-in`} /> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function StepMark(props: { state: AwsSetupStep["state"] }): JSX.Element {
  if (props.state === "done") return <CheckIcon size={14} />;
  if (props.state === "current") return <Spinner size={14} />;
  if (props.state === "failed") return <XIcon size={14} />;
  if (props.state === "skipped") return <MinusIcon size={14} />;
  return <span className="gen-aws-step-dot" />;
}

/** What a step says; a skipped sign-in also says where to do it later. */
function stepDetail(step: SetupStep, later: string): string | undefined {
  if (step.state === "pending") return undefined;
  const provider = (Object.keys(SIGN_IN_STEP) as CloudCliKind[]).find((kind) => SIGN_IN_STEP[kind] === step.id);
  if (step.state === "skipped" && provider) {
    return t("{detail} {later}; until then {provider} members cannot run in the cloud.", {
      detail: step.detail ? tMessage(step.detail) : t("Not signed in."),
      later,
      provider: CLI_NAME[provider]
    });
  }
  return step.detail ? tMessage(step.detail) : undefined;
}

/**
 * The provider's own sign-in, in its row: Codex and Grok show a one-time
 * code to enter on their page; Claude Code approves in the browser and gives
 * a code to paste back. Skip ends it; the setup goes on without that agent.
 */
function SignInPanel(props: { signIn: SignInPrompt; testId: string }): JSX.Element {
  useLocale();
  const { signIn, testId } = props;
  const claude = signIn.authProvider === "claude-code";
  const requestId = signIn.authRequestId ?? "";
  const [code, setCode] = useState("");
  const [state, setState] = useState<"input" | "submitting" | "submitted" | "skipping">("input");
  const [error, setError] = useState<string>();
  useEffect(() => { setCode(""); setState("input"); setError(undefined); }, [requestId]);

  const openPage = async (): Promise<void> => {
    if (!signIn.authUrl) return;
    setError(undefined);
    try { await window.consensus.openExternal(signIn.authUrl); }
    catch { setError(t("Could not open the sign-in page: {url}", { url: signIn.authUrl })); }
  };
  const finish = async (): Promise<void> => {
    if (!code.trim() || state !== "input") return;
    setState("submitting");
    setError(undefined);
    try {
      await window.consensus.submitCloudRunAuthCode({ requestId, code });
      setCode("");
      setState("submitted");
    } catch (cause) {
      setError(cleanError(cause));
      setState("input");
    }
  };
  const skip = async (): Promise<void> => {
    setState("skipping");
    setError(undefined);
    try { await window.consensus.cancelCloudRunAuth(requestId); }
    catch (cause) { setError(cleanError(cause)); setState("input"); }
  };
  const ready = Boolean(signIn.authUrl);
  return (
    <div className="gen-aws-sign-in" data-testid={testId}>
      {!ready ? null : claude ? (
        <>
          <div className="gen-aws-step-detail">{t("The same sign-in as /login in Claude Code: open the sign-in page, approve access, then paste the code Claude shows.")}</div>
          <label className="gen-aws-field">
            <span>{t("Code from Claude")}</span>
            <input className="gen-input" type="password" autoComplete="off" spellCheck={false} aria-label={t("Code from Claude")}
              data-testid={`${testId}-code-input`} placeholder={t("Paste the code")} maxLength={4096} value={code}
              disabled={state !== "input"} onChange={(event) => setCode(event.currentTarget.value)} />
          </label>
        </>
      ) : signIn.authCode ? (
        <>
          <div className="gen-aws-step-detail">{t("The same sign-in as {command}: open the sign-in page and enter this code there.", { command: signIn.authProvider === "grok-cli" ? "grok login" : "codex login" })}</div>
          <div className="gen-aws-code">
            <code data-testid={`${testId}-code`}>{signIn.authCode}</code>
            <CopyButton text={signIn.authCode} label={t("Copy sign-in code")} />
          </div>
        </>
      ) : null}
      {state === "submitted" ? <AwsWaiting>{t("Waiting for Claude to confirm…")}</AwsWaiting> : null}
      {state === "skipping" ? <AwsWaiting>{t("Skipping…")}</AwsWaiting> : null}
      {error ? <div className="gen-row-error" role="alert">{error}</div> : null}
      <div className="gen-aws-sign-in-actions">
        {ready ? <Button type="button" variant="outline" size="sm" data-testid={`${testId}-open`} onClick={() => void openPage()}>{t("Open sign-in page")}</Button> : null}
        {ready && claude ? (
          <Button type="button" variant="outline" size="sm" data-testid={`${testId}-finish`} disabled={!code.trim() || state !== "input"} onClick={() => void finish()}>
            {state === "submitting" ? <Delayed><Spinner size={14} /></Delayed> : null}
            {t("Finish sign-in")}
          </Button>
        ) : null}
        <Button type="button" variant="outline" size="sm" data-testid={`${testId}-skip`} disabled={state === "skipping" || state === "submitting"} onClick={() => void skip()}>{t("Skip")}</Button>
      </div>
    </div>
  );
}

/** Ticks once a second while something runs, so its time moves on screen. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

function elapsed(now: number, since: string): AppText {
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1_000));
  return seconds < 60 ? appSentence(`${seconds}s`) : appSentence(`${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`);
}
