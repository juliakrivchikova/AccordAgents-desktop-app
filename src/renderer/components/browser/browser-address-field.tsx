import { forwardRef, useState } from "react";

import { Input } from "@/components/ui/input";
import { t, useLocale } from "@/renderer/lib/i18n";
import { browserAddressLabel } from "../../../shared/browser";

interface BrowserAddressFieldProps {
  tabId?: string;
  /** The open tab's address; empty on the start page. */
  url: string;
  onOpen: (address: string) => void;
}

/** The page's address, shortened until it is being edited. */
export const BrowserAddressField = forwardRef<HTMLInputElement, BrowserAddressFieldProps>(({ tabId, url, onOpen }, ref) => {
  useLocale();
  const [draft, setDraft] = useState<{ tabId?: string; text: string }>();
  // What was typed for one tab is not another's address.
  const typed = draft && draft.tabId === tabId ? draft.text : undefined;
  const setTyped = (text: string | undefined): void => setDraft(text === undefined ? undefined : { tabId, text });
  return (
    <form
      className="min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (!typed?.trim()) return;
        onOpen(typed);
        event.currentTarget.querySelector("input")?.blur();
      }}
    >
      <Input
        ref={ref}
        data-testid="browser-address"
        aria-label={t("Address")}
        placeholder={t("Search or enter an address")}
        spellCheck={false}
        autoComplete="off"
        value={typed ?? (url ? browserAddressLabel(url) : "")}
        onFocus={(event) => {
          setTyped(url);
          const field = event.currentTarget;
          requestAnimationFrame(() => field.select());
        }}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={() => setTyped(undefined)}
        onKeyDown={(event) => {
          if (event.key === "Escape") event.currentTarget.blur();
        }}
      />
    </form>
  );
});
BrowserAddressField.displayName = "BrowserAddressField";
