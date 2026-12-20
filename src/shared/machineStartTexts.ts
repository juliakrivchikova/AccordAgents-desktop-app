/**
 * What the owner of a virtual machine reads about its starts and copies:
 * the card above the composer, the notification on this computer and the
 * phone's push (mockups v16 D1–D3 and D9, approved by the User on
 * 2026-12-20). Impersonal, as every machine text (the User, 2026-12-19).
 * The phone app reads them through mobileSharedRules.ts.
 */

/** A machine's name in a title, so it does not read as a person's. */
export function quotedMachineName(name: string): string {
  return `“${name}”`;
}

export function machineStartTitle(name: string): string {
  return `Confirm the start of ${quotedMachineName(name)}?`;
}

/** The phone's card says only this (D4); the computer's adds when a start is expected. */
export const MACHINE_START_SHORT = "The disk opens only after confirmation.";
export const MACHINE_START_EXPLAINED = `${MACHINE_START_SHORT} A start is expected after the Mac it runs on restarted, or after its size changed.`;
export const MACHINE_START_CONFIRM = "Confirm the start";
export const MACHINE_REMOVE_OPTION = "Remove machine…";
export const MACHINE_REMOVE_DETAIL = "Erases its disk. The server stops releasing its key.";
export const MACHINE_EVENT_GOT_IT = "Got it";

export function machineCopyTitle(name: string): string {
  return `A copy of ${quotedMachineName(name)} tried to start while the machine is running`;
}

export const MACHINE_COPY_EXPLAINED = "The server did not release its disk key. If nobody should be copying this machine, remove it: its disk is erased and no copy can open it again.";

/** The system notification: on this computer it names the app the start is
 *  confirmed in; the phone's push opens it. */
export function machineStartNotice(name: string, addressChanged: boolean, where: "computer" | "phone"): { title: string; body: string } {
  return {
    title: `${quotedMachineName(name)} is waiting for start confirmation`,
    body: `Remote VM. Start to be confirmed${where === "computer" ? " in AccordAgents" : ""}.${addressChanged ? " Requested from a new network." : ""}`
  };
}

export function machineCopyNotice(name: string): { title: string; body: string } {
  return { title: machineCopyTitle(name), body: "Remote VM. The server did not release its disk key." };
}

/** "09:41" in the reader's time. */
export function machineClock(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** "today at 08:12", "yesterday at 08:12" or "12 Dec at 08:12". */
export function machineWhen(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  const date = days === 0 ? "today" : days === 1 ? "yesterday" : at.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return `${date} at ${machineClock(iso)}`;
}

/** The card's lines under its title (D1): where the start came from, a new
 *  network (said in bold) and the address the last start came from, when
 *  the machine last read the server, and why a start waits. */
export function machineStartFacts(request: { requestedAt: string; address: string; addressChanged: boolean; lastAddress?: string; lastSeenAt?: string }, now?: Date): {
  requested: string; newNetwork?: string; lastSeen?: string; explained: string;
} {
  return {
    requested: `Requested at ${machineClock(request.requestedAt)} from ${request.address}`,
    ...(request.addressChanged ? { newNetwork: request.lastAddress ? `(last time ${request.lastAddress})` : "" } : {}),
    ...(request.lastSeenAt ? { lastSeen: `Last connected to the server ${machineWhen(request.lastSeenAt, now)}` } : {}),
    explained: MACHINE_START_EXPLAINED
  };
}

export function machineRemoveTitle(name: string): string {
  return `Remove ${quotedMachineName(name)}?`;
}

/** What Remove does (D6–D8): an encrypted VM erases its disk itself when it
 *  is connected, and its server no longer releases its key either way. A VM
 *  without that disk stays where it runs. */
export function machineRemoveDescription(encrypted: boolean, online: boolean): string {
  if (!encrypted) return "It disconnects from the server, and members no longer run on it. The VM stays where it runs.";
  const after = "The server will no longer release this machine’s disk key, so its disk cannot be opened again. Chats stay on the server.";
  return online ? `The VM erases its disk and shuts down. ${after}` : `The VM is not connected now, so it cannot erase its disk itself. ${after}`;
}

export function machineRemoveRowDescription(encrypted: boolean): string {
  return encrypted ? "Erases the VM’s disk and disconnects it from the server." : "The VM stays where it runs. To connect it again, send a new link.";
}
