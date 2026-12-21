import { useRef } from 'react'

/** Drag a message this far to the right and let go to reply to it. */
export const SWIPE_REPLY_PX = 64
const MAX_PX = 96 // the bubble stops following the finger here
const DECIDE_PX = 10 // movement before telling "scrolling the chat" from "swiping a message"

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/**
 * WhatsApp-style swipe right to reply, for touch screens and pens. Mouse drags are left alone
 * (they select text); with a mouse you use Reply in the message options instead.
 * `onReply` null = this message can't be replied to (not sent yet, deleted).
 *
 * Spread `rowProps` on the element that receives the gesture (it needs the `touch-swipe` class so
 * the browser keeps vertical scrolling and leaves sideways drags to us), put `contentRef` on the
 * part that slides and `iconRef` on the reply icon it uncovers. Moves are written straight to the
 * DOM, so a drag doesn't re-render the message on every frame.
 */
export function useSwipeToReply(onReply) {
  const contentRef = useRef(null)
  const iconRef = useRef(null)
  const gesture = useRef(null) // { pointerId, x, y, swiping, armed }
  const swallowClick = useRef(false)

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

  const end = (e, commit) => {
    const g = gesture.current
    if (!g || g.pointerId !== e.pointerId) return
    gesture.current = null
    if (!g.swiping) return
    swallowClick.current = true // lifting the finger off a photo mustn't also open it
    paint(0, true)
    if (commit && g.armed) onReply?.()
  }

  const rowProps = {
    onPointerDown(e) {
      swallowClick.current = false // a click still owed to the previous swipe would have fired by now
      if (!onReply || e.pointerType === 'mouse' || !e.isPrimary || gesture.current) return
      if (e.target.closest?.('input, textarea')) return // the voice note's seek bar slides sideways too
      gesture.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, swiping: false, armed: false }
    },
    onPointerMove(e) {
      const g = gesture.current
      if (!g || g.pointerId !== e.pointerId) return
      let dx = e.clientX - g.x
      if (!g.swiping) {
        const dy = e.clientY - g.y
        if (Math.abs(dx) < DECIDE_PX && Math.abs(dy) < DECIDE_PX) return // too early to tell
        if (dx <= Math.abs(dy)) { gesture.current = null; return } // scrolling the chat, or a swipe to the left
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
    onClickCapture(e) {
      if (!swallowClick.current) return
      swallowClick.current = false
      e.preventDefault()
      e.stopPropagation()
    },
  }

  return { rowProps, contentRef, iconRef }
}
