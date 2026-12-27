import type { MachineRecord, MachineServerAddress } from "../../../../shared/machineLink";
import type { MachineInstallRecord } from "../../../../shared/machineInstall";
import type { MobilePairingPackage } from "../../../../shared/mobilePairing";
import { assertRecoverableMachineEnrollment } from "../../../../shared/machineEnrollmentRecovery";
import { isDeepStrictEqual } from "node:util";
import { sameHubUrl } from "../../../../shared/machineJoin";
import type { SettingsModules } from "../modules";
import type { StoredSettings } from "../types";
import { SHARE_NOTHING, isMachineSharing, pickSharing, type MachineSharing, type MachineSharingState } from "../../../../shared/machineSharing";

/** The machines added to this computer and what is installed on them. */
export class MachineRegistry {
  private enrollmentRecovery: Promise<unknown> = Promise.resolve();

  constructor(private readonly settings: Pick<SettingsModules, "machineSnapshot" | "secrets" | "settingsStore">) {}

  // Machines transport: enrolled machines and their sealed pairing packages.
  async listMachines(): Promise<MachineRecord[]> {
    const stored = await this.settings.settingsStore.readStored();
    return (stored.machines ?? []).map((machine) => ({ ...machine }));
  }

  async saveMachine(record: MachineRecord, pairing?: MobilePairingPackage): Promise<MachineRecord[]> {
    const stored = await this.settings.settingsStore.readStored();
    const machines = (stored.machines ?? []).filter((machine) => machine.id !== record.id);
    const added = machines.length === (stored.machines ?? []).length;
    machines.push({ ...record });
    stored.machines = machines;
    // A machine that joins by a link gets nothing from this computer until
    // its owner chose what it gets, at its first connection.
    if (added && record.joinedByLink && !stored.machineSharing?.[record.id]) {
      stored.machineSharing = { ...stored.machineSharing, [record.id]: { pending: true } };
    }
    if (pairing) {
      const pairings = this.settings.machineSnapshot.readMachinePairings(stored);
      pairings[record.pairingKey] = pairing;
      stored.encryptedMachinePairings = this.settings.secrets.sealJson(JSON.stringify(pairings));
    }
    await this.settings.settingsStore.writeStored(stored);
    return machines.map((machine) => ({ ...machine }));
  }

  /** Saves what a connected machine said about itself, only while it is
   *  still one of this computer's machines: a message handled as it was being
   *  removed must not bring it back, and with it its place on the server's
   *  roster. False when it is gone. */
  /** `serverMoveDone`: it greeted on the server this computer uses, so its
   *  move there ends in this same write. */
  async updateMachine(record: MachineRecord, options: { serverMoveDone?: boolean } = {}): Promise<boolean> {
    const stored = await this.settings.settingsStore.readStored();
    // Checked and changed with no wait between them, so a removal cannot
    // slip in after the check.
    const current = (stored.machines ?? []).find((machine) => machine.id === record.id);
    if (!current) return false;
    // A move to its owner's new server is only this registry's to start and
    // end: a record written from an older copy keeps it.
    const { serverMove: _ignored, ...rest } = record;
    const move = options.serverMoveDone ? undefined : current.serverMove;
    stored.machines = [...(stored.machines ?? []).filter((machine) => machine.id !== record.id), { ...rest, ...(move ? { serverMove: move } : {}) }];
    await this.settings.settingsStore.writeStored(stored);
    return true;
  }

  restoreMachineEnrollment(id: string, requested: MobilePairingPackage, installed: MobilePairingPackage, installedMachineId = id): Promise<MachineRecord> {
    const expected = structuredClone(requested), existing = structuredClone(installed);
    const task = this.enrollmentRecovery.then(() => this.commitMachineEnrollment(id, expected, existing, installedMachineId));
    this.enrollmentRecovery = task.catch(() => undefined);
    return task;
  }

  private async commitMachineEnrollment(id: string, requested: MobilePairingPackage, installed: MobilePairingPackage, installedMachineId: string): Promise<MachineRecord> {
    assertRecoverableMachineEnrollment(requested, installed);
    if (!installedMachineId.trim() || installedMachineId.length > 256) throw new Error("The saved machine identity is invalid.");
    const stored = await this.settings.settingsStore.readStored();
    if (this.settings.settingsStore.readError) throw new Error("Settings could not be read; the saved connection was left untouched.");
    const record = stored.machines?.find(machine => machine.id === id);
    const pairings = this.settings.machineSnapshot.readMachinePairings(stored);
    if (!record) {
      const restored = stored.machines?.find(machine => machine.id === installedMachineId);
      if (restored?.pairingKey === installed.rendezvousId && isDeepStrictEqual(pairings[restored.pairingKey], installed)) return { ...restored };
      throw new Error("Machine not found.");
    }
    if (record.id === installedMachineId && record.pairingKey === installed.rendezvousId && isDeepStrictEqual(pairings[record.pairingKey], installed)) return { ...record };
    if (record.lastHello?.activeRunIds?.length) {
      throw new Error("The machine has pending actions. Finish them before restoring its connection.");
    }
    if (record.pairingKey !== requested.rendezvousId || !isDeepStrictEqual(pairings[record.pairingKey], requested)) {
      throw new Error("The machine connection changed during setup. Try again.");
    }
    if (installedMachineId !== id && (record.deviceId || stored.machines?.some(machine => machine.id === installedMachineId))) {
      throw new Error("A connected machine identity cannot be replaced. The saved connection was kept.");
    }
    if (stored.machines?.some(machine => machine.id !== id && machine.pairingKey === installed.rendezvousId)) {
      throw new Error("This installation is already connected as another machine on this desktop.");
    }
    const restored = { ...record, id: installedMachineId, pairingKey: installed.rendezvousId };
    pairings[installed.rendezvousId] = installed;
    // Commit the route and its sealed capability together, before reconnecting.
    // Do not mutate readStored's object: a failed write must retain the old route.
    await this.settings.settingsStore.writeStored({ ...stored,
      machines: stored.machines!.map(machine => machine.id === id ? restored : machine),
      machineInstalls: stored.machineInstalls?.map(install => install.machineId === id ? { ...install, machineId: installedMachineId,
        lastOperation: install.lastOperation ? { ...install.lastOperation, machineId: installedMachineId } : undefined } : install),
      ...(stored.machineSharing?.[id] && installedMachineId !== id ? { machineSharing: renameKey(stored.machineSharing, id, installedMachineId) } : {}),
      ...(stored.machineProjects?.[id] && installedMachineId !== id ? { machineProjects: renameKey(stored.machineProjects, id, installedMachineId) } : {}),
      encryptedMachinePairings: this.settings.secrets.sealJson(JSON.stringify(pairings))
    }, true);
    return restored;
  }

  /**
   * Its owner's server moved (agreement «единый механизм…», 2.2): the
   * machine's pairing names the new server, so this computer meets it there,
   * and the record keeps the server it is on until it greets on the new one.
   * Nothing changes for a machine already there.
   */
  async moveMachineServer(id: string, to: MachineServerAddress, since: string): Promise<MachineRecord | undefined> {
    const stored = await this.settings.settingsStore.readStored();
    if (this.settings.settingsStore.readError) throw new Error("Settings could not be read; nothing was changed.");
    const record = stored.machines?.find((machine) => machine.id === id);
    const pairings = this.settings.machineSnapshot.readMachinePairings(stored);
    const pairing = record ? pairings[record.pairingKey] : undefined;
    if (!record || !pairing) return undefined;
    if (sameHubUrl(pairing.hubUrl ?? "", to.url)) return { ...record };
    const moved: MachineRecord = {
      ...record,
      serverMove: record.serverMove ?? { from: { url: pairing.hubUrl ?? "", hubId: pairing.hubId ?? "", hubKey: pairing.hubKey ?? "" }, since }
    };
    pairings[record.pairingKey] = { ...pairing, hubUrl: to.url, hubId: to.hubId, hubKey: to.hubKey };
    await this.settings.settingsStore.writeStored({ ...stored,
      machines: stored.machines!.map((machine) => machine.id === id ? moved : machine),
      encryptedMachinePairings: this.settings.secrets.sealJson(JSON.stringify(pairings))
    }, true);
    return moved;
  }

  async removeMachine(id: string): Promise<MachineRecord[]> {
    const stored = await this.settings.settingsStore.readStored();
    const removed = (stored.machines ?? []).find((machine) => machine.id === id);
    stored.machines = (stored.machines ?? []).filter((machine) => machine.id !== id);
    // A removed machine must not leave this desktop's way into it behind.
    const installs = (stored.machineInstalls ?? []).filter((record) => record.machineId !== id);
    stored.machineInstalls = installs.length ? installs : undefined;
    if (stored.machineProjects?.[id]) stored.machineProjects = withoutKey(stored.machineProjects, id);
    if (stored.machineSharing?.[id]) stored.machineSharing = withoutKey(stored.machineSharing, id);
    if (removed) {
      const pairings = this.settings.machineSnapshot.readMachinePairings(stored);
      delete pairings[removed.pairingKey];
      stored.encryptedMachinePairings = this.settings.secrets.sealJson(JSON.stringify(pairings));
    }
    await this.settings.settingsStore.writeStored(stored);
    return (stored.machines ?? []).map((machine) => ({ ...machine }));
  }

  /** Machine install records (machines transport, install/upgrade). Kept next
   *  to the machine records but deliberately outside the settings snapshot a
   *  machine receives. */
  async listMachineInstalls(): Promise<MachineInstallRecord[]> {
    const stored = await this.settings.settingsStore.readStored();
    return (stored.machineInstalls ?? []).map((record) => ({ ...record }));
  }

  async getMachineInstall(machineId: string): Promise<MachineInstallRecord | undefined> {
    const stored = await this.settings.settingsStore.readStored();
    const found = (stored.machineInstalls ?? []).find((record) => record.machineId === machineId);
    return found ? { ...found } : undefined;
  }

  async saveMachineInstall(record: MachineInstallRecord): Promise<void> {
    const stored = await this.settings.settingsStore.readStored();
    const records = (stored.machineInstalls ?? []).filter((entry) => entry.machineId !== record.machineId);
    records.push({ ...record });
    stored.machineInstalls = records;
    await this.settings.settingsStore.writeStored(stored);
  }

  /** The project copies of machines without an install record. */
  async listMachineProjects(): Promise<Record<string, Record<string, string>>> {
    const stored = await this.settings.settingsStore.readStored();
    return Object.fromEntries(Object.entries(stored.machineProjects ?? {}).map(([id, projects]) => [id, { ...projects }]));
  }

  async saveMachineProjects(machineId: string, projects: Record<string, string>): Promise<void> {
    const stored = await this.settings.settingsStore.readStored();
    stored.machineProjects = Object.keys(projects).length
      ? { ...stored.machineProjects, [machineId]: { ...projects } } : withoutKey(stored.machineProjects ?? {}, machineId);
    await this.settings.settingsStore.writeStored(stored);
  }

  /** What the machine's members get from this computer; none chosen yet
   *  (a machine from before the choice) is undefined. */
  async getMachineSharing(machineId: string): Promise<MachineSharingState | undefined> {
    const stored = await this.settings.settingsStore.readStored();
    const found = stored.machineSharing?.[machineId];
    if (!found) return undefined;
    if (!isMachineSharing(found)) return { sharing: { ...SHARE_NOTHING } };
    const { chosenAt, projectsToCopy } = found as { chosenAt?: string; projectsToCopy?: string[] };
    return { sharing: pickSharing(found), chosenAt: chosenAt ?? "", ...(projectsToCopy?.length ? { projectsToCopy: [...projectsToCopy] } : {}) };
  }

  /** Saves the choice for a machine that is still one of this computer's.
   *  `projectsToCopy` comes with the first choice; a later change of the
   *  switches keeps what is still to be copied. */
  async saveMachineSharing(machineId: string, sharing: MachineSharing, projectsToCopy?: readonly string[]): Promise<MachineSharingState> {
    const stored = await this.settings.settingsStore.readStored();
    if (!(stored.machines ?? []).some((machine) => machine.id === machineId)) throw new Error("Machine not found.");
    const chosen = pickSharing(sharing), chosenAt = new Date().toISOString();
    const left = projectsToCopy ?? projectsLeft(stored.machineSharing?.[machineId]);
    const entry = { ...chosen, chosenAt, ...(left.length ? { projectsToCopy: [...left] } : {}) };
    stored.machineSharing = { ...stored.machineSharing, [machineId]: entry };
    await this.settings.settingsStore.writeStored(stored);
    return { sharing: chosen, chosenAt, ...(entry.projectsToCopy ? { projectsToCopy: entry.projectsToCopy } : {}) };
  }

  /** These chosen projects are on the machine, or wait for their first chat
   *  there: a setup that goes on after a restart leaves them out. */
  async settleProjectCopies(machineId: string, projects: readonly string[]): Promise<void> {
    const stored = await this.settings.settingsStore.readStored();
    const entry = stored.machineSharing?.[machineId];
    const before = projectsLeft(entry), left = before.filter((project) => !projects.includes(project));
    if (!entry || left.length === before.length) return;
    const { projectsToCopy: _settled, ...choice } = entry as typeof entry & { projectsToCopy?: string[] };
    stored.machineSharing = { ...stored.machineSharing, [machineId]: { ...choice, ...(left.length ? { projectsToCopy: left } : {}) } };
    await this.settings.settingsStore.writeStored(stored);
  }

  async removeMachineInstall(machineId: string): Promise<void> {
    const stored = await this.settings.settingsStore.readStored();
    const records = (stored.machineInstalls ?? []).filter((entry) => entry.machineId !== machineId);
    stored.machineInstalls = records.length ? records : undefined;
    await this.settings.settingsStore.writeStored(stored);
  }
}

function projectsLeft(entry: NonNullable<StoredSettings["machineSharing"]>[string] | undefined): string[] {
  return entry && "projectsToCopy" in entry ? entry.projectsToCopy ?? [] : [];
}

/** The record without one key; undefined once nothing is left in it. */
function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> | undefined {
  const { [key]: _gone, ...rest } = record;
  return Object.keys(rest).length ? rest : undefined;
}

function renameKey<T>(record: Record<string, T>, from: string, to: string): Record<string, T> {
  const { [from]: value, ...rest } = record;
  return value === undefined ? record : { ...rest, [to]: value };
}
