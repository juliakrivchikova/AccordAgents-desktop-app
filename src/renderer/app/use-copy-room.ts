import { useEffect, useState } from "react";
import type { MachineCopyRoom } from "../../shared/machineSharing";
import { formatBytes } from "../components/settings/use-aws-disk";
import { type AppText, appSentence } from "../lib/i18n";

/** What the chosen projects need on the machine and what it has free,
 *  measured again whenever the choice changes (the User, 2026-12-20); the
 *  sizes measured stay while the next measure runs. */
export function useCopyRoom(machineId: string | undefined, projects: readonly string[]): { room?: MachineCopyRoom; sizes: Record<string, number>; measuring: boolean } {
  const key = machineId && projects.length ? `${machineId}\n${projects.join("\n")}` : "";
  const [read, setRead] = useState<{ key: string; room?: MachineCopyRoom }>();
  const [sizes, setSizes] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!key || !machineId) return undefined;
    let cancelled = false;
    void window.consensus.measureMachineCopyRoom(machineId, [...projects])
      .then((room) => { if (!cancelled) { setRead({ key, room }); setSizes((known) => ({ ...known, ...room.sizes })); } }, () => { if (!cancelled) setRead({ key }); });
    return () => { cancelled = true; };
  }, [key]);
  return { room: read?.key === key ? read.room : undefined, sizes, measuring: Boolean(key) && read?.key !== key };
}

/** Whether the chosen projects fit, in words, and whether they do. */
export function roomLine(room: MachineCopyRoom): { text: AppText; fits: boolean } {
  const needed = `about ${formatBytes(room.neededBytes)}`;
  if (room.availableBytes === undefined) return { text: appSentence(`Needs ${needed} free on the machine while copying.`), fits: true };
  const free = formatBytes(room.availableBytes);
  return room.neededBytes > room.availableBytes
    ? { text: appSentence(`Not enough room on the machine: these need ${needed} while copying and it has ${free} free. Remove a project to go on.`), fits: false }
    : { text: appSentence(`Needs ${needed} free on the machine while copying · ${free} free there.`), fits: true };
}
