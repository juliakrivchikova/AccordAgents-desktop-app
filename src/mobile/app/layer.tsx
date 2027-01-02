import { useContext, useState, type ReactNode } from "react";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Overlay } from "../kit/overlay";
import { Sheet } from "../kit/sheet";
import { Empty } from "../kit/status";
import { Boundary } from "./boundary";
import { ScreenContext, useCoversInside, useNav } from "./nav";
import type { LayerName, OpenLayer } from "./places";

interface LayerProps {
  name: LayerName;
  /** Its <Sheet>, <Menu> or picture. `over`: what it opened over itself, a picker that takes its place until Back. */
  children: (layer: OpenLayer, over: OpenLayer | undefined) => ReactNode;
}

/**
 * What a screen opens over itself with `nav.show({ name })`. It is drawn only
 * while it is open, and for the moment in which it leaves.
 */
export const Layer = ({ name, children }: LayerProps): JSX.Element => {
  const nav = useNav();
  const screen = useContext(ScreenContext);
  const { top, cover } = screen;
  const { covered, inside } = useCoversInside(screen);
  const { layers, still } = useStore(nav.where);
  const open = top && layers.some((layer) => layer.name === name);
  // It leaves with what it showed last.
  const [shown, setShown] = useState<readonly OpenLayer[]>([]);
  if (open && shown !== layers) setShown(layers);
  // Opened again while it still leaves, it begins anew.
  const [opening, setOpening] = useState({ open, count: 0 });
  if (opening.open !== open) setOpening({ open, count: opening.count + Number(open) });
  const place = shown.findIndex((layer) => layer.name === name);
  const layer = shown[place];
  // A picture leaves the sheet it opened from where it stands; anything else takes its place.
  const over = shown.slice(place + 1).filter((other) => other.name !== "picture");
  return (
    <Overlay open={open} isUnder={covered} still={still} step={over.length} cover={cover} onClose={nav.close} onBack={nav.back}>
      <Boundary key={opening.count} fallback={(retry) => (
        <Sheet title="Something went wrong">
          <Empty title="This did not open" action={<Button onClick={retry}>Try again</Button>} />
        </Sheet>
      )}>
        {layer && <ScreenContext.Provider value={inside}><Drawn draw={() => children(layer, over.at(-1))} /></ScreenContext.Provider>}
      </Boundary>
    </Overlay>
  );
};

/** What `children` draws fails inside the boundary, not around it. */
const Drawn = ({ draw }: { draw: () => ReactNode }): JSX.Element => <>{draw()}</>;
