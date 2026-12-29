import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import {
  SIDE_PANEL_KEY_STEP_LARGE_PX,
  SIDE_PANEL_KEY_STEP_PX,
} from '@renderer/features/shell/side-panel-resize'
import { MIN_PANE_WIDTH } from '@renderer/features/split/layout'
import {
  SIDE_HOME,
  SIDE_MARGIN,
  SIDE_MAX_HEIGHT,
  SIDE_MIN,
  placeWithin,
  setSideDock,
  setSidePlace,
  useSidesStore,
  type SidePlace,
} from '@renderer/stores/sides'

/** The edges and corners it is resized by, named after the directions they face. */
export const EDGES = ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'] as const
export type Edge = (typeof EDGES)[number]

/** How far the pointer goes before a press on the title bar moves the window instead. */
const SLOP = 4

/** Presses that are for what they are on, never for moving the window. */
const TEXT = 'input, textarea, [contenteditable="true"]'

/** The place a drag of `edge` by `dx` and `dy` gives a window that stood at `from`. */
function resized(
  from: SidePlace & { height: number },
  edge: Edge,
  dx: number,
  dy: number,
  area: { width: number; height: number },
): SidePlace {
  const held = (value: number, least: number, most: number): number =>
    Math.max(least, Math.min(value, Math.max(least, most)))
  let { right, bottom, width, height } = from
  if (edge.includes('w')) {
    width = held(from.width - dx, SIDE_MIN.width, area.width - from.right - SIDE_MARGIN)
  } else if (edge.includes('e')) {
    width = held(from.width + dx, SIDE_MIN.width, from.width + from.right - SIDE_MARGIN)
    right = from.right + from.width - width
  }
  if (edge.includes('n')) {
    height = held(from.height - dy, SIDE_MIN.height, area.height - from.bottom - SIDE_MARGIN)
  } else if (edge.includes('s')) {
    height = held(from.height + dy, SIDE_MIN.height, from.height + from.bottom - SIDE_MARGIN)
    bottom = from.bottom + from.height - height
  }
  return { right, bottom, width, height: /[ns]/.test(edge) ? height : null }
}

/**
 * Keeps the window whole inside the area it lies in, at the place this computer remembers, and
 * lets the title bar move it and its edges size it. The style is written straight to the frame,
 * so a drag renders nothing.
 */
export function useSideFrame() {
  const frame = useRef<HTMLElement>(null)
  const place = useSidesStore((s) => s.place)
  const dock = useSidesStore((s) => s.dock)
  const [room, setRoom] = useState(0)
  const fits = room >= SIDE_MIN.width
  const docked = dock.enabled && fits
  const dragging = useRef(false)

  const areaOf = (): HTMLElement | null => frame.current?.parentElement ?? null

  const put = (next: SidePlace): SidePlace | null => {
    const el = frame.current
    const area = areaOf()
    if (!el || !area || area.clientWidth === 0) return null
    if (docked) {
      const width = Math.max(
        SIDE_MIN.width,
        Math.min(next.width, area.clientWidth - MIN_PANE_WIDTH),
      )
      Object.assign(el.style, {
        width: `${width}px`,
        right: '',
        bottom: '',
        height: '',
        maxHeight: '',
      })
      return { ...next, width }
    }
    const size = { width: area.clientWidth, height: area.clientHeight }
    el.style.width = `${Math.min(next.width, size.width - 2 * SIDE_MARGIN)}px`
    el.style.height = next.height === null ? '' : `${next.height}px`
    const most = size.height - 2 * SIDE_MARGIN
    el.style.maxHeight = `${next.height === null ? Math.min(SIDE_MAX_HEIGHT, most) : most}px`
    const fit = placeWithin(next, size, el.offsetHeight)
    el.style.right = `${fit.right}px`
    el.style.bottom = `${fit.bottom}px`
    return fit
  }

  const sync = useEffectEvent(() => {
    const area = areaOf()
    if (!area?.clientWidth) return
    setRoom(area.clientWidth - MIN_PANE_WIDTH)
    if (!dragging.current) put(docked ? { ...place, width: dock.width } : place)
  })
  useLayoutEffect(() => {
    const el = frame.current
    const area = areaOf()
    if (!el || !area) return
    sync()
    const sizes = new ResizeObserver(() => sync())
    if (!docked) sizes.observe(el)
    sizes.observe(area)
    return () => sizes.disconnect()
  }, [place, docked, dock.width])

  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])

  /** Shows it at another place of the same size, without laying anything out. */
  const slide = (next: SidePlace): SidePlace | null => {
    const el = frame.current
    const area = areaOf()
    if (!el || !area) return null
    const size = { width: area.clientWidth, height: area.clientHeight }
    const fit = placeWithin(next, size, el.offsetHeight)
    const { right, bottom } = el.style
    el.style.translate = `${parseFloat(right) - fit.right}px ${parseFloat(bottom) - fit.bottom}px`
    return fit
  }

  /** Follows the pointer until it is let go; `step` gives the place for how far it went. */
  const follow = (
    event: PointerEvent<HTMLElement>,
    slop: number,
    step: (dx: number, dy: number) => SidePlace,
    show: (next: SidePlace) => SidePlace | null,
  ): void => {
    const el = frame.current
    if (event.button !== 0 || !el) return
    const { pointerId, clientX, clientY } = event
    let moved = slop === 0
    let last: SidePlace | null = null
    const onMove = (e: globalThis.PointerEvent): void => {
      if (e.pointerId !== pointerId) return
      const dx = e.clientX - clientX
      const dy = e.clientY - clientY
      if (!moved && Math.hypot(dx, dy) < slop) return
      if (!moved || !dragging.current) {
        moved = true
        dragging.current = true
        el.dataset.dragging = ''
        // From here on the button under the pointer gets no click.
        el.setPointerCapture(pointerId)
      }
      last = show(step(dx, dy)) ?? last
    }
    const end = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      stop.current = null
      if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId)
      delete el.dataset.dragging
      dragging.current = false
      if (!last) return
      el.style.translate = ''
      put(last)
      if (docked) setSideDock({ width: last.width })
      else setSidePlace(last)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    stop.current = end
  }

  /** Where it stands now, which the area may have moved it to from the place remembered. */
  const now = (): (SidePlace & { height: number }) | null => {
    const el = frame.current
    const area = areaOf()
    if (!el || !area) return null
    const { style, offsetWidth, offsetHeight } = el
    return {
      right: parseFloat(style.right) || 0,
      bottom: parseFloat(style.bottom) || 0,
      width: offsetWidth,
      height: offsetHeight,
    }
  }

  const onMoveStart = (event: PointerEvent<HTMLElement>): void => {
    if (event.target instanceof Element && event.target.closest(TEXT)) return
    const from = now()
    if (!from) return
    const { height } = useSidesStore.getState().place
    const at = (dx: number, dy: number): SidePlace => ({
      width: from.width,
      height: height === null ? null : from.height,
      right: from.right - dx,
      bottom: from.bottom - dy,
    })
    follow(event, SLOP, at, slide)
  }

  const onResizeStart = (event: PointerEvent<HTMLElement>, edge: Edge): void => {
    const from = now()
    const area = areaOf()
    if (!from || !area) return
    event.preventDefault()
    const size = { width: area.clientWidth, height: area.clientHeight }
    const { height } = useSidesStore.getState().place
    const at = (dx: number, dy: number): SidePlace => {
      if (docked) return { ...from, width: from.width - dx }
      const next = resized(from, edge, dx, dy, size)
      return next.height === null && height !== null ? { ...next, height: from.height } : next
    }
    follow(event, 0, at, put)
  }

  const width = Math.min(dock.width, room)
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.shiftKey ? SIDE_PANEL_KEY_STEP_LARGE_PX : SIDE_PANEL_KEY_STEP_PX
    if (event.key === 'ArrowLeft') setSideDock({ width: Math.min(room, width + step) })
    else if (event.key === 'ArrowRight')
      setSideDock({ width: Math.max(SIDE_MIN.width, width - step) })
    else if (event.key === 'Home') setSideDock({ width: SIDE_HOME.width })
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  return {
    frame,
    docked,
    fits,
    onMoveStart,
    onResizeStart,
    onReset: () => setSidePlace(SIDE_HOME),
    divider: {
      'aria-valuenow': width,
      'aria-valuemin': SIDE_MIN.width,
      'aria-valuemax': room,
      onPointerDown: (event: PointerEvent<HTMLElement>) => onResizeStart(event, 'w'),
      onDoubleClick: () => setSideDock({ width: SIDE_HOME.width }),
      onKeyDown,
    },
  }
}
