import { useState } from "react";
import { Switch } from "@/components/ui/switch";

import { Button } from "@/components/ui/button";
import { SPEECH_HOLD_KEYS, SPEECH_HOLD_KEY_LABELS, formatSpeechBytes, isSpeechHoldKey } from "../../../shared/speechToText";
import type { SpeechModelId } from "../../../shared/speechToText";
import type { SpeechToTextState } from "../../../shared/types";
import { useSpeechToTextState } from "../../app/use-speech-to-text";
import { t, tMessage, useLocale, type AppText } from "../../lib/i18n";
import { isWindowsPlatform } from "../../lib/platform";
import { AppSelect } from "../primitives";
import { AwsDialog } from "./aws-dialog";
import { SpeechDownload, useSpeechActions } from "./speech-download";
import { SpeechModelRow } from "./speech-model-row";
import { Spinner } from "@/components/ui/spinner";
import { Delayed } from "@/components/ui/delayed";

const HOLD_KEY_OPTIONS = SPEECH_HOLD_KEYS.map((value) => ({ value, label: SPEECH_HOLD_KEY_LABELS[value] }));

type Dialog = "download" | "turn-off" | undefined;

/**
 * Speech to text in General: a switch that downloads the chosen model once
 * she agrees to the download, shows its progress, and on the way off asks
 * whether to keep what was downloaded for next time.
 */
export function SpeechToTextRow(): JSX.Element | null {
  useLocale();
  const state = useSpeechToTextState();
  const [dialog, setDialog] = useState<Dialog>();
  const { pending, error, act: run } = useSpeechActions();
  if (isWindowsPlatform() || !state) {
    return null;
  }

  async function act(action: () => Promise<SpeechToTextState>): Promise<void> {
    if (await run(action)) setDialog(undefined);
  }

  const on = state.status === "downloading" || state.status === "verifying" || state.status === "interrupted" || state.status === "ready";
  const size = formatSpeechBytes(state.totalBytes);
  const kept = Object.values(state.models).filter((model) => model.diskBytes > 0);
  const onDisk = formatSpeechBytes(kept.reduce((sum, model) => sum + model.diskBytes, 0));
  // In the middle of the first download: what arrived of it is removed.
  const stopDownload = (): void => void act(() => window.consensus.disableSpeechToText({ deleteModel: false }));
  const toggle = (next: boolean): void => {
    if (next) {
      if (state.modelInstalled) void act(() => window.consensus.enableSpeechToText());
      else setDialog("download");
      return;
    }
    if (state.status === "ready") setDialog("turn-off");
    else stopDownload();
  };

  return (
    <>
      <div className="gen-card-divider" />
      <div className="gen-row" data-testid="speech-to-text-row">
        <div className="gen-row-text">
          <div className="gen-row-title">{t("Speech to text")}</div>
          <div className="gen-row-desc" data-testid="speech-to-text-status">{describe(state, size)}</div>
          {state.status === "downloading" || state.status === "verifying" || state.status === "interrupted" ? (
            <SpeechDownload
              status={state.status}
              downloadedBytes={state.downloadedBytes}
              totalBytes={state.totalBytes}
              error={state.error}
              disabled={pending}
              testId="speech-to-text"
              onResume={() => void act(() => window.consensus.enableSpeechToText())}
              onCancel={stopDownload}
            />
          ) : null}
          {error ? <div className="gen-row-error" role="alert">{tMessage(error)}</div> : null}
        </div>
        <Switch
          data-testid="speech-to-text-toggle"
          aria-label={t("Speech to text")}
          checked={on}
          disabled={pending || state.status === "unavailable" || state.status === "verifying"}
          onChange={(event) => toggle(event.target.checked)}
        />
      </div>
      {Object.values(state.models).some((model) => !model.unavailable) ? <SpeechModelRow state={state} /> : null}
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
        description={t(MODEL_INTRO[state.model], { size })}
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
        description={kept.length > 1
          ? t("The speech models take {size} on this Mac. Keep them to turn speech to text back on without downloading them again, or delete them to free the space.", { size: onDisk })
          : t("The speech model takes {size} on this Mac. Keep it to turn speech to text back on without downloading it again, or delete it to free the space.", { size: onDisk })}
        actions={<>
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => setDialog(undefined)}>{t("Cancel")}</Button>
          <Button type="button" variant="outline" size="sm" disabled={pending} data-testid="speech-to-text-off-keep"
            onClick={() => void act(() => window.consensus.disableSpeechToText({ deleteModel: false }))}>
            {t(kept.length > 1 ? "Turn off, keep models" : "Turn off, keep model")}
          </Button>
          <Button type="button" variant="destructive" size="sm" disabled={pending} data-testid="speech-to-text-off-delete"
            onClick={() => void act(() => window.consensus.disableSpeechToText({ deleteModel: true }))}>
            {t(kept.length > 1 ? "Turn off and delete models" : "Turn off and delete model")}
          </Button>
        </>}
      />
    </>
  );
}

const MODEL_INTRO: Record<SpeechModelId, AppText> = {
  whisper: "Speech to text recognizes speech on this Mac with Whisper, OpenAI's open speech model, in English, Russian and many other languages. The model is a one-time {size} download; after that, your recordings never leave this Mac.",
  tinyasr: "Speech to text recognizes speech on this Mac with TinyASR, Telegram's open speech model, in the languages this Mac is set to. The model is a one-time {size} download; after that, your recordings never leave this Mac."
};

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
        : t("Dictate messages with the microphone. Recognized on this Mac; needs a one-time {size} download.", { size });
  }
}
