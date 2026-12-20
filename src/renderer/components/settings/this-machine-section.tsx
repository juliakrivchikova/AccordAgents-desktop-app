import { useEffect, useState, type ReactNode } from "react";
import type { ThisMachineInfo } from "../../../shared/types";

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
  return `${Math.round(bytes / GIB)} GB RAM`;
}

/** A disk as Finder says it, in decimal units: 494 GB, 1.8 TB. */
export function diskText(bytes: number): string {
  const gb = bytes / 1e9;
  if (gb < 1000) return `${Math.round(gb)} GB disk`;
  return `${Number((gb / 1000).toFixed(1))} TB disk`;
}

/** Machines → This machine: the computer the app runs on. */
export function ThisMachineSection(props: { info: ThisMachineInfo | null; children?: ReactNode }): JSX.Element {
  const info = props.info;
  return (
    <section className="gen-section" data-testid="this-machine">
      <div className="gen-section-head"><h2 className="gen-section-title">This machine</h2></div>
      <div className="gen-card">
        <div className="gen-aws-summary">
          <div className="gen-aws-summary-main">
            <strong className="gen-aws-state" data-testid="this-machine-model">{info ? info.model : "This computer"}</strong>
          </div>
          {info ? (
            <div className="gen-aws-specs" data-testid="this-machine-specs">
              {info.chip ? <span>{info.chip}</span> : null}
              <span>{memoryText(info.memoryBytes)}</span>
              <span>{info.cores} cores</span>
              <span>{diskText(info.diskBytes)}</span>
            </div>
          ) : null}
        </div>
        {props.children}
      </div>
    </section>
  );
}
