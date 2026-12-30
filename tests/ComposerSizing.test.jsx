// @vitest-environment jsdom
// The message box grows with its text up to ~5 lines. Measuring it collapses it and lays out the whole
// chat again, so that must only happen when it may need to get shorter, never on every keystroke.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

vi.mock('../src/hooks/useVoiceRecorder', () => ({
  useVoiceRecorder: () => ({ phase: 'idle', elapsedMs: 0, level: 0, start: vi.fn(), stop: vi.fn(), cancel: vi.fn() }),
}))

import Composer from '../src/components/chat/Composer.jsx'
import { ToastProvider } from '../src/components/ui/toast.jsx'

// jsdom has no layout: a tiny one for textareas. 24px lines plus 20px padding, one line when no height is set.
const LINE = 24
const PAD = 20
const ONE_LINE = LINE + PAD
const proto = window.HTMLTextAreaElement.prototype
const collapses = [] // every time the box is put back to its natural size, to measure it
beforeAll(() => {
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get() { return parseFloat(this.style.height) || ONE_LINE } })
  Object.defineProperty(proto, 'scrollHeight', {
    configurable: true,
    get() { return Math.max(this.value.split('\n').length * LINE + PAD, this.clientHeight) },
  })
})
afterAll(() => {
  delete proto.clientHeight
  delete proto.scrollHeight
})

let n = 0
const mount = () => render(<ToastProvider><Composer conversationId={`sizing-${++n}`} disabled={false} onSendText={vi.fn()} onPickImage={vi.fn()} onSendAudio={vi.fn()} /></ToastProvider>)
const box = () => screen.getByLabelText('Message')
const type = (value) => fireEvent.change(box(), { target: { value } })
const lines = (k) => Array.from({ length: k }, (_, i) => `line ${i + 1}`).join('\n')
const watchCollapses = () => {
  const style = box().style
  const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(style), 'height')?.set
  collapses.length = 0
  if (!set) return
  Object.defineProperty(style, 'height', {
    configurable: true,
    get: () => style.getPropertyValue('height'),
    set: (v) => { if (v === '' || v === 'auto') collapses.push(v); style.setProperty('height', v) },
  })
}

describe('message box height', () => {
  it('typing on one line never touches the size (no re-layout of the chat per keystroke)', () => {
    mount()
    watchCollapses()
    for (const t of ['h', 'he', 'hel', 'hell', 'hello', 'hello there']) type(t)
    expect(box().style.height).toBe('')
    expect(collapses).toEqual([])
  })

  it('grows a line at a time without collapsing first, and stops at about five lines', () => {
    mount()
    watchCollapses()
    type(lines(2))
    expect(box().style.height).toBe(`${2 * LINE + PAD}px`)
    type(`${lines(2)} and more`) // longer, same line
    expect(box().style.height).toBe(`${2 * LINE + PAD}px`)
    type(`${lines(2)} and more\nline 3`)
    expect(box().style.height).toBe(`${3 * LINE + PAD}px`)
    type(`${lines(2)} and more\n${lines(9)}`)
    expect(box().style.height).toBe('140px') // then it scrolls
    type(`${lines(2)} and more\n${lines(12)}`)
    expect(box().style.height).toBe('140px')
    expect(collapses).toEqual([])
  })

  it('shrinks again as text is deleted, back to its natural one-line size', () => {
    mount()
    type(lines(9))
    type(lines(8)) // still more than fits: stays put
    expect(box().style.height).toBe('140px')
    type(lines(3))
    expect(box().style.height).toBe(`${3 * LINE + PAD}px`)
    type('line 1')
    expect(box().style.height).toBe('')
  })

  it('shrinks when lines are replaced by the same amount of text on one line', () => {
    mount()
    type('a\nb\nc')
    expect(box().style.height).toBe(`${3 * LINE + PAD}px`)
    type('a b c')
    expect(box().style.height).toBe('')
  })

  it('opens at the right height for a long draft', () => {
    const { unmount } = mount()
    type(lines(3))
    unmount() // the draft is kept for this conversation
    render(<ToastProvider><Composer conversationId={`sizing-${n}`} disabled={false} onSendText={vi.fn()} onPickImage={vi.fn()} onSendAudio={vi.fn()} /></ToastProvider>)
    expect(box()).toHaveValue(lines(3))
    expect(box().style.height).toBe(`${3 * LINE + PAD}px`)
  })
})
