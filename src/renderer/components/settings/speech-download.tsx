import { useState } from "react";

import { Button } from "@/components/ui/button";
import type { SpeechModelSwitch, SpeechToTextState } from "../../../shared/types";
import { t, tMessage, useLocale } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";

interface SpeechActions {
  pending: boolean;
  error: string | undefined;
  /** Runs a change; true when it went through. */
  act: (action: () => Promise<SpeechToTextState>) => Promise<boolean>;
}

/** One change at a time from a speech settings row, and why the last failed. */
export function useSpeechActions(): SpeechActions {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const act = async (action: () => Promise<SpeechToTextState>): Promise<boolean> => {
    setPending(true);
    setError(undefined);
    try {
      await action();
      return true;
    } catch (caught) {
      setError(cleanIpcError(caught));
      return false;
    } finally {
      setPending(false);
    }
  };
  return { pending, error, act };
}

interface SpeechDownloadProps {
  status: SpeechModelSwitch["status"];
  downloadedBytes: number;
  totalBytes: number;
  error?: string;
  disabled: boolean;
  /** Starts the test ids of the parts. */
  testId: string;
  onResume: () => void;
  onCancel: () => void;
}

/** A speech model's download under its settings row: progress, or why it
 *  stopped, with the ways to go on. */
export function SpeechDownload(props: SpeechDownloadProps): JSX.Element {
  useLocale();
  const { status, downloadedBytes, totalBytes } = props;
  const running = status === "downloading" || status === "verifying";
  const done = status === "verifying" || totalBytes <= 0 ? 1 : Math.min(1, downloadedBytes / totalBytes);
  return (
    <>
      {running ? (
        <div
          className="gen-speech-progress"
          role="progressbar"
          aria-label={t("Speech model download")}
          aria-valuemin={0}
          aria-valuemax={totalBytes}
          aria-valuenow={downloadedBytes}
        >
          <span style={{ transform: `scaleX(${done})` }} />
        </div>
      ) : null}
      {status === "interrupted" && props.error ? (
        <div className="gen-row-error" role="alert" data-testid={`${props.testId}-error`}>{tMessage(props.error)}</div>
      ) : null}
      <div className="gen-speech-actions">
        {!running ? (
          <Button type="button" variant="outline" size="sm" disabled={props.disabled} data-testid={`${props.testId}-resume`} onClick={props.onResume}>
            {t(downloadedBytes >= totalBytes ? "Try again" : "Resume download")}
          </Button>
        ) : null}
        {/* Kept in place while the download is checked, so the row does not jump. */}
        {status !== "declined" ? (
          <Button type="button" variant="outline" size="sm" disabled={props.disabled || status === "verifying"} data-testid={`${props.testId}-cancel`} onClick={props.onCancel}>
            {t("Cancel download")}
          </Button>
        ) : null}
      </div>
    </>
  );
}
