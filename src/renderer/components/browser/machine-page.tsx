import { useEffect, useRef, type FormEvent, type ReactNode, type RefObject } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { LoadingBar } from "@/components/ui/loading-bar";
import { cn } from "@/lib/utils";
import { t, tc, useLocale } from "@/renderer/lib/i18n";
import { PagePickerField } from "./page-picker";
import { useMachinePage } from "./use-machine-page";

interface PageSignInProps {
  site: string;
  onAnswer: (answer?: { name: string; password: string }) => void;
}

/** A page behind a name and a password: the browser asks for them, not the page. */
const PageSignIn = ({ site, onAnswer }: PageSignInProps): JSX.Element => {
  useLocale();
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const answer = new FormData(event.currentTarget);
    onAnswer({ name: String(answer.get("name")), password: String(answer.get("password")) });
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onAnswer(); }}>
      <DialogContent className="sm:max-w-sm" data-testid="browser-page-sign-in">
        <form className="contents" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{t("Sign in")}</DialogTitle>
            <DialogDescription>{t("{site} asks for a name and a password.", { site })}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Input name="name" aria-label={tc("auth", "Name")} placeholder={tc("auth", "Name")} autoComplete="off" spellCheck={false} />
            <Input name="password" type="password" aria-label={t("Password")} placeholder={t("Password")} autoComplete="off" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onAnswer()}>{t("Cancel")}</Button>
            <Button type="submit">{t("Sign in")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

/** The live picture of one tab's page, with what it opens over itself. */
const PagePicture = ({ tabId, keysRef, hidden, loading }: { tabId: string; keysRef: RefObject<HTMLInputElement>; hidden: boolean; loading: boolean }): JSX.Element => {
  useLocale();
  const { stageRef, busy, picker, signIn, pick, closePicker, answerSignIn } = useMachinePage(tabId, keysRef);
  return (
    <>
      {busy && !loading && !hidden && <LoadingBar key={busy} label={busy === "files" ? t("Sending files") : t("Loading page")} className="z-1" />}
      <div ref={stageRef} className={cn("relative overflow-hidden rounded-ui-8", hidden && "hidden")}>
        {picker && <PagePickerField picker={picker} onPick={pick} onClose={closePicker} />}
      </div>
      {signIn && <PageSignIn site={signIn.site} onAnswer={answerSignIn} />}
    </>
  );
};

interface MachinePageProps {
  conversationId: string;
  tabId: string;
  areaRef: RefObject<HTMLDivElement>;
  /** The page has a size of its own, and may be smaller than the panel. */
  sized: boolean;
  loading: boolean;
  /** Said in place of the page. */
  children?: ReactNode;
}

/** A page a machine's Chrome has, live: its picture comes over the User's
 *  server, and her clicks and keys go back into it (shared/pageView.ts). */
export const MachinePage = ({ conversationId, tabId, areaRef, sized, loading, children }: MachinePageProps): JSX.Element => {
  useLocale();
  const keysRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const area = areaRef.current!;
    const resized = new ResizeObserver(() => {
      const { x, y, width, height } = area.getBoundingClientRect();
      void window.consensus.setBrowserSlot({ conversationId, x, y, width, height, covered: false });
    });
    resized.observe(area);
    return () => {
      resized.disconnect();
      void window.consensus.setBrowserSlot(undefined);
    };
  }, [conversationId, areaRef]);
  return (
    <div ref={areaRef} data-testid="browser-page" className={cn("relative mx-2 mb-2 flex min-h-0 flex-1 items-start justify-center overflow-hidden rounded-ui-8", sized && !children && "bg-ui-subtle")}>
      {/* One for every tab: a page that brings another to the front leaves it the keyboard. */}
      <input ref={keysRef} aria-label={t("Page")} data-testid="browser-page-keys" className="pointer-events-none absolute size-px opacity-0" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} />
      <PagePicture key={tabId} tabId={tabId} keysRef={keysRef} hidden={children !== undefined} loading={loading} />
      {children}
    </div>
  );
};
