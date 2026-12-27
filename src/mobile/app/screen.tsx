import { ArrowLeftIcon, CaretDownIcon, GearSixIcon } from "@phosphor-icons/react";
import { forwardRef, useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { LoadingBar } from "@/components/ui/loading-bar";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { createStore, useStore } from "../data/store";
import { IconButton } from "../kit/button";
import { FIRST_LOAD_DELAY_MS, StatusLine } from "../kit/status";
import { usePull } from "../kit/touch";
import { PhoneContext, ScreenContext, useNav } from "./nav";
import { homeOf, type LayerName } from "./places";

const CONNECTED = createStore(true);
const CURRENT = createStore(false);

/** The last read that failed, for her to read, and how to try it again. */
export interface FailedRead {
  text: string;
  onRetry?: () => void;
}

/** What keeps her from her server, on one line: the last read that failed, else a lost connection. The first screen also says that the server's program is too old. */
export const useProblem = (failure?: FailedRead): ReactNode => {
  const phone = useContext(PhoneContext);
  const { root } = useContext(ScreenContext);
  const connected = useStore(phone?.connected ?? CONNECTED);
  const outdated = useStore(phone?.outdated ?? CURRENT);
  if (failure) return <StatusLine tone="danger" action={failure.onRetry && { label: "Try again", onClick: failure.onRetry }}><span className="block truncate">{failure.text}</span></StatusLine>;
  if (!connected) return <StatusLine tone="warning">Not connected</StatusLine>;
  return root && outdated && <StatusLine tone="warning">Update AccordAgents on your computer</StatusLine>;
};

const SIGN_MS = 500;

/** While something runs, and a moment longer: a sign that goes at once is not seen. */
const useLasting = (runs: boolean): boolean => {
  const [lasts, setLasts] = useState(runs);
  if (runs && !lasts) setLasts(true);
  useEffect(() => {
    if (runs) return;
    const timer = setTimeout(() => setLasts(false), SIGN_MS);
    return () => clearTimeout(timer);
  }, [runs]);
  return lasts;
};

interface HeaderProps {
  title: ReactNode;
  /** Before the title: the app's mark. */
  start?: ReactNode;
  /** The second line: a model and a project, a scope. A failure or a lost connection takes its place. */
  detail?: ReactNode;
  /** Said in place of `detail` on one line: the head keeps its height. */
  failure?: FailedRead;
  /** Pass it on a screen that can refresh, true while it does: the mark's place is kept. */
  refreshing?: boolean;
  /** The title is a button and opens this layer: a <Menu> that takes the same `anchor`. */
  menu?: { anchor: RefObject<HTMLDivElement>; layer: LayerName };
  /** Icon buttons at the end. */
  tools?: ReactNode;
  /** Under the title and above the line: filters, a scope. */
  children?: ReactNode;
}

/** The head of every screen. It says itself that the server is not reached or too old, and has Back where there is something below. */
export const Header = ({ title, start, detail, failure, refreshing, menu, tools, children }: HeaderProps): JSX.Element => {
  const nav = useNav();
  const phone = useContext(PhoneContext);
  const { root: first } = useContext(ScreenContext);
  const onlyChat = first && homeOf(phone?.pairing).kind === "chat";
  const root = first && !onlyChat;
  const isMenuOpen = useStore(nav.where, ({ layers }) => layers.some(({ name }) => name === menu?.layer));
  const problem = useProblem(failure);
  const isRefreshing = useLasting(refreshing === true);
  return (
    <header className="shrink-0 touch-none border-b border-ui-border bg-ui-bg">
      <div className={cn("flex min-h-13 items-center py-1 pe-2 short:min-h-11 short:py-0", root ? "gap-2 ps-4" : "ps-2")}>
        {onlyChat && <IconButton icon={GearSixIcon} label="Settings" onClick={() => nav.go({ kind: "settings" })} />}
        {!first && <IconButton icon={ArrowLeftIcon} label="Back" onClick={nav.back} />}
        <div ref={menu?.anchor} className={cn("relative flex min-h-11 min-w-0 flex-1", root ? "flex-wrap items-center gap-x-3" : "flex-col justify-center ps-1")}>
          {start}
          <h1 tabIndex={-1} dir={root ? undefined : "auto"} className={cn("outline-none", root ? "text-page" : "text-heading")}>
            {menu ? (
              // The whole block is its touch area; Try again lies above it.
              <button type="button" aria-haspopup={menu.layer === "chat-menu" ? "menu" : "dialog"} aria-expanded={isMenuOpen} onClick={() => nav.show({ name: menu.layer })}
                className="group flex max-w-full items-center gap-1.5 text-start after:absolute after:inset-0">
                <span className="line-clamp-2 text-balance keyboard:line-clamp-1">{title}</span>
                <CaretDownIcon size={14} aria-hidden className="shrink-0 transition-transform duration-120 group-aria-expanded:rotate-180" />
              </button>
            ) : <span className="line-clamp-2">{title}</span>}
          </h1>
          {problem ? <div className={cn("relative z-1 w-fit max-w-full", root && "min-w-0 flex-[1_1_9em]")}>{problem}</div>
            : detail && <div className="text-caption text-quiet compact:hidden">{detail}</div>}
        </div>
        {refreshing !== undefined && <span className="mx-2 grid size-4 shrink-0">{isRefreshing && <Spinner label="Refreshing" />}</span>}
        {tools}
      </div>
      {children}
    </header>
  );
};

interface BodyProps {
  children: ReactNode;
  /** Pulling down at the top calls it. */
  onRefresh?: () => void;
  /** What stands here is being read again: it stays, and breathes. */
  refreshing?: boolean;
  /** Names a read that something is waiting for ("Loading chat"): a line at the top edge, once it lasts. */
  loading?: string;
}

/** The one part of a screen that scrolls. The ref is what scrolls. */
export const Body = forwardRef<HTMLDivElement, BodyProps>(({ children, onRefresh, refreshing, loading }, ref) => {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => scroller.current!, []);
  // WebKit lays out `.phone-usable`, a size container, before it styles what is new in it. For that moment replaced text is
  // gone, and the scroll is cut to what is left. So the place from before the drawing is put back after it.
  const place = scroller.current?.scrollTop ?? 0;
  useLayoutEffect(() => { if (place > 0 && scroller.current!.scrollTop !== place) scroller.current!.scrollTop = place; });
  const isRefreshing = useLasting(refreshing === true);
  usePull(scroller, content, refreshing ? undefined : onRefresh);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {loading && <LoadingBar label={loading} delayMs={FIRST_LOAD_DELAY_MS} />}
      <div ref={scroller} className={cn("phone-scroll flex-1", onRefresh && "overscroll-none")}>
        <div ref={content} className={cn("phone-scrolled flex flex-col", isRefreshing && "phone-refreshing")}>
          {onRefresh && <span className="phone-pull"><Spinner /></span>}
          {children}
        </div>
      </div>
    </div>
  );
});
Body.displayName = "Body";

/** What waits for her above the composer: alerts, requests, an Accord. What finds no room scrolls here, so the composer keeps its place. */
export const Dock = ({ children }: { children: ReactNode }): JSX.Element => <div className="phone-scroll max-h-[60cqh] empty:hidden">{children}</div>;

/** What stays below the scrolling part and above the keyboard: a composer. */
export const Foot = ({ children, className }: { children: ReactNode; className?: string }): JSX.Element => (
  <div data-foot className={cn("shrink-0 touch-none bg-ui-bg px-4 py-2", className)}>{children}</div>
);
