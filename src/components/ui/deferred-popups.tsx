import * as React from "react"
import { flushSync } from "react-dom"
import { Slot } from "radix-ui"

const PopupsDeferredContext = React.createContext(false)

// What can take the focus inside an area, in Tab order for the elements a
// row holds (buttons, links, fields).
const FOCUSABLE =
  "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])"

/** True inside a DeferredPopups area the pointer and the focus have not come
 *  to yet: a popup draws only its trigger there, and a trigger whose popup
 *  opens on a click opens it itself. */
function usePopupsDeferred(): boolean {
  return React.useContext(PopupsDeferredContext)
}

/**
 * Its child, whose tooltips and popovers mount only once the pointer enters
 * it, the focus comes into it or it is clicked; until then each draws its
 * trigger alone (IconButton reads usePopupsDeferred). For lists whose every
 * row has a hover toolbar: the Radix parts of its tooltips were most of a
 * row's components, mounted for every row scrolled past and never pointed at.
 *
 * Mounting the popups draws the triggers anew: a Radix trigger wraps its
 * button. Done during a press, the press would end on another button and its
 * click would be lost (a tap, or a click on a row scrolled under a still
 * pointer, where the pointer enters the row as the press starts). So the
 * popups mount a task after the pointer or the focus arrives, by when a press
 * that came with it has begun, and wait for a press to end, its click
 * included. A trigger the focus was on gets it back at once, so Tab, its
 * tooltip and the focus ring behave as before.
 */
function DeferredPopups({ children }: { children: React.ReactElement }) {
  const [ready, setReady] = React.useState(false)
  const readyRef = React.useRef(false)
  const areaRef = React.useRef<HTMLElement | null>(null)
  // Where the focus was among the area's focusable elements, to give it back.
  const refocusIndexRef = React.useRef(-1)
  const timerRef = React.useRef<number | undefined>(undefined)
  const endPressRef = React.useRef<(() => void) | undefined>(undefined)

  const becomeReadySoon = (): void => {
    if (readyRef.current || timerRef.current !== undefined) return
    timerRef.current = window.setTimeout(() => {
      timerRef.current = undefined
      if (readyRef.current || endPressRef.current) return
      readyRef.current = true
      // Committed in this task: no press can start between the check and the new buttons.
      flushSync(() => setReady(true))
    }, 0)
  }
  const onPointerDownCapture = (): void => {
    if (readyRef.current || endPressRef.current) return
    const endPress = (): void => {
      document.removeEventListener("pointerup", endPress, true)
      document.removeEventListener("pointercancel", endPress, true)
      endPressRef.current = undefined
      // A click follows its pointerup in the same task: the timer comes after it.
      becomeReadySoon()
    }
    endPressRef.current = endPress
    document.addEventListener("pointerup", endPress, true)
    document.addEventListener("pointercancel", endPress, true)
  }
  const onFocus = (event: React.FocusEvent<HTMLElement>): void => {
    if (readyRef.current) return
    refocusIndexRef.current = Array.from(event.currentTarget.querySelectorAll(FOCUSABLE)).indexOf(event.target)
    becomeReadySoon()
  }

  React.useEffect(() => () => {
    window.clearTimeout(timerRef.current)
    const endPress = endPressRef.current
    if (!endPress) return
    document.removeEventListener("pointerup", endPress, true)
    document.removeEventListener("pointercancel", endPress, true)
  }, [])
  React.useLayoutEffect(() => {
    const index = refocusIndexRef.current
    refocusIndexRef.current = -1
    const area = areaRef.current
    if (!ready || index < 0 || !area || area.contains(document.activeElement)) return
    area.querySelectorAll<HTMLElement>(FOCUSABLE)[index]?.focus({ preventScroll: true })
  }, [ready])

  return (
    <PopupsDeferredContext.Provider value={!ready}>
      <Slot.Root
        ref={areaRef}
        onPointerEnter={becomeReadySoon}
        onPointerDownCapture={onPointerDownCapture}
        onFocus={onFocus}
        onClick={becomeReadySoon}
      >
        {children}
      </Slot.Root>
    </PopupsDeferredContext.Provider>
  )
}

export { DeferredPopups, usePopupsDeferred }
