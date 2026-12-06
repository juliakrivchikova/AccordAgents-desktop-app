import type { ChatProviderKind } from "../../../../shared/types";

export function ProviderMark(props: { providerKind: ChatProviderKind }): JSX.Element {
  return (
    <span className={`plugins-provider-mark ${providerClass(props.providerKind)}`} title={providerLabel(props.providerKind)}>
      <span className="plugins-provider-dot" aria-hidden />
      {providerLabel(props.providerKind)}
    </span>
  );
}

function providerLabel(providerKind: ChatProviderKind): string {
  return providerKind === "codex-cli" ? "Codex" : providerKind === "gemini-cli" ? "Gemini" : providerKind === "grok-cli" ? "Grok" : "Claude";
}

function providerClass(providerKind: ChatProviderKind): string {
  return providerKind === "codex-cli" ? "is-codex" : providerKind === "gemini-cli" ? "is-gemini" : providerKind === "grok-cli" ? "is-grok" : "is-claude";
}
