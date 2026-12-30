import { t, useLocale, tMessage, type AppText } from "@/renderer/lib/i18n";
import type { ArtifactError, ArtifactVersionContent } from "../../../shared/types";
import { MarkdownText } from "../content/markdown-text";

export function ArtifactErrorBanner(props: {
  error: ArtifactError;
  staleCurrent: ArtifactVersionContent | undefined;
  onRedo: (staleCurrent: ArtifactVersionContent) => void;
}): JSX.Element {
  useLocale();
  const { error, staleCurrent } = props;
  return (
    <div className="artifact-error" role="alert">
      <strong>{t(errorTitle(error))}:</strong> {tMessage(error.message)}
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
              <MarkdownText content={staleCurrent.content} />
            </div>
          </details>
        </div>
      )}
    </div>
  );
}

function errorTitle(error: ArtifactError): AppText {
  switch (error.code) {
    case "stale_version": return "Out-of-date edit";
    case "access_denied": return "Not allowed";
    case "name_taken": return "Name taken";
    case "not_found": return "Not found";
    case "server_unavailable": return "Server not reachable";
    default: return "Invalid request";
  }
}
