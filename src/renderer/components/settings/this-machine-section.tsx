import { useEffect, useState, type ReactNode } from "react";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { ThisMachineInfo } from "../../../shared/types";
import { Summary } from "./aws-row";

// The last read, so coming back to Machines shows it at once; each visit asks
// again (the app keeps a full read, and retries one that failed in part).
let known: ThisMachineInfo | undefined;

/** Another app behind the same renderer (a test's bridge) reads it again. */
export function forgetThisMachine(): void {
  known = undefined;
}

/** This computer, or null when it could not be read (then nothing is hosted here). */
export function useThisMachine(): ThisMachineInfo | null | undefined {
  const [info, setInfo] = useState<ThisMachineInfo | null | undefined>(known);
  useEffect(() => {
    let cancelled = false;
    void window.consensus.getThisMachine().then((value) => {
      known = value;
      if (!cancelled) setInfo(value);
    }).catch(() => { if (!cancelled && !known) setInfo(null); });
    return () => { cancelled = true; };
  }, []);
  return info;
}

const GIB = 1024 ** 3;

/** Memory as macOS says it: 16 GB for 16 GiB. */
export function memoryText(bytes: number): string {
  return t("{size} GB RAM", { size: Math.round(bytes / GIB) });
}

/** A disk as Finder says it, in decimal units: 494 GB, 1.8 TB. */
export function diskText(bytes: number): string {
  const gb = bytes / 1e9;
  if (gb < 1000) return t("{size} GB disk", { size: Math.round(gb) });
  return t("{size} TB disk", { size: Number((gb / 1000).toFixed(1)) });
}

/** Machines → This machine: the computer the app runs on. */
export function ThisMachineSection(props: { info: ThisMachineInfo | null; children?: ReactNode }): JSX.Element {
  useLocale();
  const info = props.info;
  return (
    <section className="gen-section" data-testid="this-machine">
      <div className="gen-section-head"><h2 className="gen-section-title">{t("This machine")}</h2></div>
      <div className="gen-card">
        <Summary stateTestId="this-machine-model" state={info ? info.model : t("This computer")} specsTestId="this-machine-specs" specs={info ? <>
          {info.chip ? <span>{info.chip}</span> : null}
          <span>{memoryText(info.memoryBytes)}</span>
          <span>{t("{count} cores", { count: info.cores })}</span>
          <span>{diskText(info.diskBytes)}</span>
        </> : undefined} />
        {props.children}
      </div>
    </section>
  );
}
