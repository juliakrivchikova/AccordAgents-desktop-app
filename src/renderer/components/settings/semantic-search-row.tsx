import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { SemanticSettingsView } from "../../../shared/memory";
import { useSemanticSearchSettings } from "../../app/use-semantic-search-settings";
import { cleanIpcError } from "../../lib/ipc-error";

/** What the row says about the server's prints (never the key). */
export function semanticStatusLine(view: SemanticSettingsView): string | undefined {
  if (!view.keySet || view.keyError) return undefined;
  const counted = t("{notes} notes and {messages} messages", {
    notes: view.notesPrinted ?? 0,
    messages: view.messagesPrinted ?? 0
  });
  const state = view.catchingUp
    ? t("Key entered. Preparing older notes and messages: {counted} so far.", { counted })
    : t("Key entered. {counted} can be found by meaning.", { counted });
  return view.lastError ? t("{state} Last try: {error}", { state, error: view.lastError }) : state;
}

/**
 * Search by meaning in General (the User, 2026-11-26): her OpenAI key goes
 * to her server, which searches; the row shows only that a key is entered.
 */
export const SemanticSearchRow = (): JSX.Element => {
  useLocale();
  const { result, setResult } = useSemanticSearchSettings();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const view = result?.status === "ok" ? result.view : undefined;
  const unavailable = result?.status === "unavailable"
    ? (result.message ? tMessage(result.message) : t("Your server could not be reached."))
    : undefined;
  const entering = !view?.keySet || Boolean(view.keyError);

  const act = async (action: () => ReturnType<typeof window.consensus.removeSemanticSearchKey>): Promise<void> => {
    setPending(true);
    setError(undefined);
    try {
      const answer = await action();
      if (answer.ok) {
        setResult({ status: "ok", view: answer.value });
        setDraft("");
      } else {
        setError(answer.error.message);
      }
    } catch (caught) {
      setError(cleanIpcError(caught));
    } finally {
      setPending(false);
    }
  };

  const status = view ? semanticStatusLine(view) : undefined;
  return (
    <>
      <div className="gen-card-divider" />
      <div className="gen-row" data-testid="semantic-search-row">
        <div className="gen-row-text">
          <div className="gen-row-title">{t("Search by meaning")}</div>
          <div className="gen-row-desc">
            {t("Members find memory notes and messages of the project’s chats by meaning, in any language, and get the notes that fit each message. Your server keeps your OpenAI API key and sends your memory notes and chat messages to OpenAI (text-embedding-3-small) for this, and each message members get notes for to gpt-5.4-nano, to search its English translation too: about 8 cents once for all your chats, then a few cents a month.")}
          </div>
          {status ? <div className="gen-row-desc mt-1" data-testid="semantic-search-status">{status}</div> : null}
          {view?.keyError ? <div className="gen-row-error" role="alert">{t("OpenAI stopped accepting the key: {error} Enter a new one.", { error: view.keyError })}</div> : null}
          {unavailable ? <div className="gen-row-error" role="alert">{unavailable}</div> : null}
          {error ? <div className="gen-row-error" role="alert">{error}</div> : null}
        </div>
        <div className="gen-row-control gap-2">
          {entering ? (
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (draft.trim()) void act(() => window.consensus.setSemanticSearchKey({ key: draft.trim() }));
              }}
            >
              <Input
                type="password"
                className="w-52"
                value={draft}
                aria-label={t("OpenAI API key")}
                placeholder="sk-…"
                autoComplete="off"
                spellCheck={false}
                disabled={pending || !result || Boolean(unavailable)}
                onChange={(event) => setDraft(event.target.value)}
              />
              <Button type="submit" size="sm" disabled={pending || !draft.trim() || Boolean(unavailable)} data-testid="semantic-search-save">
                {t("Save")}
              </Button>
            </form>
          ) : null}
          {/* A key OpenAI stopped accepting can be removed too, not only replaced. */}
          {view?.keySet ? (
            <Button
              variant="outline"
              size="sm"
              disabled={pending}
              data-testid="semantic-search-remove"
              onClick={() => void act(() => window.consensus.removeSemanticSearchKey())}
            >
              {t("Remove key")}
            </Button>
          ) : null}
        </div>
      </div>
    </>
  );
};
