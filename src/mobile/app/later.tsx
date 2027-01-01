import { useEffect, useState, type ComponentType } from "react";

/**
 * A screen the app starts without. Once `take` has brought it, it is drawn at
 * once; opened before that, `waiting` stands for it. One that did not come is
 * asked for again when it is drawn anew (Try again, app/stack.tsx).
 */
export const later = <Props extends object>(waiting: JSX.Element, load: () => Promise<ComponentType<Props>>): { Screen: ComponentType<Props>; take: () => Promise<void> } => {
  let taken: ComponentType<Props> | undefined;
  const take = async (): Promise<void> => { taken ??= await load(); };
  const Screen = (props: Props): JSX.Element => {
    const [state, setState] = useState<{ failure?: unknown }>();
    useEffect(() => {
      if (!taken) void take().then(() => setState({}), (failure: unknown) => setState({ failure }));
    }, []);
    if (state?.failure) throw state.failure;
    const Taken = taken;
    return Taken ? <Taken {...props} /> : waiting;
  };
  return { Screen, take };
};
