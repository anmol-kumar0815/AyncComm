// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'

vi.mock('../src/hooks/useMediaUrl', () => ({ useMediaUrl: () => ({ url: 'blob:x', failed: false }) }))
import MessageList from '../src/components/chat/MessageList.jsx'

const ME = 'me'
const msg = (id, over = {}) => ({
  id, conversation_id: 'c', sender_id: 'friend', content: `text ${id}`, media_type: 'text', media_path: null,
  media_duration_ms: null, created_at: new Date().toISOString(), ...over,
})
const props = (over = {}) => ({
  messages: [msg('a')], meId: ME, friendName: 'Alice', status: 'ready', error: '', hasMore: false, loadingMore: false,
  onLoadEarlier: vi.fn(), onReload: vi.fn(), onRetry: vi.fn(), onDiscard: vi.fn(), onOpenImage: vi.fn(), onOpenActions: vi.fn(), ...over,
})
const bubble = () => document.querySelector('[data-typing-indicator]')

let scrollTo
beforeEach(() => { scrollTo = vi.spyOn(window.HTMLElement.prototype, 'scrollTo').mockImplementation(() => {}) })
afterEach(() => scrollTo.mockRestore())

describe('typing bubble', () => {
  it('shows three dots at the bottom of the chat while they type, each starting a beat after the last', () => {
    render(<MessageList {...props({ messages: [msg('a'), msg('b')], friendTyping: true })} />)
    const log = screen.getByRole('log')
    expect(log.lastElementChild).toBe(bubble()) // below the newest message
    const dots = bubble().querySelectorAll('.animate-typing-dot')
    expect(dots).toHaveLength(3)
    expect([...dots].map((d) => d.style.animationDelay)).toEqual(['0ms', '160ms', '320ms'])
  })

  it('is not there when they are not typing, or before the chat has loaded', () => {
    const { rerender } = render(<MessageList {...props()} />)
    expect(bubble()).toBeNull()
    rerender(<MessageList {...props({ status: 'loading', messages: [], friendTyping: true })} />)
    expect(bubble()).toBeNull()
    rerender(<MessageList {...props({ status: 'error', messages: [], friendTyping: true })} />)
    expect(bubble()).toBeNull()
  })

  it('goes away when they stop', () => {
    const { rerender } = render(<MessageList {...props({ friendTyping: true })} />)
    rerender(<MessageList {...props({ friendTyping: false })} />)
    expect(bubble()).toBeNull()
  })

  it('also shows in a brand-new chat, under the "say hi" card', () => {
    render(<MessageList {...props({ messages: [], friendTyping: true })} />)
    expect(screen.getByText('No messages yet')).toBeInTheDocument()
    expect(bubble()).not.toBeNull()
  })

  it('sits close under their last message, but starts a new group after mine', () => {
    const { rerender } = render(<MessageList {...props({ messages: [msg('a')], friendTyping: true })} />)
    expect(bubble().className).toContain('mt-0.5')
    rerender(<MessageList {...props({ messages: [msg('a'), msg('b', { sender_id: ME })], friendTyping: true })} />)
    expect(bubble().className).toContain('mt-3')
  })

  it("is hidden from screen readers (the header's live \"typing…\" already says it)", () => {
    const { rerender } = render(<MessageList {...props()} />)
    const before = screen.getByRole('log').textContent
    rerender(<MessageList {...props({ friendTyping: true })} />)
    expect(bubble()).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByRole('log').textContent).toBe(before) // nothing extra read out in the conversation
  })

  it('scrolls into view when it appears and you are at the bottom of the chat', () => {
    const { rerender } = render(<MessageList {...props()} />)
    expect(scrollTo).not.toHaveBeenCalled()
    rerender(<MessageList {...props({ friendTyping: true })} />)
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }))
  })

  it('never pulls you down if you scrolled up to read older messages', () => {
    const { rerender } = render(<MessageList {...props()} />)
    const log = screen.getByRole('log')
    Object.defineProperties(log, {
      scrollHeight: { value: 3000, configurable: true },
      clientHeight: { value: 600, configurable: true },
      scrollTop: { value: 200, writable: true, configurable: true },
    })
    fireEvent.scroll(log)
    rerender(<MessageList {...props({ friendTyping: true })} />)
    expect(scrollTo).not.toHaveBeenCalled()
    expect(bubble()).not.toBeNull() // still there, waiting at the bottom
  })
})

describe('typing dots animation', () => {
  const css = readFileSync('src/index.css', 'utf8')
  it('bounces only for people who have not asked for reduced motion; for them it just fades', () => {
    expect(css).toMatch(/\.animate-typing-dot \{ animation: typing-fade [^}]*infinite; \}/)
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*\.animate-typing-dot \{ animation-name: typing-bounce; \}/)
    const fade = css.match(/@keyframes typing-fade \{[^\n]*/)[0]
    expect(fade).not.toContain('transform') // no movement in the reduced-motion version
  })
})
