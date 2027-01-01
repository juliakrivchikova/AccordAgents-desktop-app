import { t, useLocale, tMessage, type AppText } from "@/renderer/lib/i18n";
import type { ArtifactError, ArtifactVersionContent } from "../../../shared/types";
import { PaperText } from "./decision-card";

export function ArtifactErrorBanner(props: {
  error: ArtifactError;
  staleCurrent: ArtifactVersionContent | undefined;
  onRedo: (staleCurrent: ArtifactVersionContent) => void;
}): JSX.Element {
  useLocale();
  const { error, staleCurrent } = props;
  return (
    <div className="artifact-error" role="alert">
      <strong>{t(errorTitle(error))}:</strong> <span className="whitespace-pre-line">{tMessage(error.message)}</span>
      {error.code === "stale_version" && staleCurrent && (
        <div className="artifact-stale-actions">
          <button
            type="button"
            className="artifact-secondary-action"
            onClick={() => props.onRedo(staleCurrent)}
          >
            {t("Redo on top of v{version}", { version: staleCurrent.version })}
          </button>
          <details>
            <summary>{t("Show current v{version}", { version: staleCurrent.version })}</summary>
            <div className="artifact-content-markdown">
              <PaperText content={staleCurrent.content} />
            </div>
          </details>
        </div>
      )}
    </div>
  );
}

/** Why a paper was not opened, where there is no panel to say it in. */
export const artifactErrorText = (error: ArtifactError): string => `${t(errorTitle(error))}: ${tMessage(error.message)}`;

function errorTitle(error: ArtifactError): AppText {
  switch (error.code) {
    case "stale_version": return "Out-of-date edit";
    case "access_denied": return "Not allowed";
    case "name_taken": return "Name taken";
    case "not_found": return "Not found";
    case "server_unavailable": return "Server not reachable";
    case "text_locked": return "Locked text";
    case "not_confirmed": return "Not unlocked";
    default: return "Invalid request";
  }
}
