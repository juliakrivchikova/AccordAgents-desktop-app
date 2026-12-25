import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { usePresence } from "@/components/ui/use-presence";

const SHOWN_MS = 2300;

const ToastContext = createContext<(text: string) => void>(() => undefined);

/** Says that something small is done and needs nothing more. Never the only word about a failure that keeps her from going on. */
export const useToast = (): (text: string) => void => useContext(ToastContext);

export const ToastProvider = ({ children }: { children: ReactNode }): JSX.Element => {
  const [toast, setToast] = useState<{ text: string; open: boolean }>({ text: "", open: false });
  const { mounted, ref } = usePresence<HTMLDivElement>(toast.open);
  const say = useCallback((text: string): void => setToast({ text, open: true }), []);
  useEffect(() => {
    if (!toast.open) return;
    const timer = setTimeout(() => setToast((last) => ({ ...last, open: false })), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  return (
    <ToastContext.Provider value={say}>
      {children}
      <div role="status" className="phone-toast">
        {mounted && (
          <div ref={ref} data-state={toast.open ? "open" : "closed"} className="ui-motion-rise rounded-ui-8 bg-ui-tooltip px-3 py-2 text-label text-ui-tooltip-fg">{toast.text}</div>
        )}
      </div>
    </ToastContext.Provider>
  );
};
