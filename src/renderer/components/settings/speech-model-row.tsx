import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Delayed } from "@/components/ui/delayed";
import { Spinner } from "@/components/ui/spinner";
import { SPEECH_MODELS, SPEECH_MODEL_NAMES, formatSpeechBytes, isSpeechModel } from "../../../shared/speechToText";
import type { SpeechModelId } from "../../../shared/speechToText";
import type { SpeechModelState, SpeechModelSwitch, SpeechToTextState } from "../../../shared/types";
import { AppSelect, type AppSelectOption } from "../primitives";
import { AwsDialog } from "./aws-dialog";
import { SpeechDownload, useSpeechActions } from "./speech-download";

/**
 * Which speech model recognizes dictation. Picking one that is not here yet
 * asks about its download first; the current model works until it is ready,
 * and she chooses whether to keep it after that.
 */
export function SpeechModelRow({ state }: { state: SpeechToTextState }): JSX.Element {
  // Kept while the dialog closes, so its text does not change under it.
  const [picked, setPicked] = useState<SpeechModelId>(state.model);
  const [asking, setAsking] = useState(false);
  const { pending, error, act } = useSpeechActions();
  const { model, models, status, switching } = state;
  const downloading = [status, switching?.status].some((value) => value === "downloading" || value === "verifying");

  async function change(next: SpeechModelId, deletePrevious: boolean): Promise<void> {
    if (await act(() => window.consensus.setSpeechToTextModel({ model: next, deletePrevious }))) setAsking(false);
  }

  const pick = (value: string): void => {
    if (!isSpeechModel(value) || value === model) return;
    // Off, nothing is downloaded until she turns it on, which asks.
    if (!state.enabled || models[value].installed) {
      void change(value, false);
      return;
    }
    setPicked(value);
    setAsking(true);
  };

  return (
    <>
      <div className="gen-card-divider" />
      <div className="gen-row" data-testid="speech-model-row">
        <div className="gen-row-text">
          <div className="gen-row-title">Speech model</div>
          <div className="gen-row-desc" data-testid="speech-model-status">
            {switching ? describeSwitch(switching, model) : describeModel(model, models[model])}
          </div>
          {switching ? (
            <SpeechDownload
              {...switching}
              disabled={pending}
              testId="speech-model"
              onResume={() => void act(() => window.consensus.enableSpeechToText())}
              onCancel={() => void act(() => window.consensus.cancelSpeechToTextDownload())}
            />
          ) : null}
          {error && !asking ? <div className="gen-row-error" role="alert">{error}</div> : null}
        </div>
        <AppSelect
          value={model}
          options={SPEECH_MODELS.map((id) => modelOption(id, models[id]))}
          placeholder="Model"
          ariaLabel="Speech model"
          testId="speech-model"
          size="sm"
          disabled={pending || downloading}
          onValueChange={pick}
        />
      </div>
      <SwitchDialog
        open={asking}
        picked={picked}
        state={state}
        pending={pending}
        error={error}
        onClose={() => setAsking(false)}
        onConfirm={(deletePrevious) => void change(picked, deletePrevious)}
      />
    </>
  );
}

interface SwitchDialogProps {
  open: boolean;
  picked: SpeechModelId;
  state: SpeechToTextState;
  pending: boolean;
  error: string | undefined;
  onClose: () => void;
  onConfirm: (deletePrevious: boolean) => void;
}

function SwitchDialog({ open, picked, state, pending, error, onClose, onConfirm }: SwitchDialogProps): JSX.Element {
  const currentName = SPEECH_MODEL_NAMES[state.model];
  const name = SPEECH_MODEL_NAMES[picked];
  const works = state.status === "ready";
  const download = `${name} is a one-time ${formatSpeechBytes(state.models[picked].downloadBytes)} download.`;
  const keep = `${currentName} works until it is ready. After that, keep ${currentName} (${formatSpeechBytes(state.models[state.model].diskBytes)}) to switch back without downloading it again, or delete it to free the space.`;
  return (
    <AwsDialog
      open={open}
      title={`Switch to ${name}?`}
      testId="speech-model-dialog"
      busy={pending}
      onClose={onClose}
      description={works ? `${download} ${keep}` : download}
      actions={<>
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={onClose}>Cancel</Button>
        {works ? (
          <Button type="button" variant="destructive" size="sm" disabled={pending} data-testid="speech-model-switch-delete" onClick={() => onConfirm(true)}>
            Switch and delete {currentName}
          </Button>
        ) : null}
        <Button type="button" size="sm" disabled={pending} data-testid="speech-model-switch-keep" onClick={() => onConfirm(false)}>
          {pending ? <Delayed><Spinner size={14} /></Delayed> : null}
          {works ? `Switch, keep ${currentName}` : "Download and switch"}
        </Button>
      </>}
    >
      {error ? <div className="gen-row-error" role="alert">{error}</div> : null}
    </AwsDialog>
  );
}

const MODEL_SUMMARY: Record<SpeechModelId, string> = {
  whisper: "The most accurate, in any language.",
  tinyasr: "Light and almost instant, but less accurate."
};

function modelOption(id: SpeechModelId, model: SpeechModelState): AppSelectOption {
  return {
    value: id,
    label: SPEECH_MODEL_NAMES[id],
    description: `${MODEL_SUMMARY[id]}${model.downloadBytes > 0 ? ` ${formatSpeechBytes(model.downloadBytes)}.` : ""}`,
    disabled: Boolean(model.unavailable),
    hint: model.unavailable
  };
}

function describeModel(id: SpeechModelId, model: SpeechModelState): string {
  return model.languages?.length
    ? `${MODEL_SUMMARY[id]} It knows this Mac's languages: ${model.languages.join(", ")}.`
    : MODEL_SUMMARY[id];
}

function describeSwitch(switching: SpeechModelSwitch, current: SpeechModelId): string {
  const name = SPEECH_MODEL_NAMES[switching.model];
  const size = `${formatSpeechBytes(switching.downloadedBytes)} of ${formatSpeechBytes(switching.totalBytes)}`;
  const meanwhile = switching.model === current
    ? "Until then, some of this Mac's languages are not recognized."
    : `${SPEECH_MODEL_NAMES[current]} works until it is ready.`;
  switch (switching.status) {
    case "downloading":
      return `Downloading ${name}: ${size}. ${meanwhile}`;
    case "verifying":
      return `Checking the downloaded ${name}. ${meanwhile}`;
    case "interrupted":
    case "declined":
      return switching.downloadedBytes < switching.totalBytes
        ? `${name} is not fully downloaded (${size}). ${meanwhile}`
        : `${name} is downloaded. ${meanwhile}`;
  }
}
