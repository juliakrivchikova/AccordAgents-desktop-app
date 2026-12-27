import { createContext } from "react";

/** Opens a web link of the chat where the User keeps them, or `where` it is
 *  named: the default browser, or the chat's own one in the side panel.
 *  `machineId`: whose member wrote it. */
export type OpenExternalLink = (url: string, where?: "outside" | "panel", machineId?: string) => void;

export const openInDefaultBrowser: OpenExternalLink = (url) => {
  void window.consensus.openExternal(url).catch((error) => console.error("Failed to open external link.", error));
};

export const ExternalLinkContext = createContext<OpenExternalLink>(openInDefaultBrowser);
