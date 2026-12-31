import { HardDrivesIcon, TrashIcon } from "@phosphor-icons/react";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { MachineLinkStatus, MachineRecord } from "../../../shared/machineLink";
import { machineRuntimeStatus, type MachineInstallRecord, type MachineInstallSnapshot } from "../../../shared/machineInstall";
import { machineRuntimeText } from "./use-aws-machine-runtime";

/** One enrolled machine in Settings → Machines: its connection, its runtime
 *  and what the desktop is doing to that runtime right now. */
export function MachineRow(props: {
  machine: MachineRecord;
  live: MachineLinkStatus | undefined;
  install: MachineInstallRecord | undefined;
  /** The setup or update streaming for this machine, if any. */
  liveOp: MachineInstallSnapshot | undefined;
  desktopVersion: string | undefined;
  busy: boolean;
  onShowEnrollment: () => void;
  onRemove: () => void;
}): JSX.Element {
  useLocale();
  const { machine, live, install } = props;
  const connected = live?.connected === true;
  const runtimeStatus = machineRuntimeStatus({
    install, live: props.liveOp, connected, runningVersion: live?.lastHello?.appVersion, desktopVersion: props.desktopVersion
  });
  return (
    <li className="gen-row machines-row" data-testid="machine-row" data-connected={connected ? "true" : "false"}>
      <div className="gen-row-text">
        <div className="gen-row-title machines-row-title">
          <HardDrivesIcon size={14} aria-hidden />
          <span>{machine.name}</span>
          <span className={`machines-state${connected ? " is-connected" : ""}`}>{connected ? t("Connected") : t("Not connected")}</span>
          {live?.warning && <span className="machines-warning" role="status">{tMessage(live.warning)}</span>}
        </div>
        <div className="gen-row-desc">
          {live?.lastHello
            ? t("{machineName} · {platform} · app {version}", {
              machineName: live.lastHello.machineName,
              platform: live.lastHello.platform,
              version: live.lastHello.appVersion
            })
            : t("Waiting for the machine runtime to connect.")}
          {machine.lastSeenAt ? ` ${t("Last seen {time}.", { time: new Date(machine.lastSeenAt).toLocaleString() })}` : ""}
          {install?.installedVersion
            ? ` ${t("Runtime {version} installed from this desktop.", { version: install.installedVersion })}`
            : install
              ? ` ${t("Set up from this desktop is unfinished.")}`
              : ""}
        </div>
        {runtimeStatus ? (
          <div className="gen-row-desc machines-runtime-status" data-testid="machine-runtime-status" data-state={runtimeStatus.state} role="status">
            {machineRuntimeText(runtimeStatus)}
          </div>
        ) : null}
      </div>
      <div className="gen-row-control machines-row-actions">
        <button type="button" className="gen-pill" onClick={props.onShowEnrollment} data-testid="machine-show-enrollment">
          <span className="gen-pill-label">{t("Enrollment")}</span>
        </button>
        <button type="button" className="gen-pill machines-remove" onClick={props.onRemove} data-testid="machine-remove" disabled={props.busy}>
          <span className="gen-pill-lead"><TrashIcon size={14} aria-hidden /></span>
          <span className="gen-pill-label">{t("Remove")}</span>
        </button>
      </div>
    </li>
  );
}
