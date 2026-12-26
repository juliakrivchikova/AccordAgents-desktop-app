import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Delayed } from "@/components/ui/delayed";
import { Spinner } from "@/components/ui/spinner";
import { CLOUD_CLI_NAME, signInSignsOutFirst } from "../../../shared/machineAccounts";
import type { CloudCliKind } from "../../../shared/types";
import { CopyButton, useCopyFeedback } from "../primitives";
import { AwsDialog, AwsWaiting } from "./aws-dialog";
import { cleanError } from "./aws-shared";

/** What the page calls the machine. */
export type MachinePlace = "VM" | "instance";

/** A sign-in the machine is waiting on, as it reports it. */
export interface MachineSignInPrompt {
  authUrl?: string;
  authCode?: string;
  authRequestId?: string;
  message?: string;
}

export function machineSignInTitle(provider: CloudCliKind, place: MachinePlace, switching: boolean): string {
  return switching ? `Switch the ${CLOUD_CLI_NAME[provider]} account on the ${place}` : `Sign in to ${CLOUD_CLI_NAME[provider]} on the ${place}`;
}

/** What to do, as in the CLI's own sign-in. */
function instructions(provider: CloudCliKind, switchingFrom: { email?: string } | undefined): string {
  const stays = switchingFrom && !signInSignsOutFirst(provider)
    ? ` ${switchingFrom.email ?? "The account signed in now"} stays signed in until the new sign-in is finished.` : "";
  if (provider === "claude-code") {
    return `The same sign-in as /login in Claude Code. Open the sign-in page, ${switchingFrom ? "choose the other account there, " : ""}approve access, then paste the code Claude shows.${stays}`;
  }
  if (provider === "grok-cli") {
    return `The same sign-in as grok login. Open the sign-in page${switchingFrom ? ", choose the other account" : ""} and confirm this code there.${stays}`;
  }
  return `The same sign-in as codex login. Copy the one-time code, open the sign-in page${switchingFrom ? ", choose the other account" : ""} and enter the code there.`;
}

/**
 * Signing a CLI in on a machine, the way it does it itself: Codex and Grok
 * show a one-time code for their page (`codex login --device-auth`, `grok
 * login --device-auth`); Claude Code approves in the browser and gives a code
 * to paste back (/login). Before the machine has asked for anything the
 * dialog says it is preparing. Mounted anew for each sign-in.
 */
export function MachineSignInDialog(props: {
  open: boolean;
  provider: CloudCliKind;
  place: MachinePlace;
  /** Signed in now, to be switched to another account. */
  switchingFrom?: { email?: string };
  prompt?: MachineSignInPrompt;
  /** The sign-in is over; the machine reads its account. Nothing is left to
   *  cancel, and a machine that dropped off answers late: it can be closed. */
  checking?: boolean;
  onClose?: () => void;
}): JSX.Element {
  const { provider, prompt } = props;
  const url = prompt?.authUrl;
  const deviceCode = provider !== "claude-code";
  const [code, setCode] = useState("");
  const [phase, setPhase] = useState<"input" | "submitting" | "submitted" | "cancelling">("input");
  const [error, setError] = useState<string>();
  const link = useCopyFeedback();
  useEffect(() => { setCode(""); setPhase("input"); setError(undefined); }, [prompt?.authRequestId, props.open]);

  const openPage = async (): Promise<void> => {
    if (!url) return;
    setError(undefined);
    try { await window.consensus.openExternal(url); }
    catch { setError(`Could not open the sign-in page: ${url}`); }
  };
  const finish = async (): Promise<void> => {
    if (!prompt?.authRequestId || !code.trim() || phase !== "input") return;
    setPhase("submitting");
    setError(undefined);
    try {
      await window.consensus.submitCloudRunAuthCode({ requestId: prompt.authRequestId, code });
      setCode("");
      setPhase("submitted");
    } catch (cause) {
      setError(cleanError(cause));
      setPhase("input");
    }
  };
  // Only Cancel ends the sign-in; the dialog closes once the machine let go.
  const cancel = async (): Promise<void> => {
    setPhase("cancelling");
    if (prompt?.authRequestId) await window.consensus.cancelCloudRunAuth(prompt.authRequestId).catch(() => undefined);
    props.onClose?.();
  };

  const over = phase === "cancelling" || Boolean(props.checking);
  const waiting = props.checking ? prompt?.message
    : phase === "cancelling" ? "Cancelling the sign-in…"
    : !url ? prompt?.message ?? "Preparing the sign-in…"
    : deviceCode || phase === "submitted" ? `Waiting for ${CLOUD_CLI_NAME[provider]} to confirm…` : undefined;
  const openButton = (
    <Button type="button" variant={deviceCode ? "default" : "outline"} size="sm" data-testid="machine-sign-in-open" disabled={!url || over}
      onClick={() => void openPage()}>Open sign-in page</Button>
  );
  const copyButton = (
    <Button type="button" variant="outline" size="sm" data-testid="machine-sign-in-copy-link" disabled={!url || over}
      onClick={() => { if (url) void link.copy(url); }}>
      {link.result === "copied" ? "Copied" : link.result === "failed" ? "Copy failed" : "Copy link"}
    </Button>
  );
  const cancelButton = props.checking
    ? <Button type="button" variant="outline" size="sm" data-testid="machine-sign-in-close" onClick={props.onClose}>Close</Button>
    : <Button type="button" variant="outline" size="sm" data-testid="machine-sign-in-cancel" disabled={over} onClick={() => void cancel()}>Cancel</Button>;
  return (
    <AwsDialog
      open={props.open}
      title={machineSignInTitle(provider, props.place, Boolean(props.switchingFrom))}
      testId="machine-sign-in-dialog"
      description={instructions(provider, props.switchingFrom)}
      note={waiting ? <AwsWaiting>{waiting}</AwsWaiting> : undefined}
      dismissible={Boolean(props.checking)}
      onClose={() => props.onClose?.()}
      actions={deviceCode ? <>{cancelButton}{copyButton}{openButton}</> : <>
        {cancelButton}
        <Button type="button" size="sm" data-testid="machine-sign-in-finish" disabled={!url || !code.trim() || phase !== "input" || over} onClick={() => void finish()}>
          {phase === "submitting" ? <Delayed><Spinner size={14} /></Delayed> : null}
          Finish sign-in
        </Button>
      </>}
    >
      {deviceCode ? (
        prompt?.authCode ? (
          <div className="gen-aws-code">
            <code data-testid="machine-sign-in-code">{prompt.authCode}</code>
            <CopyButton text={prompt.authCode} label="Copy sign-in code" />
          </div>
        ) : null
      ) : (
        <>
          <div className="flex gap-2">{openButton}{copyButton}</div>
          <label className="gen-aws-field">
            <span>Code from Claude</span>
            <input className="gen-input" type="password" autoComplete="off" spellCheck={false} aria-label="Code from Claude"
              placeholder="Paste the code" maxLength={4096} value={code} disabled={!url || phase !== "input" || over}
              onChange={(event) => setCode(event.currentTarget.value)} />
          </label>
        </>
      )}
      {error ? <div className="gen-row-error" role="alert">{error}</div> : null}
    </AwsDialog>
  );
}
