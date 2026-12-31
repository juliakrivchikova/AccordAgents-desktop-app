import { useState } from "react";
import { CheckIcon, CopyIcon } from "@phosphor-icons/react";
import { t, useLocale } from "@/renderer/lib/i18n";
import { writeClipboardText, type ClipboardWriteResult } from "../../shared/clipboard";
import { IconButton } from "./primitives";

/** A device-code sign-in on a machine: Codex's, or Grok's (`name`). */
export function CodexDeviceAuth(props: { authUrl: string; authCode?: string; name?: "Codex" | "Grok" }): JSX.Element {
  // A new challenge must not inherit feedback from the previous code.
  return <DeviceAuthChallenge key={`${props.authUrl}:${props.authCode ?? ""}`} {...props} name={props.name ?? "Codex"} />;
}

function DeviceAuthChallenge({ authUrl, authCode, name }: { authUrl: string; authCode?: string; name: "Codex" | "Grok" }): JSX.Element {
  useLocale();
  const [copyResult, setCopyResult] = useState<ClipboardWriteResult>();
  const [copying, setCopying] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const copy = async (): Promise<void> => {
    if (!authCode || copying) return;
    setCopying(true);
    setCopyResult(await writeClipboardText(authCode, value => navigator.clipboard.writeText(value)));
    setCopying(false);
  };
  const open = async (): Promise<void> => {
    setOpenFailed(false);
    try { await window.consensus.openExternal(authUrl); }
    catch { setOpenFailed(true); }
  };
  return (
    <section className="provider-device-auth" aria-label={t("{name} sign-in", { name })} data-testid="cloud-run-device-auth">
      <strong>{t("Sign in to {name}", { name })}</strong>
      <p>{t(authCode ? "Copy this one-time code, then enter it on the sign-in page." : "Waiting for a one-time code…")}</p>
      {authCode ? (
        <div className="provider-device-auth-code-row">
          <code data-testid="cloud-run-device-auth-code">{authCode}</code>
          <IconButton className="provider-device-auth-copy" label={t("Copy sign-in code")} icon={copyResult === "copied" ? CheckIcon : CopyIcon}
            disabled={copying} onClick={() => void copy()} />
          {copyResult === "copied" ? <span role="status">{t("Copied")}</span> : null}
        </div>
      ) : null}
      {copyResult === "failed" ? <p className="provider-device-auth-error" role="alert">{t("Could not copy. Select the code and copy it manually.")}</p> : null}
      <button type="button" className="provider-device-auth-open" onClick={() => void open()}>{t("Open {name} sign-in", { name })}</button>
      {openFailed ? <p className="provider-device-auth-error" role="alert">{t("Could not open the sign-in page: {url}", { url: authUrl })}</p> : null}
    </section>
  );
}
