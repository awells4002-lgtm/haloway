import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { SheetDetent } from '../types/navigation'

const DETENTS: SheetDetent[] = ['peek', 'half', 'full']

function detentHeight(detent: SheetDetent, viewport: number): number {
  if (detent === 'peek') return 116
  if (detent === 'half') return viewport * 0.46
  return viewport * 0.9
}

type BottomSheetProps = {
  detent: SheetDetent
  onDetentChange: (detent: SheetDetent) => void
  children: ReactNode
  footer?: ReactNode
}

export function BottomSheet({ detent, onDetentChange, children, footer }: BottomSheetProps) {
  const sheetRef = useRef<HTMLElement | null>(null)
  const [viewport, setViewport] = useState(() => window.innerHeight)
  const [dragHeight, setDragHeight] = useState<number | null>(null)
  const startY = useRef(0)
  const startHeight = useRef(0)

  useEffect(() => {
    const measure = () => {
      const stageHeight = sheetRef.current?.parentElement?.clientHeight
      setViewport(stageHeight && stageHeight > 0 ? stageHeight : window.innerHeight)
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])

  const height = dragHeight ?? detentHeight(detent, viewport)

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    startY.current = event.clientY
    startHeight.current = height
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const next = startHeight.current + (startY.current - event.clientY)
    const min = detentHeight('peek', viewport)
    const max = detentHeight('full', viewport)
    setDragHeight(Math.min(max, Math.max(min, next)))
  }

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const current = dragHeight ?? height
    const nearest = DETENTS.reduce((best, candidate) => {
      const bestDelta = Math.abs(detentHeight(best, viewport) - current)
      const nextDelta = Math.abs(detentHeight(candidate, viewport) - current)
      return nextDelta < bestDelta ? candidate : best
    }, detent)
    setDragHeight(null)
    onDetentChange(nearest)
  }

  return (
    <section
      ref={sheetRef}
      className="bottom-sheet glass"
      style={{ height }}
      data-testid="bottom-sheet"
      data-detent={detent}
    >
      <div
        className="sheet-grabber-hit"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div className="sheet-grabber" />
      </div>
      <div className="sheet-body">{children}</div>
      {footer}
    </section>
  )
}
