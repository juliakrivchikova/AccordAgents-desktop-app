import { useState } from "react";
import { Switch } from "@/components/ui/switch";

import { Button } from "@/components/ui/button";
import { SPEECH_HOLD_KEYS, SPEECH_HOLD_KEY_LABELS, formatSpeechBytes, isSpeechHoldKey } from "../../../shared/speechToText";
import type { SpeechToTextState } from "../../../shared/types";
import { useSpeechToTextState } from "../../app/use-speech-to-text";
import { cleanIpcError } from "../../lib/ipc-error";
import { isWindowsPlatform } from "../../lib/platform";
import { AppSelect } from "../primitives";
import { AwsDialog } from "./aws-dialog";
import { Spinner } from "@/components/ui/spinner";
import { Delayed } from "@/components/ui/delayed";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";

const HOLD_KEY_OPTIONS = SPEECH_HOLD_KEYS.map((value) => ({ value, label: SPEECH_HOLD_KEY_LABELS[value] }));

type Dialog = "download" | "turn-off" | undefined;

/**
 * Speech to text in General: a switch that downloads the model once she
 * agrees to the download, shows its progress, and on the way off asks
 * whether to keep the model for next time.
 */
export function SpeechToTextRow(): JSX.Element | null {
  useLocale();
  const state = useSpeechToTextState();
  const [dialog, setDialog] = useState<Dialog>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  if (isWindowsPlatform() || !state) {
    return null;
  }

  async function act(action: () => Promise<SpeechToTextState>): Promise<void> {
    setPending(true);
    setError(undefined);
    try {
      await action();
      setDialog(undefined);
    } catch (caught) {
      setError(cleanIpcError(caught));
    } finally {
      setPending(false);
    }
  }

  const on = state.status === "downloading" || state.status === "verifying" || state.status === "interrupted" || state.status === "ready";
  const size = formatSpeechBytes(state.totalBytes);
  const toggle = (next: boolean): void => {
    if (next) {
      if (state.modelInstalled) void act(() => window.consensus.enableSpeechToText());
      else setDialog("download");
      return;
    }
    if (state.status === "ready") setDialog("turn-off");
    else void act(() => window.consensus.cancelSpeechToTextDownload());
  };

  return (
    <>
      <div className="gen-card-divider" />
      <div className="gen-row" data-testid="speech-to-text-row">
        <div className="gen-row-text">
          <div className="gen-row-title">{t("Speech to text")}</div>
          <div className="gen-row-desc" data-testid="speech-to-text-status">{describe(state, size)}</div>
          {state.status === "downloading" || state.status === "verifying" ? (
            <div
              className="gen-speech-progress"
              role="progressbar"
              aria-label={t("Speech model download")}
              aria-valuemin={0}
              aria-valuemax={state.totalBytes}
              aria-valuenow={state.downloadedBytes}
            >
              <span style={{ transform: `scaleX(${percent(state) / 100})` }} />
            </div>
          ) : null}
          {state.status === "interrupted" && state.error ? (
            <div className="gen-row-error" role="alert" data-testid="speech-to-text-error">{tMessage(state.error)}</div>
          ) : null}
          {error ? <div className="gen-row-error" role="alert">{error}</div> : null}
          {state.status === "downloading" || state.status === "interrupted" ? (
            <div className="gen-speech-actions">
              {state.status === "interrupted" ? (
                <Button type="button" variant="outline" size="sm" disabled={pending} data-testid="speech-to-text-resume"
                  onClick={() => void act(() => window.consensus.enableSpeechToText())}>
                  {t("Resume download")}
                </Button>
              ) : null}
              <Button type="button" variant="outline" size="sm" disabled={pending} data-testid="speech-to-text-cancel"
                onClick={() => void act(() => window.consensus.cancelSpeechToTextDownload())}>
                {t("Cancel download")}
              </Button>
            </div>
          ) : null}
        </div>
        <Switch
          data-testid="speech-to-text-toggle"
          aria-label={t("Speech to text")}
          checked={on}
          disabled={pending || state.status === "unavailable" || state.status === "verifying"}
          onChange={(event) => toggle(event.target.checked)}
        />
      </div>
      {state.status !== "unavailable" ? (
        <>
          <div className="gen-card-divider" />
          <div className="gen-row" data-testid="speech-to-text-hold-key-row">
            <div className="gen-row-text">
              <div className="gen-row-title">{t("Hold to dictate")}</div>
              <div className="gen-row-desc">
                {t("While AccordAgents is in front, hold this key and speak; release it to put the text where the cursor is.")}
              </div>
            </div>
            <AppSelect
              value={state.holdKey}
              options={HOLD_KEY_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))}
              placeholder={t("Key")}
              ariaLabel={t("Key to hold to dictate")}
              testId="speech-to-text-hold-key"
              size="sm"
              disabled={pending}
              onValueChange={(value) => {
                if (isSpeechHoldKey(value)) void act(() => window.consensus.setSpeechToTextHoldKey(value));
              }}
            />
          </div>
        </>
      ) : null}
      <AwsDialog
        open={dialog === "download"}
        title={t("Download the speech model?")}
        testId="speech-to-text-download-dialog"
        busy={pending}
        onClose={() => setDialog(undefined)}
        description={t("Speech to text recognizes speech on this Mac with Whisper, OpenAI's open speech model, in English, Russian and many other languages. The model is a one-time {size} download; after that, your recordings never leave this Mac.", { size })}
        actions={<>
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => setDialog(undefined)}>{t("Cancel")}</Button>
          <Button type="button" size="sm" disabled={pending} data-testid="speech-to-text-download-confirm"
            onClick={() => void act(() => window.consensus.enableSpeechToText())}>
            {pending ? <Delayed><Spinner size={14} /></Delayed> : null}
            {t("Download and install")}
          </Button>
        </>}
      />
      <AwsDialog
        open={dialog === "turn-off"}
        title={t("Turn off speech to text?")}
        testId="speech-to-text-off-dialog"
        busy={pending}
        onClose={() => setDialog(undefined)}
        description={t("The speech model takes {size} on this Mac. Keep it to turn speech to text back on without downloading it again, or delete it to free the space.", { size })}
        actions={<>
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => setDialog(undefined)}>{t("Cancel")}</Button>
          <Button type="button" variant="outline" size="sm" disabled={pending} data-testid="speech-to-text-off-keep"
            onClick={() => void act(() => window.consensus.disableSpeechToText({ deleteModel: false }))}>
            {t("Turn off, keep model")}
          </Button>
          <Button type="button" variant="destructive" size="sm" disabled={pending} data-testid="speech-to-text-off-delete"
            onClick={() => void act(() => window.consensus.disableSpeechToText({ deleteModel: true }))}>
            {t("Turn off and delete model")}
          </Button>
        </>}
      />
    </>
  );
}

function percent(state: SpeechToTextState): number {
  if (state.status === "verifying" || state.totalBytes <= 0) return 100;
  return Math.min(100, Math.round((state.downloadedBytes / state.totalBytes) * 100));
}

function describe(state: SpeechToTextState, size: string): string {
  switch (state.status) {
    case "unavailable":
      return state.error ? tMessage(state.error) : t("Speech to text is not available on this computer.");
    case "downloading":
      return t("Downloading the speech model: {downloaded} of {total}.", { downloaded: formatSpeechBytes(state.downloadedBytes), total: size });
    case "verifying":
      return t("Checking the downloaded model…");
    case "interrupted":
      return t("The speech model is not fully downloaded ({downloaded} of {total}).", { downloaded: formatSpeechBytes(state.downloadedBytes), total: size });
    case "ready":
      return t("On. Press the microphone in the message field to dictate; speech is recognized on this Mac.");
    case "off":
      return state.modelInstalled
        ? t("Dictate messages with the microphone. The speech model is already on this Mac.")
        : t("Dictate messages with the microphone, in any language. Recognized on this Mac; needs a one-time {size} download.", { size });
  }
}
