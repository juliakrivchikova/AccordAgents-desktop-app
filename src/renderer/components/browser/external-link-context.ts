import { createContext } from "react";

/** Opens a web link of the chat where the User keeps them: the built-in
 *  browser or the default one; `outside` is always the default one. */
export type OpenExternalLink = (url: string, options?: { outside?: boolean }) => void;

export const openInDefaultBrowser: OpenExternalLink = (url) => {
  void window.consensus.openExternal(url).catch((error) => console.error("Failed to open external link.", error));
};

export const ExternalLinkContext = createContext<OpenExternalLink>(openInDefaultBrowser);
