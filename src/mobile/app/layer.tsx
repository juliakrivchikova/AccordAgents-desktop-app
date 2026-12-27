import { useContext, useState, type ReactNode } from "react";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Overlay } from "../kit/overlay";
import { Sheet } from "../kit/sheet";
import { Empty } from "../kit/status";
import { Boundary } from "./boundary";
import { ScreenContext, useNav } from "./nav";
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
  const { top, cover } = useContext(ScreenContext);
  const { layers, still } = useStore(nav.where);
  const open = top && layers.some((layer) => layer.name === name);
  // It leaves with what it showed last.
  const [shown, setShown] = useState<readonly OpenLayer[]>([]);
  if (open && shown !== layers) setShown(layers);
  // Opened again while it still leaves, it begins anew.
  const [opening, setOpening] = useState({ open, count: 0 });
  if (opening.open !== open) setOpening({ open, count: opening.count + Number(open) });
  const own = shown.findIndex((layer) => layer.name === name);
  const layer = shown[own];
  const step = shown.length - own - 1;
  return (
    <Overlay open={open} still={still} step={step} cover={cover} onClose={nav.close} onBack={nav.back}>
      <Boundary key={opening.count} fallback={(retry) => (
        <Sheet title="Something went wrong">
          <Empty title="This did not open" action={<Button onClick={retry}>Try again</Button>} />
        </Sheet>
      )}>
        {layer && <Drawn draw={() => children(layer, step > 0 ? shown.at(-1) : undefined)} />}
      </Boundary>
    </Overlay>
  );
};

/** What `children` draws fails inside the boundary, not around it. */
const Drawn = ({ draw }: { draw: () => ReactNode }): JSX.Element => <>{draw()}</>;
