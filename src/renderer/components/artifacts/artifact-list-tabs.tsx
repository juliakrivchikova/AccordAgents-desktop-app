export type ArtifactListStatus = "active" | "archived";

export function ArtifactListTabs(props: {
  status: ArtifactListStatus;
  activeCount: number;
  archivedCount: number;
  onChange: (status: ArtifactListStatus) => void;
}): JSX.Element {
  return (
    <div className="artifact-list-tabs" role="tablist" aria-label="Artifact status">
      <button
        type="button"
        className={`artifact-list-tab${props.status === "active" ? " is-active" : ""}`}
        role="tab"
        aria-selected={props.status === "active"}
        onClick={() => props.onChange("active")}
      >
        Active <span>{props.activeCount}</span>
      </button>
      <button
        type="button"
        className={`artifact-list-tab${props.status === "archived" ? " is-active" : ""}`}
        role="tab"
        aria-selected={props.status === "archived"}
        onClick={() => props.onChange("archived")}
      >
        Archived <span>{props.archivedCount}</span>
      </button>
    </div>
  );
}
