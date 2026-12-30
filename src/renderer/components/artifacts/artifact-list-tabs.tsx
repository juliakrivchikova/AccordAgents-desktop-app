import { useTabSlide } from "@/components/ui/use-tab-slide";
import { t, useLocale } from "@/renderer/lib/i18n";

export type ArtifactListStatus = "active" | "archived";

export function ArtifactListTabs(props: {
  status: ArtifactListStatus;
  activeCount: number;
  archivedCount: number;
  onChange: (status: ArtifactListStatus) => void;
}): JSX.Element {
  useLocale();
  const track = useTabSlide<HTMLDivElement>(props.status);
  return (
    <div ref={track} className="artifact-list-tabs" role="tablist" aria-label={t("Artifact status")}>
      <button
        type="button"
        className={`artifact-list-tab${props.status === "active" ? " is-active" : ""}`}
        role="tab"
        aria-selected={props.status === "active"}
        onClick={() => props.onChange("active")}
      >
        {t("Active")} <span>{props.activeCount}</span>
      </button>
      <button
        type="button"
        className={`artifact-list-tab${props.status === "archived" ? " is-active" : ""}`}
        role="tab"
        aria-selected={props.status === "archived"}
        onClick={() => props.onChange("archived")}
      >
        {t("Archived")} <span>{props.archivedCount}</span>
      </button>
    </div>
  );
}
