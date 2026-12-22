import { forwardRef, useState } from "react";

import { Input } from "@/components/ui/input";
import { browserAddressLabel } from "../../../shared/browser";

interface BrowserAddressFieldProps {
  /** The open tab's address; empty on the start page. */
  url: string;
  onOpen: (address: string) => void;
}

/** The page's address, shortened until it is being edited. */
export const BrowserAddressField = forwardRef<HTMLInputElement, BrowserAddressFieldProps>(({ url, onOpen }, ref) => {
  const [typed, setTyped] = useState<string>();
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
        aria-label="Address"
        placeholder="Search or enter an address"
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
