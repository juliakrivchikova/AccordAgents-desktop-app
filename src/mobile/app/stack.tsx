import { memo, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Empty } from "../kit/status";
import { Bar } from "./bar";
import { Boundary } from "./boundary";
import { PhoneContext, ScreenContext, useNav } from "./nav";
import { chatIdOf, placeKey, type Place } from "./places";
import { Body, Header } from "./screen";

export type ScreenOf = (place: Place) => JSX.Element;

interface Standing {
  key: string;
  place: Place;
  root: boolean;
}

interface Screens {
  places: readonly Place[];
  /** The tabs she has been on: each keeps its place in its list. */
  roots: readonly Standing[];
  /** What stands over the tab. A place she comes to again is a new screen, also while the one she left is still on its way out. */
  above: readonly Standing[];
  arrivals: number;
  top: Standing;
  move?: "in" | "out";
  /** The screen that is on its way out, over the one it uncovers. */
  leaving?: Standing;
}

const screensOf = (places: readonly Place[], still: boolean, last?: Screens): Screens => {
  const [first, ...rest] = places;
  const root: Standing = { key: placeKey(first!), place: first!, root: true };
  const roots = last?.roots ?? [];
  const arrivals = (last?.arrivals ?? 0) + 1;
  const above = rest.map((place, index): Standing => {
    const held = last?.above[index];
    return held && placeKey(held.place) === placeKey(place) ? { ...held, place } : { key: `${placeKey(place)} ${arrivals}.${index}`, place, root: false };
  });
  const deeper = still || !last ? 0 : places.length - last.places.length;
  return {
    places,
    // Never in another order: an element that is moved loses its scroll.
    roots: roots.some((held) => held.key === root.key) ? roots.map((held) => held.key === root.key ? root : held) : [...roots, root],
    above,
    arrivals,
    top: above.at(-1) ?? root,
    move: deeper > 0 ? "in" : deeper < 0 ? "out" : undefined,
    leaving: deeper < 0 ? last?.top : undefined
  };
};

interface ScreenProps {
  standing: Standing;
  screenOf: ScreenOf;
  top: boolean;
  /** A layer is open over the top screen. */
  under: boolean;
  hidden: boolean;
  move?: "in" | "out";
  onLeft: () => void;
}

/** Opening something over a screen, or closing it, draws nothing on the screen itself. */
const Contents = memo(({ place, screenOf }: { place: Place; screenOf: ScreenOf }): JSX.Element => screenOf(place));
Contents.displayName = "Contents";

const Failed = ({ onRetry, root }: { onRetry: () => void; root: boolean }): JSX.Element => (
  <>
    <Header title="Something went wrong" />
    <Body>
      <Empty title="This screen did not open" note="Your messages are safe." action={<Button onClick={onRetry}>Try again</Button>} />
    </Body>
    {root && <Bar />}
  </>
);

/** What a screen reader says a screen is; its title is a chat's or a document's own. */
const NAMES: Record<Place["kind"], string> = {
  chats: "Chats", search: "Search", settings: "Settings", "new-chat": "New chat", chat: "Chat", thread: "Thread", session: "Session", document: "Document", accord: "Accord"
};

/**
 * Focus goes to a new screen's title, and on return to the button that led
 * away. Safari gives a tapped button no focus, so the press says which one it
 * was. React brings here what happens in an open sheet too: that is no press
 * on the screen.
 */
const useFocus = (active: boolean, onPress: () => void) => {
  const screen = useRef<HTMLElement>(null);
  const pressed = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const own = screen.current;
    if (!active || !own || own.contains(document.activeElement)) return;
    const target = pressed.current?.isConnected ? pressed.current : own.querySelector<HTMLElement>("h1");
    target?.focus({ preventScroll: true });
  }, [active]);
  const press = ({ target }: React.SyntheticEvent): void => {
    if (!screen.current!.contains(target as Element)) return;
    pressed.current = (target as Element).closest<HTMLElement>("button, a");
    onPress();
  };
  // A press that is held never becomes a click, a key makes no pointer event.
  return { ref: screen, onPointerDownCapture: press, onClickCapture: press };
};

/** What lies over a screen, counted by itself: an open layer that has nothing to draw covers nothing. */
const useCovers = () => {
  const [covers, setCovers] = useState(0);
  const cover = useCallback(() => {
    setCovers((count) => count + 1);
    return () => setCovers((count) => count - 1);
  }, []);
  return { covered: covers > 0, cover };
};

const Screen = ({ standing, screenOf, top, under, hidden, move, onLeft }: ScreenProps): JSX.Element => {
  const nav = useNav();
  const { covered, cover } = useCovers();
  const active = top && !(under && covered);
  // She goes on without a layer that drew nothing: it must not come up later, nor stand below the next.
  const focus = useFocus(active, () => { if (under) nav.close(); });
  const position = useMemo(() => ({ top, root: standing.root, cover }), [top, standing.root, cover]);
  return (
    <section
      {...focus}
      aria-label={NAMES[standing.place.kind]}
      className={cn("phone-screen", hidden && "invisible")}
      data-move={move}
      data-covered={!top || undefined}
      onAnimationEnd={(event) => { if (move === "out" && event.target === event.currentTarget) onLeft(); }}
      {...(active ? {} : { inert: "" })}
    >
      <ScreenContext.Provider value={position}>
        <Boundary fallback={(retry) => <Failed onRetry={retry} root={standing.root} />}>
          <Contents place={standing.place} screenOf={screenOf} />
        </Boundary>
      </ScreenContext.Provider>
    </section>
  );
};

/** All the places on the way here, each still standing under the next: Back finds a screen as she left it. */
export const Stack = ({ screenOf }: { screenOf: ScreenOf }): JSX.Element => {
  const { places, layers, still } = useStore(useNav().where);
  const [screens, setScreens] = useState(() => screensOf(places, still));
  if (screens.places !== places) setScreens(screensOf(places, still, screens));
  const { roots, above, top, move, leaving } = screens;
  const phone = useContext(PhoneContext);
  // A chat that Settings covers stays as she left it, and one she leaves keeps its words until it is gone.
  const shown = [top.place, ...(leaving ? [leaving.place] : []), ...places.slice().reverse()].find((place) => chatIdOf(place) !== undefined);
  const [chatId, screen] = shown ? [chatIdOf(shown), placeKey(shown)] : [];
  const isInFront = chatIdOf(top.place) !== undefined;
  useLayoutEffect(() => phone?.openChat(chatId, isInFront, screen), [phone, chatId, isInFront, screen]);
  const standing = [...roots, ...above, ...(leaving ? [leaving] : [])];
  return (
    <div className="phone-usable">
      {standing.map((each) => {
        const isTop = each.key === top.key;
        return (
          <Screen
            key={each.key}
            standing={each}
            screenOf={screenOf}
            top={isTop}
            under={layers.length > 0}
            hidden={each.root && each.place !== places[0]}
            move={each === leaving ? "out" : isTop && move === "in" ? "in" : undefined}
            onLeft={() => setScreens((now) => ({ ...now, leaving: undefined }))}
          />
        );
      })}
    </div>
  );
};
