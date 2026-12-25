import { memo, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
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
  top: Standing;
  move?: "in" | "out";
  /** The screen that is on its way out, over the one it uncovers. */
  leaving?: Standing;
}

const standingAt = (places: readonly Place[], depth: number): Standing => {
  const place = places[depth]!;
  return { key: `${depth} ${placeKey(place)}`, place, root: depth === 0 };
};

const screensOf = (places: readonly Place[], still: boolean, last?: Screens): Screens => {
  const root = standingAt(places, 0);
  const roots = last?.roots ?? [];
  const deeper = still || !last ? 0 : places.length - last.places.length;
  return {
    places,
    // Never in another order: an element that is moved loses its scroll.
    roots: roots.some((held) => held.key === root.key) ? roots.map((held) => held.key === root.key ? root : held) : [...roots, root],
    top: standingAt(places, places.length - 1),
    move: deeper > 0 ? "in" : deeper < 0 ? "out" : undefined,
    leaving: deeper < 0 ? last?.top : undefined
  };
};

interface ScreenProps {
  standing: Standing;
  screenOf: ScreenOf;
  /** The top place with nothing over it: the one she can touch. */
  active: boolean;
  top: boolean;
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
  chats: "Chats", search: "Search", settings: "Settings", "new-chat": "New chat", chat: "Chat", thread: "Thread", session: "Session", document: "Document", accord: "Accord", pairing: "Pairing"
};

/** Focus goes to a new screen's title, and on return to the button that led away. Safari gives a tapped button no focus, so the tap says which one it was. */
const useFocus = (active: boolean) => {
  const screen = useRef<HTMLElement>(null);
  const pressed = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const own = screen.current;
    if (!active || !own || own.contains(document.activeElement)) return;
    const target = pressed.current?.isConnected ? pressed.current : own.querySelector<HTMLElement>("h1");
    target?.focus({ preventScroll: true });
  }, [active]);
  return { screen, onClickCapture: (event: React.MouseEvent) => { pressed.current = (event.target as Element).closest("button"); } };
};

const Screen = ({ standing, screenOf, active, top, hidden, move, onLeft }: ScreenProps): JSX.Element => {
  const { screen, onClickCapture } = useFocus(active);
  const position = useMemo(() => ({ top, root: standing.root }), [top, standing.root]);
  return (
    <section
      ref={screen}
      aria-label={NAMES[standing.place.kind]}
      className={cn("phone-screen", hidden && "invisible")}
      data-move={move}
      onClickCapture={onClickCapture}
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
  const { roots, top, move, leaving } = screens;
  const phone = useContext(PhoneContext);
  // A chat that Settings covers stays as she left it, and one she leaves keeps its words until it is gone.
  const chatId = [top.place, ...(leaving ? [leaving.place] : []), ...places.slice().reverse()].map(chatIdOf).find(Boolean);
  const isInFront = chatIdOf(top.place) !== undefined;
  useLayoutEffect(() => phone?.openChat(chatId, isInFront), [phone, chatId, isInFront]);
  const standing = [...roots, ...places.slice(1).map((_, index) => standingAt(places, index + 1)), ...(leaving ? [leaving] : [])];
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
            active={isTop && layers.length === 0}
            hidden={each.root && each.place !== places[0]}
            move={each === leaving ? "out" : isTop && move === "in" ? "in" : undefined}
            onLeft={() => setScreens((now) => ({ ...now, leaving: undefined }))}
          />
        );
      })}
    </div>
  );
};
