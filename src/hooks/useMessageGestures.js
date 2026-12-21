import { useEffect, useRef } from 'react'

/** Drag a message this far to the right and let go to reply to it. */
export const SWIPE_REPLY_PX = 64
/** Hold a message this long to open its sheet (reactions, reply, delete...). */
export const LONG_PRESS_MS = 450
const MAX_PX = 96 // the bubble stops following the finger here
const DECIDE_PX = 10 // movement before telling "scrolling the chat" from "swiping a message"; also cancels a long press

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/**
 * After a swipe or a long press the browser may still deliver a click for the same touch (and on
 * Android a context menu) to whatever is under the finger by then: a photo that would open, or the
 * backdrop of the sheet that just opened, which would close it again. Swallow those, until the next
 * touch begins. Keyboard clicks (detail 0) are never touched.
 */
function swallowGhostEvents() {
  let timer
  const done = () => {
    clearTimeout(timer)
    window.removeEventListener('click', swallow, true)
    window.removeEventListener('contextmenu', swallow, true)
    window.removeEventListener('pointerdown', done, true)
  }
  function swallow(e) {
    if (e.type === 'click' && e.detail === 0) return
    e.preventDefault()
    e.stopPropagation()
    if (e.type === 'click') done()
  }
  window.addEventListener('click', swallow, true)
  window.addEventListener('contextmenu', swallow, true)
  window.addEventListener('pointerdown', done, true)
  timer = setTimeout(done, 1500) // in case no ghost ever comes
}

/**
 * WhatsApp-style touch gestures on a message, for touch screens and pens:
 *  - swipe right to reply (`onReply`)
 *  - long press to open the message sheet (`onLongPress`)
 * Either may be null (e.g. an unsent message can't be replied to). Mouse input is left alone: drags
 * select text, and the hover buttons do these jobs on a computer.
 *
 * Spread `rowProps` on the element that receives the gesture (it needs the `touch-swipe` class so
 * the browser keeps vertical scrolling and leaves sideways drags to us), put `contentRef` on the part
 * that slides and `iconRef` on the reply icon it uncovers. Moves are written straight to the DOM, so
 * a drag doesn't re-render the message on every frame.
 */
export function useMessageGestures({ onReply = null, onLongPress = null } = {}) {
  const contentRef = useRef(null)
  const iconRef = useRef(null)
  const gesture = useRef(null) // { pointerId, x, y, swiping, armed }
  const pressTimer = useRef(null)
  useEffect(() => () => clearTimeout(pressTimer.current), [])

  const stopPress = () => {
    clearTimeout(pressTimer.current)
    pressTimer.current = null
  }

  const paint = (dx, settle = false) => {
    const transition = settle && !reducedMotion() ? 'transform 180ms ease-out, opacity 180ms ease-out' : 'none'
    const content = contentRef.current
    if (content) {
      content.style.transition = transition
      content.style.transform = dx ? `translateX(${dx}px)` : ''
    }
    const icon = iconRef.current
    if (icon) {
      const p = Math.min(1, dx / SWIPE_REPLY_PX)
      icon.style.transition = transition
      icon.style.opacity = String(p)
      icon.style.transform = `scale(${0.5 + p / 2})`
    }
  }

  const longPress = () => {
    stopPress()
    gesture.current = null // the finger may still be down, but this touch is used up
    swallowGhostEvents()
    navigator.vibrate?.(15)
    onLongPress?.()
  }

  const end = (e, commit) => {
    const g = gesture.current
    if (!g || g.pointerId !== e.pointerId) return
    stopPress()
    gesture.current = null
    if (!g.swiping) return
    swallowGhostEvents() // lifting the finger off a photo mustn't also open it
    paint(0, true)
    if (commit && g.armed) onReply?.()
  }

  const rowProps = {
    onPointerDown(e) {
      if ((!onReply && !onLongPress) || e.pointerType === 'mouse' || !e.isPrimary || gesture.current) return
      if (e.target.closest?.('input, textarea')) return // the voice note's seek bar slides sideways too
      gesture.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, swiping: false, armed: false }
      if (onLongPress) pressTimer.current = setTimeout(longPress, LONG_PRESS_MS)
    },
    onPointerMove(e) {
      const g = gesture.current
      if (!g || g.pointerId !== e.pointerId) return
      let dx = e.clientX - g.x
      if (!g.swiping) {
        const dy = e.clientY - g.y
        if (Math.abs(dx) < DECIDE_PX && Math.abs(dy) < DECIDE_PX) return // too early to tell
        stopPress() // it moved: not a long press
        if (!onReply || dx <= Math.abs(dy)) { gesture.current = null; return } // scrolling the chat, or a swipe to the left
        g.swiping = true
        g.x += DECIDE_PX // start sliding from here, without a jump
        dx -= DECIDE_PX
        e.currentTarget.setPointerCapture?.(e.pointerId)
      }
      const travel = Math.max(0, dx)
      // follow the finger up to the point where letting go replies, then resist
      const shown = Math.min(MAX_PX, travel <= SWIPE_REPLY_PX ? travel : SWIPE_REPLY_PX + (travel - SWIPE_REPLY_PX) * 0.35)
      const armed = travel >= SWIPE_REPLY_PX
      if (armed && !g.armed) navigator.vibrate?.(10) // a small tick where the device supports it
      g.armed = armed
      paint(shown)
    },
    onPointerUp: (e) => end(e, true),
    onPointerCancel: (e) => end(e, false), // e.g. the browser took over to scroll
    // Android announces its own long press with a context menu, sometimes before our timer: use it.
    onContextMenu(e) {
      const g = gesture.current
      if (!g || g.swiping || !onLongPress) return
      e.preventDefault()
      longPress()
    },
  }

  return { rowProps, contentRef, iconRef }
}
