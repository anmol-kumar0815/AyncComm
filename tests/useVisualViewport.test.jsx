// @vitest-environment jsdom
// The phone keyboard must not push the chat header off the screen: the app is kept over the part of
// the page you can see (iOS slides that part down the page instead of resizing it).
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render } from '@testing-library/react'
import { useRef } from 'react'
import { useVisualViewport } from '../src/hooks/useVisualViewport'

const SCREEN = 800
class FakeViewport extends EventTarget {
  height = SCREEN
  offsetTop = 0
  scale = 1
  set(changes, event = 'resize') {
    Object.assign(this, changes)
    this.dispatchEvent(new Event(event))
  }
}

function Pinned() {
  const ref = useRef(null)
  useVisualViewport(ref)
  return <div ref={ref} data-testid="shell" />
}

let vv
const root = document.documentElement
beforeEach(() => {
  vv = new FakeViewport()
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
  Object.defineProperty(root, 'clientHeight', { configurable: true, get: () => SCREEN }) // the page itself never shrinks on iOS
})
afterEach(() => {
  delete window.visualViewport
  delete root.clientHeight
})

const mount = () => render(<Pinned />).getByTestId('shell')

describe('useVisualViewport', () => {
  it('fills the visible screen', () => {
    const shell = mount()
    expect(shell.style.height).toBe('800px')
    expect(shell.style.transform).toBe('')
    expect(root.hasAttribute('data-keyboard')).toBe(false)
  })

  it('shrinks to the space above the keyboard and follows the visible area down the page, so the header stays on screen', () => {
    const shell = mount()
    vv.set({ height: 450, offsetTop: 350 })
    expect(shell.style.height).toBe('450px')
    expect(shell.style.transform).toBe('translateY(350px)')
    expect(root.hasAttribute('data-keyboard')).toBe(true) // pb-safe stops leaving room for the home bar

    vv.set({ offsetTop: 120 }, 'scroll') // the visible area moved without resizing
    expect(shell.style.transform).toBe('translateY(120px)')
  })

  it('goes back to the full screen when the keyboard closes', () => {
    const shell = mount()
    vv.set({ height: 450, offsetTop: 350 })
    vv.set({ height: SCREEN, offsetTop: 0 })
    expect(shell.style.height).toBe('800px')
    expect(shell.style.transform).toBe('')
    expect(root.hasAttribute('data-keyboard')).toBe(false)
  })

  it("doesn't take the browser's toolbars sliding in for a keyboard", () => {
    mount()
    vv.set({ height: SCREEN - 80 })
    expect(root.hasAttribute('data-keyboard')).toBe(false)
  })

  it('leaves the app alone while pinch-zoomed in (the visible area is then the zoomed view)', () => {
    const shell = mount()
    vv.set({ scale: 2, height: 400, offsetTop: 200 })
    expect(shell.style.height).toBe('800px')
    expect(shell.style.transform).toBe('')
  })

  it('stops following and cleans up when unmounted', () => {
    const view = render(<Pinned />)
    const shell = view.getByTestId('shell')
    vv.set({ height: 450, offsetTop: 350 })
    view.unmount()
    expect(shell.style.height).toBe('')
    expect(shell.style.transform).toBe('')
    expect(root.hasAttribute('data-keyboard')).toBe(false)
    vv.set({ height: 300, offsetTop: 10 })
    expect(shell.style.height).toBe('')
  })

  it('does nothing in browsers without visualViewport (the CSS height applies)', () => {
    delete window.visualViewport
    expect(mount().style.height).toBe('')
  })
})
