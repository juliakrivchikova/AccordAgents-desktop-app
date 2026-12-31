import { t, useLocale } from "@/renderer/lib/i18n";

export function ChatAppToolHandleField(props: { handle: string; onChange: (handle: string) => void }): JSX.Element {
  useLocale();
  return (
    <span className="chat-app-tool-inline-handle">
      <span aria-hidden>@</span>
      <input
        value={props.handle}
        aria-label={t("Member handle")}
        spellCheck={false}
        size={Math.max(props.handle.length + 1, 4)}
        onChange={(event) => props.onChange(event.currentTarget.value.replace(/^@+/, ""))}
      />
    </span>
  );
}
