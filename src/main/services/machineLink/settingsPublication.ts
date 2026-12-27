import { createHash } from "node:crypto";
import { machineSigningKey, type MachineMaintenanceDocument, type MachineRecord, type MachineSettingsDocument, type MachineSettingsSnapshot } from "../../../shared/machineLink";
import type { DeviceIdentityRecord } from "../storage";
import { deriveMachineChannelKey } from "../../../shared/machineChannelKey";
import { sameHubUrl } from "../../../shared/machineJoin";
import { agentSetupBodies } from "../../../shared/machineAgentSetup";
import { awaitsSharingChoice } from "../../../shared/machineSharing";
import type { PluginMirrorSet } from "../../../shared/pluginMirror";
import { HubHttpError } from "../hubClient";
import type { StoredSettings } from "../settings/types";
import { sealChannelPayload } from "../machineChannelSealing";
import { errorMessage, machineSettingsKey } from "./linkText";
import type { MachineConnection } from "./types";
import type { MachineLinkModules } from "./modules";
import type { MachineLinkDependencies } from "./dependencies";

const NO_PLUGINS: PluginMirrorSet = { "claude-code": [], "codex-cli": [] };

/** The settings of a machine that waits for its owner's choice: only the
 *  automatic-stop switch, by which the machine decides when to stop. */
function settingsBeforeChoice(shared: MachineSettingsSnapshot): MachineSettingsSnapshot {
  const { machineAutoStopEnabled, machineAutoStopChangedAt } = JSON.parse(shared.settingsJson) as Partial<StoredSettings>;
  return { ...shared, settingsJson: JSON.stringify({ machineAutoStopEnabled, machineAutoStopChangedAt }), agentEnvironment: [] };
}

/** Sends machines the settings they need. */
export class SettingsPublication {
  /** What each machine's settings on the User's server were last published
   *  from (a digest of what a machine uses, the key it is sealed for and the
   *  place it was put): the same is not put again. Kept in memory, so every
   *  start of this desktop publishes once. */
  readonly publishedSettings = new Map<string, string>();
  /** Releases the server no longer had when a machine's settings named them
   *  as the one it confirmed last: not named again. */
  private readonly goneRuntimes = new Set<string>();
  private settingsPublication: Promise<void> = Promise.resolve();

  constructor(
    private readonly link: Pick<MachineLinkModules, "machineConnections">,
    private readonly deps: Pick<MachineLinkDependencies, "debugLogs" | "options" | "settings">
  ) {}

  // --- settings on the User's server ---------------------------------------

  /** The User's server changed (another one, or the link came back): every
   *  machine's settings are put there again. */
  resetPublishedSettings(): void {
    this.publishedSettings.clear();
  }

  /**
   * Puts the current settings of every machine this desktop set up on the
   * User's server, sealed for that machine alone (called after a settings
   * save, when the server link starts, and when a machine greets). A machine
   * already given exactly these is not given them again. A machine whose key
   * is not known yet is given them once it is (adoptMachineIdentity, hello).
   */
  syncSettings(): Promise<void> {
    const run = this.settingsPublication.then(() => this.syncSettingsNow());
    this.settingsPublication = run.catch(() => undefined);
    return run;
  }

  private async syncSettingsNow(): Promise<void> {
    const publish = this.deps.options.publishSettings;
    if (!publish || this.link.machineConnections.closed) return;
    let shared: MachineSettingsSnapshot | undefined;
    // The same for every machine: the computer and its machines, each with its CLIs.
    let places: unknown;
    const identity = await this.deps.options.deviceIdentity.getOrCreateDeviceIdentity();
    const failures: string[] = [];
    for (const record of await this.deps.settings.listMachines()) {
      const machineKey = machineSigningKey(this.link.machineConnections.machineRecord(record.id) ?? record);
      if (!machineKey) continue;
      const pairing = this.link.machineConnections.connections.get(record.id)?.pairing ?? await this.deps.settings.getMachinePairing(record.pairingKey);
      if (!pairing?.hubUrl || pairing.issuer.originId !== this.deps.options.desktopDeviceId) continue;
      try {
        shared ??= await this.deps.settings.exportMachineSettingsSnapshot();
        // Until its owner chose what it gets, a machine gets nothing of this
        // computer's setup: no app settings (roles, chat rules, saved prompts,
        // participant settings; the User, 2026-12-20), environment, agent
        // setup, plugins or git identity, only what keeps it going (closing
        // review, 2026-12-20).
        const choice = await this.deps.options.machineSharing?.(record.id);
        const waiting = awaitsSharingChoice(choice);
        const snapshot: MachineSettingsSnapshot = waiting ? settingsBeforeChoice(shared)
          : choice?.sharing.environment === false ? { ...shared, agentEnvironment: [] } : shared;
        const full: MachineMaintenanceDocument = await this.deps.options.machineMaintenance?.(record.id) ?? {};
        const maintenance: MachineMaintenanceDocument = waiting
          ? { ...(full.power ? { power: full.power } : {}), ...(full.server ? { server: full.server } : {}), ...(full.runtime ? { runtime: full.runtime } : {}) }
          : full;
        const projects = await this.deps.options.machineProjects?.(record.id) ?? {};
        // Turned off: none, so the machine removes the ones it installed for this computer.
        const plugins = waiting ? undefined : choice?.sharing.plugins === false ? NO_PLUGINS : this.deps.options.machinePlugins?.();
        // Its browser asks about sites and keeps sign-ins as the one here does.
        const browser = waiting ? undefined : this.deps.options.machineBrowser?.();
        places ??= await this.deps.options.memberPlaces?.() ?? null;
        const placesHere = waiting ? null : places;
        // What the server keeps while the document names it: the agent setup,
        // the program the machine is to run, and the one it confirmed last,
        // which its watchdog installs again when its own copy is gone (2.7).
        const required = [...agentSetupBodies(maintenance.agentSetup), ...(maintenance.runtime ? [maintenance.runtime.archive.blobHash] : [])];
        const confirmed = (this.link.machineConnections.machineRecord(record.id) ?? record).lastReport?.program?.confirmed?.archive?.blobHash;
        let kept = confirmed && !required.includes(confirmed) && !this.goneRuntimes.has(confirmed) ? [confirmed] : [];
        const digestOf = (bodies: string[]): string => createHash("sha256")
          .update(JSON.stringify([machineSettingsKey(snapshot), projects, plugins ?? null, placesHere, browser ?? null, maintenance, machineKey, pairing.hubUrl, pairing.rendezvousId, bodies])).digest("hex");
        if (this.publishedSettings.get(record.id) !== digestOf(kept)) {
          const document: MachineSettingsDocument = { version: 1, settings: snapshot, projects, ...(plugins ? { plugins } : {}), ...(placesHere ? { places: placesHere } : {}), ...(browser ? { browser } : {}), maintenance };
          const sealed = await sealChannelPayload(document, deriveMachineChannelKey(identity, machineKey, pairing.rendezvousId));
          for (;;) {
            const error = await publish(record.id, sealed, [...required, ...kept]).then(() => undefined, (failure: unknown) => failure);
            if (error === undefined) break;
            const missing = error instanceof HubHttpError && error.status === 409 && Array.isArray(error.detail.missing)
              ? error.detail.missing.filter((hash): hash is string => typeof hash === "string") : undefined;
            // An old release the server swept is gone for good: named no more.
            if (kept.length && missing?.length && missing.every((hash) => kept.includes(hash))) {
              for (const hash of missing) this.goneRuntimes.add(hash);
              kept = [];
              continue;
            }
            if (missing) await this.deps.options.agentSetupBodiesMissing?.(missing);
            throw error;
          }
          this.publishedSettings.set(record.id, digestOf(kept));
          void this.deps.debugLogs.write("machine-link.settings.published", { machineId: record.id, bytes: sealed.length });
        }
        await this.publishMove(this.link.machineConnections.machineRecord(record.id) ?? record, snapshot, maintenance, identity, machineKey, pairing.rendezvousId);
      } catch (error) {
        failures.push(`${record.name}: ${errorMessage(error)}`);
      }
    }
    if (failures.length) throw new Error(`Settings could not be published for ${failures.join("; ")}`);
  }

  /**
   * Its owner's server moved and the machine is still on the one before
   * (agreement «единый механизм…», 2.2): its document there names the new
   * one, and nothing else it would apply. Only a program that follows its
   * server is told; another one is set up again.
   */
  private async publishMove(record: MachineRecord, snapshot: MachineSettingsSnapshot, maintenance: MachineMaintenanceDocument,
    identity: DeviceIdentityRecord, machineKey: string, rendezvousId: string): Promise<void> {
    const from = record.serverMove?.from;
    const publish = this.deps.options.publishSettingsOn;
    if (!from?.url || !publish || !maintenance.server || record.lastHello?.maintenance?.followsServer !== true) return;
    if (sameHubUrl(from.url, maintenance.server.url)) return;
    const digest = createHash("sha256").update(JSON.stringify([from, maintenance.server, machineKey, rendezvousId])).digest("hex");
    if (this.publishedSettings.get(`${record.id}@move`) === digest) return;
    const document: MachineSettingsDocument = { version: 1, settings: snapshot, projects: {}, maintenance: { server: maintenance.server } };
    await publish(from, record.id, await sealChannelPayload(document, deriveMachineChannelKey(identity, machineKey, rendezvousId)));
    this.publishedSettings.set(`${record.id}@move`, digest);
    void this.deps.debugLogs.write("machine-link.server-move.published", { machineId: record.id, from: from.url });
  }

  // --- the room -------------------------------------------------------------

  /** Saves the machine's record (its greeting, its identity) while it is
   *  still one of this computer's machines: a message handled as it was being
   *  removed does not bring it back. */
  persistRecord(connection: MachineConnection, required = false, options: { serverMoveDone?: boolean } = {}): Promise<void> {
    const record = connection.record;
    const write = connection.persist
      .then(() => this.deps.settings.updateMachine(record, options))
      .then((saved) => { if (!saved) throw new Error("The machine was removed."); });
    connection.persist = write.catch((error: unknown) => {
      void this.deps.debugLogs.write("machine-link.record.save-error", { machineId: record.id, message: errorMessage(error) });
    });
    return required ? write : connection.persist;
  }
}
