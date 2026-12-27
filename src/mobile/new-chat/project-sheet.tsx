import { FolderIcon, ProhibitIcon } from "@phosphor-icons/react";
import { homeRelativePath } from "../../shared/newChat";
import { Layer } from "../app/layer";
import { useNav } from "../app/nav";
import { Row, Rows } from "../kit/row";
import { Sheet } from "../kit/sheet";

interface ProjectSheetProps {
  projects: ReadonlyArray<{ path: string; label: string }>;
  /** "" for none. */
  project: string;
  onPick: (project: string) => void;
}

/** The layer "project": the folder a new chat works in, or none. */
export const ProjectSheet = ({ projects, project, onPick }: ProjectSheetProps): JSX.Element => {
  const nav = useNav();
  const pick = (path: string) => (): void => {
    onPick(path);
    nav.close();
  };
  return (
    <Layer name="project">
      {() => (
        <Sheet title="Project">
          <Rows label="Project">
            {projects.map(({ path, label }) => (
              <Row key={path} start={<FolderIcon size={20} aria-hidden />} title={label} note={homeRelativePath(path)} selected={path === project} onClick={pick(path)} />
            ))}
            <Row start={<ProhibitIcon size={20} aria-hidden />} title="No project" note="The chat works without project files" selected={project === ""} onClick={pick("")} />
          </Rows>
        </Sheet>
      )}
    </Layer>
  );
};
