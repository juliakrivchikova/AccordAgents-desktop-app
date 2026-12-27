import { useState, type ReactNode } from "react";
import { Layer } from "../app/layer";
import { useNav } from "../app/nav";
import type { LayerName } from "../app/places";
import { useStore } from "../data/store";

interface MessageLayerProps {
  name: LayerName;
  /** What `nav.show({ name, id })` names: one of many messages, or a picture in one. */
  id: string;
  children: ReactNode;
}

/** What one message opens over the screen. Only that message has the layer, from the first time it is opened. */
export const MessageLayer = ({ name, id, children }: MessageLayerProps): JSX.Element | null => {
  const isOpen = useStore(useNav().where, ({ layers }) => layers.some((layer) => layer.name === name && layer.id === id));
  const [wasOpened, setOpened] = useState(false);
  if (isOpen && !wasOpened) setOpened(true);
  return wasOpened ? <Layer name={name}>{(layer) => layer.id === id && children}</Layer> : null;
};
