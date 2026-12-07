import * as React from "react"
import { Slot } from "radix-ui"

const PopupsDeferredContext = React.createContext(false)

// What can take the focus inside an area, in Tab order for the elements a
// row holds (buttons, links, fields).
const FOCUSABLE =
  "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])"

/** True inside a DeferredPopups area the pointer and the focus have not come
 *  to yet: a popup draws only its trigger there. */
function usePopupsDeferred(): boolean {
  return React.useContext(PopupsDeferredContext)
}

/**
 * Its child, whose tooltips and popovers mount only once the pointer enters
 * it or the focus comes into it; until then each draws its trigger alone
 * (IconButton reads usePopupsDeferred). For lists whose every row has a hover
 * toolbar: the Radix parts of its tooltips were most of a row's components,
 * mounted for every row scrolled past and never pointed at.
 *
 * The pointer always enters the area before it reaches a trigger inside, so a
 * tooltip waits its usual delay. Mounting the popups draws the triggers anew;
 * a trigger that the focus brought the area to gets the focus back at once, so
 * Tab, its tooltip and the focus ring behave as before.
 */
function DeferredPopups({ children }: { children: React.ReactElement }) {
  const [ready, setReady] = React.useState(false)
  const readyRef = React.useRef(false)
  const areaRef = React.useRef<HTMLElement | null>(null)
  // Where the focus was among the area's focusable elements, to give it back.
  const refocusIndexRef = React.useRef(-1)
  const becomeReady = (): void => {
    if (readyRef.current) return
    readyRef.current = true
    setReady(true)
  }
  const onPointerEnter = (): void => becomeReady()
  const onFocus = (event: React.FocusEvent<HTMLElement>): void => {
    if (readyRef.current) return
    refocusIndexRef.current = Array.from(event.currentTarget.querySelectorAll(FOCUSABLE)).indexOf(event.target)
    becomeReady()
  }
  React.useLayoutEffect(() => {
    const index = refocusIndexRef.current
    refocusIndexRef.current = -1
    const area = areaRef.current
    if (!ready || index < 0 || !area || area.contains(document.activeElement)) return
    area.querySelectorAll<HTMLElement>(FOCUSABLE)[index]?.focus({ preventScroll: true })
  }, [ready])
  return (
    <PopupsDeferredContext.Provider value={!ready}>
      <Slot.Root ref={areaRef} onPointerEnter={onPointerEnter} onFocus={onFocus}>
        {children}
      </Slot.Root>
    </PopupsDeferredContext.Provider>
  )
}

export { DeferredPopups, usePopupsDeferred }
