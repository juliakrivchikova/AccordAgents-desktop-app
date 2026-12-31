import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { t, useLocale, type AppText, tMessage } from "@/renderer/lib/i18n";
import { AWS_DISK_JOURNAL_KEEP_BYTES, AWS_WORKER_ROOT_VOLUME_SIZE_GB_MAX } from "../../../shared/cloudRuns";
import type { AwsDiskCategory, AwsDiskCategoryId, AwsDiskCleanCategory } from "../../../shared/types";
import { AwsDialog, AwsWaiting } from "./aws-dialog";
import { AwsDiskBrowser, type AwsDiskBrowseStart } from "./aws-disk-browser";
import { Row } from "./aws-row";
import { AWS_DISK_LOW_BYTES, formatBytes, keptText, type AwsDiskControl } from "./use-aws-disk";
import { cleanError } from "./aws-shared";
import type { AwsWorkerControl } from "./use-aws-worker-control";
import { Spinner } from "@/components/ui/spinner";
import { Delayed } from "@/components/ui/delayed";
import { useMachineFiles } from "./machine-files-api";
import type { MachinePlace } from "./machine-sign-in-dialog";

interface CategoryText {
  label: AppText;
  tone: string;
  describe: (category: AwsDiskCategory, place: MachinePlace) => string;
  clean?: AwsDiskCleanCategory;
  browse?: AwsDiskBrowseStart;
  /** The clean-up dialog's description. */
  cleans?: (category: AwsDiskCategory) => string;
}

const JOURNAL_KEEP = formatBytes(AWS_DISK_JOURNAL_KEEP_BYTES);

const CATEGORY: Record<AwsDiskCategoryId, CategoryText> = {
  "system": { label: "Operating system and tools", tone: "is-c2", describe: () => t("Ubuntu, Node.js, git, Java and the rest the agents use") },
  "other-programs": { label: "Other computers' programs", tone: "is-c1",
    describe: (c) => (c.count ?? 0) === 1
      ? t("1 program, installed and managed from those computers")
      : t("{count} programs, installed and managed from those computers", { count: c.count ?? 0 }) },
  "cloud-runs": { label: "Cloud run working files", tone: "is-c3", browse: "@runs", describe: () => t("Mailboxes, run records and older project copies") },
  "agent-tools": { label: "Agent tools", tone: "is-c4", describe: () => t("Claude Code and Codex as the agents run them; old copies are removed by themselves") },
  "program-logs": { label: "Program logs", tone: "is-c5", clean: "program-logs",
    describe: (c) => c.cleanableBytes
      ? (c.files ?? 0) === 1
        ? t("1 day of logs. Clean up removes logs older than a day: {size}.", { size: formatBytes(c.cleanableBytes) })
        : t("{days} days of logs. Clean up removes logs older than a day: {size}.", { days: c.files ?? 0, size: formatBytes(c.cleanableBytes) })
      : (c.files ?? 0) === 1
        ? t("1 day of logs; nothing older than a day.")
        : t("{days} days of logs; nothing older than a day.", { days: c.files ?? 0 }),
    cleans: (c) => t("Removes the program's logs older than a day and frees {size}. Today's log stays.", { size: formatBytes(c.cleanableBytes ?? 0) }) },
  "project-copies": { label: "Project copies", tone: "is-c6",
    describe: (c) => c.projects?.length
      ? t("Copies of projects: {projects}. Added and deleted in Projects above.", { projects: c.projects.map((name) => name.replace(/-[0-9a-f]{10}$/, "")).join(", ") })
      : t("Copies of projects. Added and deleted in Projects above.") },
  "program-data": { label: "Program data and sign-ins", tone: "is-c10", describe: (_c, place) => t("Chats, settings and the agents' sign-ins on the {place}", { place: t(place) }) },
  "caches": { label: "Caches", tone: "is-c9", clean: "caches",
    describe: (c) => c.cleanableBytes ? t("npm, Electron and build caches. Clean up removes them: {size}.", { size: formatBytes(c.cleanableBytes) }) : t("npm, Electron and build caches"),
    cleans: (c) => t("Removes npm, Electron and build caches and frees {size}. They download again when needed.", { size: formatBytes(c.cleanableBytes ?? 0) }) },
  "program-versions": { label: "Old program versions", tone: "is-c7", clean: "program-versions",
    describe: (c) => {
      const count = c.count ?? 0;
      const inUse = c.inUse ?? 0;
      return c.cleanableBytes
        ? t("{count} kept, {inUse} in use. Clean up removes the {unused} not in use: {size}.", { count, inUse, unused: Math.max(0, count - inUse), size: formatBytes(c.cleanableBytes) })
        : t("{count} kept, {inUse} in use.", { count, inUse });
    },
    cleans: (c) => {
      const unused = Math.max(0, (c.count ?? 0) - (c.inUse ?? 0));
      return unused === 1
        ? t("Removes the 1 program version not in use and frees {size}. The running version stays.", { size: formatBytes(c.cleanableBytes ?? 0) })
        : t("Removes the {unused} program versions not in use and frees {size}. The running version stays.", { unused, size: formatBytes(c.cleanableBytes ?? 0) });
    } },
  "system-logs": { label: "System logs", tone: "is-c8", clean: "system-logs",
    describe: (c) => c.cleanableBytes
      ? t("Kept by Ubuntu. Clean up keeps the last {keep} and frees {size}.", { keep: JOURNAL_KEEP, size: formatBytes(c.cleanableBytes) })
      : t("Kept by Ubuntu, under {keep}", { keep: JOURNAL_KEEP }),
    cleans: (c) => t("Removes Ubuntu's older system logs and frees {size}. The last {keep} stay.", { size: formatBytes(c.cleanableBytes ?? 0), keep: JOURNAL_KEEP }) },
  "swap": { label: "Swap file", tone: "is-swap", describe: (_c, place) => t("Extra memory for the {place}'s RAM; the {place} needs it", { place: t(place) }) }
};

/** The AWS instance's Disk: the machine's disk, and growing it. */
export function AwsDiskSection(props: { control: AwsWorkerControl; disk: AwsDiskControl }): JSX.Element {
  useLocale();
  const c = props.control;
  const [growing, setGrowing] = useState(false);
  const size = c.actual?.rootVolumeSizeGb;
  return (
    <MachineDiskSection running={c.status?.state === "running"} disk={props.disk}>
      <div className="gen-card-divider" />
      <Row title={size ? t("Disk size {size} GiB", { size }) : t("Disk size")} testId="aws-disk-size"
        desc={t("Grows in place; everything on it stays. AWS cannot make it smaller again.")}
        error={c.feedback?.failed && c.feedback.action === "resize" ? t("The change failed: {reason}", { reason: c.feedback.message }) : undefined}
        action={c.actual ? { label: t("Grow disk…"), onClick: () => setGrowing(true), disabled: c.locked, testId: "aws-disk-grow" } : undefined} />
      <AwsGrowDialog open={growing} control={c} disk={props.disk} onClose={() => setGrowing(false)} />
    </MachineDiskSection>
  );
}

/**
 * What fills a machine's disk, measured on the machine: one bar, one row per
 * kind of thing with its own action (clean up or look inside) and all the
 * files; `children` close its card (the AWS instance's disk size).
 */
export function MachineDiskSection(props: { running: boolean; disk: AwsDiskControl; children?: ReactNode }): JSX.Element {
  useLocale();
  const { running, disk } = props;
  const place = useMachineFiles().place;
  const [browse, setBrowse] = useState<AwsDiskBrowseStart>();
  const [cleaning, setCleaning] = useState<AwsDiskCategory>();
  const report = disk.report;
  const categories = report ? [...report.categories].filter((item) => item.bytes > 0)
    .sort((a, b) => a.id === "swap" ? 1 : b.id === "swap" ? -1 : b.bytes - a.bytes) : [];
  const shown = categories.reduce((sum, item) => sum + item.bytes, 0);

  return (
    <section className="gen-section" data-testid="aws-disk">
      <div className="gen-section-head">
        <h2 className="gen-section-title">{t("Disk")}</h2>
        {running && report ? (
          <span className="gen-section-meta">
            {disk.measuring
              ? <AwsWaiting>{t("Measuring…")}</AwsWaiting>
              : t("{used} of {total} used · {free} free", { used: formatBytes(report.usedBytes), total: formatBytes(report.totalBytes), free: formatBytes(report.availableBytes) })}
          </span>
        ) : null}
      </div>
      <div className="gen-card">
        {!running ? (
          <Row title={t("Usage")} desc={t("Shown while the {place} runs.", { place: t(place) })} />
        ) : !report ? (
          <Row title={t("Usage")} desc={disk.error ? undefined : <AwsWaiting>{t("Measuring the disk… On a small {place} this takes about a minute.", { place: t(place) })}</AwsWaiting>} error={disk.error ? tMessage(disk.error) : undefined} />
        ) : (
          <>
            <div className="gen-row gen-row-stack">
              <div className="gen-aws-disk-bar" role="img" aria-label={t("{used} of {total} used", { used: formatBytes(report.usedBytes), total: formatBytes(report.totalBytes) })}>
                {categories.map((item) => (
                  <span key={item.id} className={CATEGORY[item.id].tone} style={{ flex: `${item.bytes} 1 0px` }} />
                ))}
                <span className="gen-aws-disk-free" style={{ flex: `${Math.max(0, report.totalBytes - shown)} 1 0px` }} />
              </div>
              {report.availableBytes < AWS_DISK_LOW_BYTES ? (
                <div className="gen-row-error" data-testid="aws-disk-low">
                  {t("Only {size} free. Below about 2 GB, updates and agents start to fail.", { size: formatBytes(report.availableBytes) })}
                </div>
              ) : null}
              {disk.error ? <div className="gen-row-error">{tMessage(disk.error)}</div> : null}
            </div>
            {categories.map((item) => {
              const text = CATEGORY[item.id];
              const action = text.clean && item.cleanableBytes ? { label: t("Clean up"), onClick: () => setCleaning(item), testId: `aws-disk-clean-${item.id}` }
                : text.browse ? { label: t("Browse…"), onClick: () => setBrowse(text.browse), testId: `aws-disk-browse-${item.id}` } : undefined;
              return (
                <Fragment key={item.id}>
                  <div className="gen-card-divider" />
                  <Row testId={`aws-disk-${item.id}`} title={<><span className={`gen-aws-swatch ${text.tone}`} aria-hidden />{t(text.label)} · {formatBytes(item.bytes)}</>}
                    desc={text.describe(item, place)} action={action} />
                </Fragment>
              );
            })}
            <div className="gen-card-divider" />
            <Row title={t("All files")} desc={t("Everything in the home folder on the {place}, largest first.", { place: t(place) })}
              action={{ label: t("Browse…"), onClick: () => setBrowse(""), testId: "aws-disk-browse-all" }} />
          </>
        )}
        {props.children}
      </div>
      <AwsDiskBrowser open={browse !== undefined} start={browse ?? ""} disk={disk} onClose={() => setBrowse(undefined)} />
      <AwsCleanDialog category={cleaning} disk={disk} onClose={() => setCleaning(undefined)} />
    </section>
  );
}

function AwsCleanDialog(props: { category?: AwsDiskCategory; disk: AwsDiskControl; onClose: () => void }): JSX.Element {
  useLocale();
  const place = useMachineFiles().place;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const category = props.category;
  const text = category ? CATEGORY[category.id] : undefined;
  useEffect(() => { setError(undefined); }, [category?.id]);
  const confirm = async (): Promise<void> => {
    if (!text?.clean) return;
    setPending(true);
    setError(undefined);
    try {
      const result = await props.disk.clean(text.clean);
      const kept = keptText(result.failed);
      if (kept) setError(kept);
      else props.onClose();
    } catch (cause) {
      setError(cleanError(cause));
    } finally {
      setPending(false);
    }
  };
  return (
    <AwsDialog
      open={Boolean(category)}
      title={text ? t("Clean up {what}?", { what: t(text.label).toLowerCase() }) : ""}
      testId="aws-disk-clean-dialog"
      busy={pending}
      onClose={props.onClose}
      description={category && text?.cleans ? `${text.cleans(category)} ${t("The {place} has no trash, so this cannot be undone.", { place: t(place) })}` : ""}
      actions={<>
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={props.onClose}>{t("Cancel")}</Button>
        <Button type="button" size="sm" data-testid="aws-disk-clean-confirm" disabled={pending} onClick={() => void confirm()}>
          {pending ? <Delayed><Spinner size={14} /></Delayed> : null}
          {pending ? t("Cleaning up…") : t("Clean up {size}", { size: formatBytes(category?.cleanableBytes ?? 0) })}
        </Button>
      </>}
    >
      {error ? <div className="gen-row-error" role="alert">{tMessage(error)}</div> : null}
    </AwsDialog>
  );
}

function AwsGrowDialog(props: { open: boolean; control: AwsWorkerControl; disk: AwsDiskControl; onClose: () => void }): JSX.Element {
  useLocale();
  const c = props.control;
  const current = c.actual?.rootVolumeSizeGb ?? 0;
  const [value, setValue] = useState("");
  useEffect(() => { if (props.open) setValue(String(Math.min(AWS_WORKER_ROOT_VOLUME_SIZE_GB_MAX, Math.max(current + 1, Math.ceil(current * 1.5))))); }, [props.open, current]);
  const size = Number(value);
  const valid = Number.isInteger(size) && size > current && size <= AWS_WORKER_ROOT_VOLUME_SIZE_GB_MAX;
  const stopped = c.status?.state !== "running";
  return (
    <AwsDialog
      open={props.open}
      title={t("Grow the disk")}
      testId="aws-grow-dialog"
      onClose={props.onClose}
      description={stopped
        ? t("The disk grows in place and everything on it stays. AWS cannot make it smaller again, and a larger disk costs more. The instance starts to finish growing it.")
        : t("The disk grows in place and everything on it stays. AWS cannot make it smaller again, and a larger disk costs more.")}
      actions={<>
        <Button type="button" variant="outline" size="sm" onClick={props.onClose}>{t("Cancel")}</Button>
        <Button type="button" size="sm" data-testid="aws-grow-apply" disabled={!valid || c.locked}
          onClick={() => { props.onClose(); void c.growDisk(size).then((grown) => { if (grown) void props.disk.measure(true); }); }}>
          {valid ? t("Grow to {size} GiB", { size }) : t("Grow")}
        </Button>
      </>}
    >
      <label className="gen-aws-field">
        <span>{t("New size, GiB")}</span>
        <input className="gen-input gen-aws-narrow" type="number" inputMode="numeric" min={current + 1} max={AWS_WORKER_ROOT_VOLUME_SIZE_GB_MAX}
          aria-label={t("New disk size in GiB")} value={value} onChange={(event) => setValue(event.target.value)} />
        <span className={valid || !value ? "gen-aws-hint" : "gen-row-error"}>
          {valid || !value
            ? t("Now {current} GiB. Whole GiB, up to {max}.", { current, max: AWS_WORKER_ROOT_VOLUME_SIZE_GB_MAX })
            : size <= current
              ? t("AWS cannot make the disk smaller; choose more than {current} GiB.", { current })
              : t("Choose a whole number up to {max}.", { max: AWS_WORKER_ROOT_VOLUME_SIZE_GB_MAX })}
        </span>
      </label>
    </AwsDialog>
  );
}
