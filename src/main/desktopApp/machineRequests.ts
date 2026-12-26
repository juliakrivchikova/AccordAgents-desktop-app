import { createHash } from "node:crypto";
import type { MachineListResult, MachineTrustedDevicesResult } from "../../shared/machineLink";
import { isCloudCliKind } from "../../shared/cloudRunPreparation";
import type { MachineAccountSignInRequest } from "../../shared/types";
import type { DesktopApp } from "./desktopApp";

// A machine enrollment is durable: it is installed once on the machine and
// revoked by removing the machine, not by a clock.
export const MACHINE_ENROLLMENT_TTL_MINUTES = 60 * 24 * 365 * 10;

export function assertMachineId(value: unknown): string {
  const id = typeof value === "string" ? value.trim() : "";
  if (!id) {
    throw new Error("Machine id is required.");
  }
  return id;
}

export function accountSignInRequest(value: unknown): MachineAccountSignInRequest {
  const { machineId, provider, from } = (value ?? {}) as Partial<MachineAccountSignInRequest>;
  if (!isCloudCliKind(provider)) throw new Error("This agent cannot be signed in on a machine.");
  const email = from?.signedIn && typeof from.email === "string" ? from.email : undefined;
  return { machineId: assertMachineId(machineId), provider, from: { signedIn: from?.signedIn === true, ...(email ? { email } : {}) } };
}

/** What Settings shows: this desktop's own identity, so it can be added on
 *  another device, and the devices this one already trusts. */
export async function trustedDevicesResult(desktopApp: DesktopApp): Promise<MachineTrustedDevicesResult> {
  const identity = await desktopApp.deviceIdentityService.getOrCreateDeviceIdentity();
  return {
    thisDevice: {
      deviceId: identity.originId,
      publicKeyDerBase64: identity.publicKeyDerBase64,
      role: "desktop",
      name: "This computer",
      addedAt: identity.createdAt ?? new Date().toISOString()
    },
    devices: await desktopApp.settingsService.listTrustedDevices()
  };
}

export async function machineListResult(desktopApp: DesktopApp): Promise<MachineListResult> {
  return {
    machines: await desktopApp.settingsService.listMachines(),
    status: desktopApp.machineLinkService?.status() ?? []
  };
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
