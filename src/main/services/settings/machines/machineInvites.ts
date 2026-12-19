import { MACHINE_CLAIM_KEPT_MS, isMachineInviteId } from "../../../../shared/machineJoin";
import type { SettingsModules } from "../modules";

/** A Server link this desktop made, and what became of it. */
export interface StoredMachineInvite {
  inviteId: string;
  issuedAt: string;
  expiresAt: string;
  /** The key a machine confirms its own key with (derived from the link's
   *  secret), sealed with the system secret store; dropped once settled. */
  confirmKeySealed?: string;
  /** accepting: a machine record was chosen for the claim and is being made;
   *  the steps after it are repeated until the server has the answer. */
  state: "pending" | "accepting" | "accepted" | "refused";
  deviceId?: string;
  machineId?: string;
  settledAt?: string;
  /** An AWS instance's invite: where it runs (known once it is launched) and
   *  the challenge this computer issued last; nothing in it is secret. */
  aws?: AwsMachineInvite;
}

export interface AwsMachineInvite {
  region: string;
  challenge: string;
  instanceId?: string;
  accountId?: string;
  /** This computer's environment on an instance that already was a machine
   *  (machineEnvTags.ts): its tags are on the instance until they are taken
   *  off once the claim is settled or the invite lapsed. */
  envTags?: { key: string; state: "set" | "cleared" };
  /** The client token its instance was launched with: a launch whose
   *  answer was lost keeps its invite, and the instance is found by it. */
  launchToken?: string;
}

/** What a new invite is saved with: a link's confirmation key, or an AWS
 *  instance's region and first challenge. */
export type NewMachineInvite = { inviteId: string; issuedAt: string; expiresAt: string } & ({ confirmKey: Buffer } | { aws: AwsMachineInvite });

/** Settled links remembered (the newest). */
const MACHINE_INVITES_KEPT = 200;

export function isStoredMachineInvite(value: unknown): value is StoredMachineInvite {
  const invite = value as Partial<StoredMachineInvite> | undefined;
  return Boolean(invite) && isMachineInviteId(invite!.inviteId) && typeof invite!.issuedAt === "string" &&
    typeof invite!.expiresAt === "string" && ["pending", "accepting", "accepted", "refused"].includes(invite!.state as string) &&
    (invite!.confirmKeySealed === undefined || typeof invite!.confirmKeySealed === "string") &&
    (invite!.deviceId === undefined || typeof invite!.deviceId === "string") &&
    (invite!.machineId === undefined || typeof invite!.machineId === "string") &&
    (invite!.aws === undefined || (typeof invite!.aws.region === "string" && typeof invite!.aws.challenge === "string" &&
      (invite!.aws.instanceId === undefined || typeof invite!.aws.instanceId === "string") &&
      (invite!.aws.accountId === undefined || typeof invite!.aws.accountId === "string") &&
      (invite!.aws.launchToken === undefined || typeof invite!.aws.launchToken === "string") &&
      (invite!.aws.envTags === undefined || (/^[0-9a-f]{24}$/.test(String(invite!.aws.envTags.key)) &&
        (invite!.aws.envTags.state === "set" || invite!.aws.envTags.state === "cleared")))));
}

/** An open link is of use while a claim made before it lapsed may still wait
 *  on the server (which drops a claim nobody settled for a month); a settled
 *  one is kept among the newest. */
function keptMachineInvites(invites: StoredMachineInvite[], now: number): StoredMachineInvite[] {
  const open = invites.filter((invite) => (invite.state === "pending" || invite.state === "accepting") &&
    Date.parse(invite.expiresAt) + MACHINE_CLAIM_KEPT_MS > now);
  const settled = invites.filter((invite) => invite.state === "accepted" || invite.state === "refused").slice(-MACHINE_INVITES_KEPT);
  return [...settled, ...open];
}

/** Server links that let a machine join (shared/machineJoin.ts). */
export class MachineInvites {
  constructor(private readonly settings: Pick<SettingsModules, "settingsStore" | "trustedDevices" | "secrets">) {}

  /** A link made here, saved before the server hears of it: a claim the
   *  server then holds always finds its confirmation key here. */
  saveMachineInvite(invite: NewMachineInvite): Promise<void> {
    return this.change((invites) => [
      ...invites.filter((entry) => entry.inviteId !== invite.inviteId),
      { inviteId: invite.inviteId, issuedAt: invite.issuedAt, expiresAt: invite.expiresAt, state: "pending",
        ...("confirmKey" in invite
          ? { confirmKeySealed: this.settings.secrets.sealJson(invite.confirmKey.toString("base64url")) }
          : { aws: { ...invite.aws } }) }
    ]);
  }

  /** An AWS instance's invite learns its instance, or issues a new challenge
   *  (saved here before the server hears of it). */
  noteAwsMachineInvite(inviteId: string, change: Partial<AwsMachineInvite>): Promise<void> {
    return this.change((invites) => invites.map((invite) => (invite.inviteId === inviteId && invite.aws
      ? { ...invite, aws: { ...invite.aws, ...change } }
      : invite)));
  }

  /** A link the server never took (its registration failed): nothing can
   *  claim it, so it is not kept. Only an unclaimed one is dropped. */
  dropMachineInvite(inviteId: string): Promise<void> {
    return this.change((invites) => invites.filter((invite) => invite.inviteId !== inviteId || invite.state !== "pending" || Boolean(invite.deviceId)));
  }

  async listMachineInvites(): Promise<StoredMachineInvite[]> {
    const stored = await this.settings.settingsStore.readStored();
    if (this.settings.settingsStore.readError) throw new Error("Settings could not be read.");
    return (stored.machineInvites ?? []).map((invite) => ({ ...invite }));
  }

  machineInviteConfirmKey(invite: StoredMachineInvite): Buffer | undefined {
    if (!invite.confirmKeySealed) return undefined;
    return Buffer.from(this.settings.secrets.openJson(invite.confirmKeySealed), "base64url");
  }

  /** Moves a link on: `accepting` names the machine made for the claim, a
   *  settled one forgets its key. Refused when the record moved on otherwise
   *  meanwhile (another device's claim, or settled the other way). */
  advanceMachineInvite(inviteId: string, next: { state: "accepting" | "accepted" | "refused"; deviceId: string; machineId?: string }): Promise<StoredMachineInvite> {
    let result: StoredMachineInvite | undefined;
    return this.change((invites) => invites.map((invite) => {
      if (invite.inviteId !== inviteId) return invite;
      if (invite.deviceId && invite.deviceId !== next.deviceId) throw new Error("That Server link was claimed by another machine.");
      if (invite.state === "accepted" || invite.state === "refused") {
        if (invite.state !== next.state) throw new Error("That Server link was already settled.");
        result = invite;
        return invite;
      }
      const settled = next.state !== "accepting";
      const { confirmKeySealed, ...rest } = invite;
      result = {
        ...rest, ...(settled ? { settledAt: new Date().toISOString() } : { confirmKeySealed }), state: next.state, deviceId: next.deviceId,
        // The machine chosen first stays the claim's machine.
        ...(invite.machineId ?? next.machineId ? { machineId: invite.machineId ?? next.machineId } : {})
      };
      return result;
    })).then(() => {
      if (!result) throw new Error("That Server link is not known on this computer.");
      return result;
    });
  }

  private change(edit: (invites: StoredMachineInvite[]) => StoredMachineInvite[]): Promise<void> {
    return this.settings.trustedDevices.serializeDeviceTrust(async () => {
      const stored = await this.settings.settingsStore.readStored();
      if (this.settings.settingsStore.readError) throw new Error("Settings could not be read; nothing was changed.");
      stored.machineInvites = keptMachineInvites(edit(stored.machineInvites ?? []), Date.now());
      await this.settings.settingsStore.writeStored(stored, true);
    });
  }
}
