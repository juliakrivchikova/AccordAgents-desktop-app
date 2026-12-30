import { type AppText, appSentence } from "./i18n/appText";

/**
 * What the owner of a virtual machine reads about its starts: the
 * notification on this computer, and the phone's push and card (mockups v16
 * D1–D4). Impersonal, as every machine text (the User, 2026-12-19). A copy
 * that tries to start while its machine runs is refused, and nobody is told
 * (the User, 2026-12-20).
 */

/** A machine's name in a title, so it does not read as a person's. */
export const quotedMachineName = (name: string): string => `“${name}”`;
export const machineStartTitle = (name: string): string => `Confirm the start of ${quotedMachineName(name)}?`;

/** What the phone's card says of why a start waits (D4). */
export const MACHINE_START_SHORT = "The disk opens only after confirmation.";
export const MACHINE_START_CONFIRM = "Confirm the start";
export const MACHINE_REMOVE_OPTION = "Remove machine…";
export const MACHINE_REMOVE_DETAIL = "Erases its disk. The server stops releasing its key.";

/** The system notification: on this computer it names where the start is
 *  confirmed (a click opens it there); the phone's push opens its card. */
export function machineStartNotice(name: string, addressChanged: boolean, where: "computer" | "phone"): { title: AppText; body: AppText } {
  return {
    title: appSentence(`${quotedMachineName(name)} is waiting for start confirmation`),
    body: appSentence(`Remote VM. Start to be confirmed${where === "computer" ? " in Settings → Machines" : ""}.${addressChanged ? " Requested from a new network." : ""}`)
  };
}

/** "09:41" in the reader's time. */
export function machineClock(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** "today at 08:12", "yesterday at 08:12" or "12 Dec at 08:12". */
export function machineWhen(iso: string, now: Date = new Date()): AppText {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  const date = days === 0 ? "today" : days === 1 ? "yesterday" : at.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return appSentence(`${date} at ${machineClock(iso)}`);
}

/** The phone card's lines under its title (D4): where the start came from, a
 *  new network and the address the last start came from, and when the
 *  machine last read the server. */
export function machineStartFacts(request: { requestedAt: string; address: string; addressChanged: boolean; lastAddress?: string; lastSeenAt?: string }, now?: Date): {
  requested: string; newNetwork?: string; lastSeen?: string;
} {
  return {
    requested: `Requested at ${machineClock(request.requestedAt)} from ${request.address}`,
    ...(request.addressChanged ? { newNetwork: request.lastAddress ? `(last time ${request.lastAddress})` : "" } : {}),
    ...(request.lastSeenAt ? { lastSeen: `Last connected to the server ${machineWhen(request.lastSeenAt, now)}` } : {})
  };
}

export function machineRemoveTitle(name: string): AppText {
  return appSentence(`Remove ${quotedMachineName(name)}?`);
}

/** What Remove does (D6–D8): an encrypted VM erases its disk itself when it
 *  is connected, and its server no longer releases its key either way. A VM
 *  without that disk stays where it runs. */
export function machineRemoveDescription(encrypted: boolean, online: boolean): AppText {
  if (!encrypted) return "It disconnects from the server, and members no longer run on it. The VM stays where it runs.";
  const after = "The server will no longer release this machine’s disk key, so its disk cannot be opened again. Chats stay on the server.";
  return online ? `The VM erases its disk and shuts down. ${after}` : `The VM is not connected now, so it cannot erase its disk itself. ${after}`;
}

export function machineRemoveRowDescription(encrypted: boolean): AppText {
  return encrypted ? "Erases the VM’s disk and disconnects it from the server." : "The VM stays where it runs. To connect it again, send a new link.";
}
