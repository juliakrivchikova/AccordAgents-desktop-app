import { createContext, useContext } from "react";
import type { Phone } from "../data/phone";
import type { Nav } from "./history";

const missing = (what: string): never => {
  throw new Error(`${what} is read outside the app.`);
};

export const NavContext = createContext<Nav | undefined>(undefined);

/** How a screen goes somewhere, opens a layer over itself and goes back. */
export const useNav = (): Nav => useContext(NavContext) ?? missing("The way through the app");

/** Undefined until this phone is paired. */
export const PhoneContext = createContext<Phone | undefined>(undefined);

/** The data, for every screen of a paired phone. */
export const usePhone = (): Phone => useContext(PhoneContext) ?? missing("The paired phone");

export interface ScreenPosition {
  /** It is the top place: what is opened now lies over it. */
  top: boolean;
  /** It stands at the root: no Back, and the bar. */
  root: boolean;
  /** Said by what lies over the screen for as long as it does; returns how to say that it is gone. */
  cover: () => () => void;
}

export const ScreenContext = createContext<ScreenPosition>({ top: true, root: true, cover: () => () => undefined });
