// @vitest-environment jsdom
// Long chats keep only the newest messages on the page while you're at the bottom: every bubble on the
// page made each keystroke slower in Safari. Scrolling up (or tapping a quote) brings older ones back.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import MessageList from '../src/components/chat/MessageList.jsx'

const ME = 'me'
const at = (i) => new Date(Date.UTC(2026, 11, 30, 8) + i * 60_000).toISOString()
const msg = (i, over = {}) => ({
  id: `m${i}`, conversation_id: 'c', sender_id: 'friend', content: `text m${i}`, media_type: 'text', media_path: null,
  media_duration_ms: null, reply_to_id: null, created_at: at(i), ...over,
})
const make = (n) => Array.from({ length: n }, (_, i) => msg(i))
const handlers = {
  onLoadEarlier: vi.fn(), onReload: vi.fn(), onRetry: vi.fn(), onDiscard: vi.fn(), onOpenImage: vi.fn(),
  onOpenActions: vi.fn(), onReply: vi.fn(), onOpenReactions: vi.fn(),
}
const list = (messages, over = {}) => (
  <MessageList messages={messages} meId={ME} friendName="Alice" status="ready" error="" hasMore={false} loadingMore={false} {...handlers} {...over} />
)
const rows = () => [...document.querySelectorAll('[data-message-id]')].map((r) => r.dataset.messageId)

// jsdom has no layout: every row is 50px tall, the visible part of the chat 500px.
const ROW = 50
const VIEW = 500
function scroller() {
  const el = screen.getByRole('log')
  let top = 0
  const height = () => el.querySelectorAll('[data-message-id]').length * ROW
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: height })
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => VIEW })
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v) => { top = Math.max(0, Math.min(v, height() - VIEW)) } })
  const to = (v) => { el.scrollTop = v; fireEvent.scroll(el) }
  return { to, bottom: () => to(height()), top: () => top, gap: () => height() - top - VIEW }
}

let scrollIntoView
beforeEach(() => { scrollIntoView = vi.fn(); window.HTMLElement.prototype.scrollIntoView = scrollIntoView })
afterEach(() => { delete window.HTMLElement.prototype.scrollIntoView })

describe('long chats', () => {
  it('a short chat is all on the page', () => {
    render(list(make(30)))
    scroller().bottom()
    expect(rows()).toHaveLength(30)
  })

  it('at the bottom of a long chat only the newest 50 stay on the page, and you stay at the bottom', () => {
    render(list(make(120)))
    const s = scroller()
    expect(rows()).toHaveLength(120)
    s.bottom()
    expect(rows()).toHaveLength(50)
    expect(rows()[0]).toBe('m70')
    expect(s.gap()).toBe(0)
  })

  it('new messages keep piling up for a while before older ones are taken away in one go', () => {
    const messages = make(60)
    const view = render(list(messages))
    const s = scroller()
    s.bottom()
    expect(rows()).toHaveLength(60) // within the slack: nothing taken away yet
    const more = [...messages, ...Array.from({ length: 21 }, (_, i) => msg(60 + i))]
    view.rerender(list(more))
    s.bottom()
    expect(rows()).toHaveLength(50)
    expect(rows().at(-1)).toBe('m80')
  })

  it('scrolling up to the top brings the older ones back, keeping what you were reading in place', () => {
    render(list(make(120)))
    const s = scroller()
    s.bottom()
    s.to(100) // near the top of what's on the page
    expect(rows()).toHaveLength(100)
    expect(rows()[0]).toBe('m20')
    expect(s.top()).toBe(100 + 50 * ROW) // the 50 brought back are above: moved down by exactly their height
    s.to(0)
    expect(rows()).toHaveLength(120)
  })

  it('takes nothing away while you are reading further up', () => {
    const messages = make(120)
    const view = render(list(messages))
    const s = scroller()
    s.bottom()
    s.to(100)
    s.to(1000) // reading, well away from the bottom
    view.rerender(list([...messages, msg(120), msg(121)]))
    s.to(1100)
    expect(rows()).toHaveLength(102)
  })

  it('"Load earlier messages" only shows once everything already loaded is back on the page', () => {
    render(list(make(120), { hasMore: true }))
    const s = scroller()
    s.bottom()
    expect(screen.queryByRole('button', { name: 'Load earlier messages' })).not.toBeInTheDocument()
    s.to(0)
    s.to(0)
    expect(rows()).toHaveLength(120)
    expect(screen.getByRole('button', { name: 'Load earlier messages' })).toBeInTheDocument()
  })

  it('tapping a quote of a message that is no longer on the page brings it back and goes to it', async () => {
    const messages = [...make(119), msg(119, { sender_id: ME, content: 'yes!', reply_to_id: 'm5' })]
    render(list(messages))
    scroller().bottom()
    expect(rows()).not.toContain('m5')
    await userEvent.setup().click(screen.getByRole('button', { name: /In reply to Alice: text m5/ }))
    expect(rows()).toContain('m5')
    const row = document.querySelector('[data-message-id="m5"]')
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(row)
    expect(row.className).toContain('bg-blue-500/15')
  })
})
