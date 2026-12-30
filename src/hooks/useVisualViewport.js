import { useLayoutEffect } from 'react'

// A smaller shrink than this is the browser's own toolbars sliding in, not a keyboard.
const KEYBOARD_MIN_PX = 150

/**
 * Keeps the element in `ref` (position: fixed at the top) exactly over the part of the page you can see.
 *
 * iOS Safari doesn't resize the page when the keyboard opens. It slides the visible area down the
 * page until the focused box shows above the keyboard, which pushes the chat header (name, online
 * status, clear button) off the top of the screen. So we give the element the visible height and
 * move it along with the visible area: the header stays at the top and the message box sits on the
 * keyboard, like in a native app. Android already resizes the page (interactive-widget in
 * index.html), so there this changes nothing.
 *
 * While the keyboard is up, <html> also gets `data-keyboard`: the keyboard covers the home bar, so
 * pb-safe stops leaving room for it (see index.css).
 *
 * The visual viewport is the area you can see, `visualViewport.offsetTop` is how far it has slid down
 * the page. Pinch-zoomed in, both describe the zoomed view, so we leave the element alone then.
 */
export function useVisualViewport(ref) {
  useLayoutEffect(() => {
    const vv = window.visualViewport
    const el = ref.current
    if (!vv || !el) return undefined
    const root = document.documentElement

    const sync = () => {
      if (vv.scale > 1.01) return
      el.style.height = `${vv.height}px`
      const top = Math.max(0, vv.offsetTop)
      el.style.transform = top ? `translateY(${top}px)` : ''
      root.toggleAttribute('data-keyboard', root.clientHeight - vv.height > KEYBOARD_MIN_PX)
    }

    sync()
    vv.addEventListener('resize', sync)
    vv.addEventListener('scroll', sync)
    return () => {
      vv.removeEventListener('resize', sync)
      vv.removeEventListener('scroll', sync)
      el.style.height = ''
      el.style.transform = ''
      root.removeAttribute('data-keyboard')
    }
  }, [ref])
}
