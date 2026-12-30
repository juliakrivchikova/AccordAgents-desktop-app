import { useEffect, useState } from "react";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { ChatProviderKind } from "../../../shared/types";
import type { MachineRecord } from "../../../shared/machineLink";
import { runsOnThisComputerOnly, THIS_COMPUTER_ONLY_REASON } from "../../../shared/chatParticipantHome";
import { isCloudCliKind, type CloudRunPreparationState, type CloudRunSelection } from "../../../shared/cloudRunPreparation";
import { CloudProviderAuth } from "../cloud-provider-auth";
import { AppSelect, type AppSelectOption } from "../primitives";

export function ParticipantRunLocation(props: {
  kind: ChatProviderKind;
  hostId?: string;
  homeMachineId?: string;
  cloudRun?: CloudRunSelection;
  unassigned?: boolean;
  disabled?: boolean;
  locked?: boolean;
  /** It already ran: a new place moves it there with its session. */
  moves?: boolean;
  handle?: string;
  /** The sessions view names nobody: "Moving to …". */
  anonymous?: boolean;
  hideLabel?: boolean;
  /** Placement of the select where it stands (a form row stretches it). */
  selectClassName?: string;
  onChange: (patch: { homeMachineId?: string; cloudRun?: CloudRunSelection; remoteExecution: "local" }) => unknown;
}): JSX.Element {
  useLocale();
  const [machines, setMachines] = useState<MachineRecord[]>([]);
  const [selectionError, setSelectionError] = useState<string>();
  const [progress, setProgress] = useState<CloudRunPreparationState>();
  const [moving, setMoving] = useState<string>();
  useEffect(() => {
    let alive = true;
    void window.consensus.listMachines().then(result => { if (alive) setMachines(result.machines); }).catch(() => undefined);
    const off = window.consensus.onMachinesUpdated?.(result => setMachines(result.machines));
    return () => { alive = false; off?.(); };
  }, []);
  useEffect(() => {
    setProgress(undefined);
    if (!props.cloudRun || !isCloudCliKind(props.kind)) return;
    let alive = true;
    let received = false;
    const matches = (snapshot: CloudRunPreparationState): boolean => snapshot.provider === props.kind
      && snapshot.instanceId === props.cloudRun?.instanceId;
    const off = window.consensus.onCloudRunPreparationProgress(snapshot => {
      if (matches(snapshot)) { received = true; setProgress(snapshot); }
    });
    void window.consensus.getCloudRunPreparation({ provider: props.kind, instanceId: props.cloudRun.instanceId })
      .then(snapshot => { if (alive && !received && snapshot && matches(snapshot)) setProgress(snapshot); })
      .catch(() => undefined);
    return () => { alive = false; off(); };
  }, [props.kind, Boolean(props.cloudRun), props.cloudRun?.instanceId]);
  const selected = props.cloudRun ? "cloud" : props.homeMachineId
    ? `machine:${props.homeMachineId}` : props.unassigned ? "unassigned" : "local";
  const elsewhere = [
    ...(props.kind !== "gemini-cli" ? [{ value: "cloud", label: t("Cloud run · AWS") }] : []),
    ...machines.map(machine => ({ value: `machine:${machine.id}`, label: machine.awsInstanceId ? `${machine.name} · ${machine.awsInstanceId}` : machine.name }))
  ];
  // Where it is now keeps its plain name: that is what the closed control shows.
  const held = (place: AppSelectOption): AppSelectOption => runsOnThisComputerOnly(props) && place.value !== selected
    ? { ...place, disabled: true, hint: t(THIS_COMPUTER_ONLY_REASON) } : place;
  const options: AppSelectOption[] = [
    { value: "local", label: t("Local · this computer") },
    ...elsewhere.map(held),
    ...(props.unassigned && !props.homeMachineId ? [{ value: "unassigned", label: t("Choose Local or Cloud run") }] : [])
  ];
  if (props.homeMachineId && !props.cloudRun && !machines.some(machine => machine.id === props.homeMachineId)) {
    options.push({ value: selected, label: t("Machine (unavailable)") });
  }
  const lockedReason = t("The machine is locked after the first run. Remove and add the member again to choose another.");

  function prepare(selection: CloudRunSelection): void {
    const provider = props.kind;
    if (!isCloudCliKind(provider)) return;
    // The main process owns this work and its latest snapshot. Closing this
    // control never cancels it or loses the saved choice; completion never
    // writes a late machine selection over a newer Local choice.
    void window.consensus.prepareCloudRun({ operationId: crypto.randomUUID(), provider, instanceId: selection.instanceId })
      .catch(() => {}); // The main-process owner exposes errors through its snapshot.
  }

  function select(value: string): void {
    if (props.disabled || props.locked || moving || value === "unassigned") return;
    setSelectionError(undefined);
    const selectedMachine = machines.find(machine => value === `machine:${machine.id}`);
    // Moving takes a while (its session travels through your server, and a
    // stopped machine is started to hand it over): said here until it ends.
    const destination = value === "local" ? t("this computer") : selectedMachine?.name ?? t("Cloud run");
    const track = (pending: unknown): Promise<unknown> => {
      if (!props.moves) return Promise.resolve(pending);
      setMoving(props.anonymous
        ? t("Moving to {destination} with its session…", { destination })
        : t("Moving {member} to {destination} with its session…", { member: props.handle ? `@${props.handle}` : t("this member"), destination }));
      return Promise.resolve(pending).finally(() => setMoving(undefined));
    };
    if (value !== "cloud" && !selectedMachine?.awsInstanceId) {
      void track(props.onChange({ homeMachineId: value.startsWith("machine:") ? value.slice(8) : undefined, cloudRun: undefined, remoteExecution: "local" }))
        .catch(error => setSelectionError(error instanceof Error ? error.message : String(error)));
      return;
    }
    if (!isCloudCliKind(props.kind)) return;
    const selection = selectedMachine?.awsInstanceId ? { instanceId: selectedMachine.awsInstanceId } : {};
    void track(props.onChange({ homeMachineId: undefined, cloudRun: selection, remoteExecution: "local" }))
      .then(saved => { if (saved !== false) prepare(selection); })
      .catch(error => setSelectionError(error instanceof Error ? error.message : String(error)));
  }

  const preparing = progress?.phase === "preparing";
  return (
    <div className="participant-run-location">
      <div className="chat-rt-toggleline">
        {!props.hideLabel && <span className="chat-rt-toggle-label">{t("Run on:")}</span>}
        {/* The kit select, as every other choice of a value; why it is locked
            is said under it. */}
        <AppSelect variant="ghost" className={props.selectClassName} value={selected} options={options}
          placeholder={t("Run on")} ariaLabel={t("Run on")} testId="participant-run-on"
          disabled={props.disabled || props.locked || Boolean(moving)} onValueChange={select} />
      </div>
      {selectionError && <p role="alert" className="text-destructive text-xs">{tMessage(selectionError)}</p>}
      {props.locked && <p className="text-muted-foreground text-xs">{lockedReason}</p>}
      {moving && <p className="text-muted-foreground text-xs" role="status">{moving}</p>}
      {props.cloudRun && preparing && <p className="text-muted-foreground text-xs" role="status">{tMessage(progress.message)} {t("This window can be closed.")}</p>}
      {props.cloudRun && preparing && progress.authUrl && <CloudProviderAuth authUrl={progress.authUrl} authCode={progress.authCode} authProvider={progress.authProvider} authRequestId={progress.authRequestId} />}
      {props.cloudRun && progress?.phase === "error" && <div className="text-xs"><p className="text-destructive" role="alert">{progress.message ? tMessage(progress.message) : undefined}</p>
        <button type="button" className="gen-doctor-auth-link" disabled={preparing || props.disabled} onClick={() => prepare(props.cloudRun!)}>{t("Retry Cloud setup")}</button></div>}
    </div>
  );
}
