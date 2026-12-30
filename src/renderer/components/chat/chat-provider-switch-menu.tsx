import { useEffect, useMemo, useState } from "react";

import { Delayed } from "@/components/ui/delayed";
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";

import { mainSessionProviderKey, type MainSessionProviderOption } from "../../../shared/mainSessionProviders";
import { providerSwitchReasonText } from "../../../shared/providerSwitch";
import type { ChatProviderSwitchCheck, ProviderModel, ProviderSwitchTarget, ProviderSwitchVerdict, SessionInsertsMode } from "../../../shared/types";
import type { ProviderSwitchChoice } from "./chat-provider-switch-dialog";
import { chipModelLabel, useMemberModelCatalog } from "./chat-member-model-name";
import { defaultModelOf, explicitModels } from "./use-model-effort-choices";

/** A member's provider switch as its model menu offers it (docs/design/provider-switch). */
export interface ProviderSwitchMenu {
  options: readonly MainSessionProviderOption[];
  /** What each model of a provider would be for the member's session now. */
  check: (targets: ProviderSwitchTarget[]) => Promise<ChatProviderSwitchCheck>;
  /** Moves the session, with the User's choice for its inserts when the dialog asked; the menu has closed by then. */
  onSwitch: (target: ProviderSwitchTarget, generation: number, inserts?: { mode: SessionInsertsMode; fingerprint: string }) => void;
  /** How the switch dialog names the member: its task's title (the sessions
   *  view names nobody by handle); none for the main session. */
  memberTitle?: string;
}

const NOTE_CLASS = "px-2 py-1 text-ui-12 leading-snug text-ui-text-3";

/** Another provider's models in the model menu (chat-model-menu.tsx), each
 *  offered only when the member's whole session fits it, or with the reason
 *  it does not; a model of the provider it ran on before its last switch,
 *  until its first reply, says that session goes on. */
export function ProviderSwitchModels(props: {
  provider: MainSessionProviderOption;
  switcher: ProviderSwitchMenu;
  disabled?: boolean;
  /** A model whose move needs the User's choice for the session's inserts: the dialog asks it, once the menu has closed. */
  onChoose: (choice: ProviderSwitchChoice) => void;
}): JSX.Element {
  useLocale();
  const { provider, switcher } = props;
  const member = useMemo(() => ({ kind: provider.kind, hostId: provider.hostId, hostLabel: provider.hostLabel, hostVendor: provider.hostVendor }), [provider]);
  const { catalog, loading } = useMemberModelCatalog(member);
  const models = useMemo((): ProviderModel[] => {
    const defaultModel = defaultModelOf(catalog, undefined);
    return [...(defaultModel ? [defaultModel] : []), ...explicitModels(catalog, defaultModel)];
  }, [catalog]);
  const [check, setCheck] = useState<{ key: string; result?: ChatProviderSwitchCheck; error?: string }>();
  const checkKey = `${mainSessionProviderKey(provider)}\u0000${models.map((model) => model.id).join("\u0000")}`;
  useEffect(() => {
    if (models.length === 0) return;
    let cancelled = false;
    const targets = models.map((model): ProviderSwitchTarget => ({ kind: provider.kind, ...(provider.hostId ? { hostId: provider.hostId } : {}), model: model.id }));
    switcher.check(targets).then(
      (result) => { if (!cancelled) setCheck({ key: checkKey, result }); },
      (error: unknown) => { if (!cancelled) setCheck({ key: checkKey, error: error instanceof Error ? error.message : String(error) }); }
    );
    return () => {
      cancelled = true;
    };
  }, [checkKey]);
  const current = check?.key === checkKey ? check : undefined;
  const entryOf = (modelId: string) => current?.result?.verdicts.find((item) => item.target.model === modelId);
  const verdictOf = (modelId: string): ProviderSwitchVerdict | undefined => entryOf(modelId)?.verdict;
  const sourceReason = current?.result?.source ? providerSwitchReasonText({ reason: current.result.source.code, neededTokens: 0 }) : undefined;
  return (
    <>
      <DropdownMenuLabel>{t("{provider} models", { provider: provider.label })}</DropdownMenuLabel>
      {sourceReason && <p className={NOTE_CLASS}>{t(sourceReason)}</p>}
      {current?.error && <p className={NOTE_CLASS}>{tMessage(current.error)}</p>}
      <DropdownMenuGroup>
        {models.map((model) => {
          const verdict = verdictOf(model.id);
          const reason = verdict && !verdict.available ? providerSwitchReasonText(verdict) : undefined;
          const restores = verdict?.available && entryOf(model.id)?.restore ? t("Continues its {provider} session from before the move", { provider: provider.label }) : undefined;
          const detail = reason ? t(reason) : restores ?? (model.description ? model.description : undefined);
          return (
            <DropdownMenuItem key={model.id} data-testid="chat-provider-switch-model" data-value={model.id}
              disabled={props.disabled || !verdict?.available || !current?.result}
              className={cn("min-h-7 gap-2 px-2 py-1", detail && "items-start py-1.5")}
              onSelect={() => {
                if (!current?.result || !verdict?.available) return;
                const target: ProviderSwitchTarget = { kind: provider.kind, ...(provider.hostId ? { hostId: provider.hostId } : {}), model: model.id };
                const byInserts = entryOf(model.id)?.byInserts;
                if (current.result.inserts && byInserts) {
                  const choice = { target, generation: current.result.generation, targetLabel: provider.label, modelLabel: chipModelLabel(model), inserts: current.result.inserts, byInserts };
                  // After the menu has closed, so the dialog takes the focus the menu gives back.
                  window.setTimeout(() => props.onChoose(choice), 0);
                  return;
                }
                switcher.onSwitch(target, current.result.generation);
              }}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate">{chipModelLabel(model)}</span>
                {detail && <span className="block text-ui-12 leading-snug font-normal text-ui-text-3">{detail}</span>}
              </span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuGroup>
      {(loading || (models.length > 0 && !current)) && <Delayed><p className={NOTE_CLASS}>{t("Checking what fits the session…")}</p></Delayed>}
    </>
  );
}
