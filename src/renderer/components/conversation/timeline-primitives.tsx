import { ChatIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { ReviewProgress } from "../../../shared/types";
import { useSessionsViewText } from "../chat/chat-sessions-links";
import { Spinner } from "@/components/ui/spinner";

export function RunStatusLine({ progress }: { progress?: ReviewProgress }): JSX.Element {
  useLocale();
  // The status is the app's words: the sessions view names nobody by handle.
  const appText = useSessionsViewText();
  return (
    <div className="run-status-line" aria-live="polite">
      <span className="run-status-text">{progress?.message ? appText(tMessage(progress.message)) : t("Thinking")}</span>
      <Spinner size={14} label={t("In progress")} />
    </div>
  );
}

export function TimelineLoadMoreRow(props: {
  loading: boolean;
  disabled: boolean;
  onClick: () => void;
}): JSX.Element {
  useLocale();
  return (
    <div className="timeline-load-more-row">
      <Button variant="outline" size="sm" disabled={props.disabled} onClick={props.onClick}>
        {props.loading ? <Spinner size={15} /> : <ChatIcon size={15} />}
        {t(props.loading ? "Loading older messages..." : "Load older messages")}
      </Button>
    </div>
  );
}
