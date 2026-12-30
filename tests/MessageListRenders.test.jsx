// @vitest-environment jsdom
// Message bubbles only redraw when something they show changed. Redrawing every bubble whenever the
// other person started or stopped typing (or anything else changed) made the chat feel slow.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// Every bubble calls this hook once per render: it counts the redraws.
const renders = vi.hoisted(() => ({ count: 0 }))
vi.mock('../src/hooks/useMessageGestures', () => ({
  useMessageGestures: () => { renders.count += 1; return { rowProps: {}, contentRef: undefined, iconRef: undefined } },
}))

import MessageList from '../src/components/chat/MessageList.jsx'

const ME = 'me'
const at = (min) => new Date(Date.UTC(2026, 11, 30, 10, min)).toISOString()
const msg = (id, min, over = {}) => ({
  id, conversation_id: 'c', sender_id: 'friend', content: `text ${id}`, media_type: 'text', media_path: null,
  media_duration_ms: null, reply_to_id: null, created_at: at(min), ...over,
})
const original = msg('a', 1)
const reply = msg('b', 2, { sender_id: ME, content: 'sure', reply_to_id: 'a' })
const plain = msg('c', 3)
const reactions = new Map([['c', { friend: { emoji: '❤️', at: at(4) } }]])
// ChatThread keeps these stable, so a test that re-renders the list hands over the same ones.
const handlers = {
  onLoadEarlier: vi.fn(), onReload: vi.fn(), onRetry: vi.fn(), onDiscard: vi.fn(), onOpenImage: vi.fn(),
  onOpenActions: vi.fn(), onReply: vi.fn(), onOpenReactions: vi.fn(),
}
const list = (over = {}) => (
  <MessageList messages={[original, reply, plain]} reactions={reactions} meId={ME} friendName="Alice" status="ready" error="" hasMore={false} loadingMore={false} {...handlers} {...over} />
)

beforeEach(() => { renders.count = 0 })

describe('message bubbles redraw only when they change', () => {
  it('not when the other person starts or stops typing', () => {
    const { rerender } = render(list())
    expect(renders.count).toBe(3)
    rerender(list({ friendTyping: true }))
    rerender(list({ friendTyping: false }))
    expect(renders.count).toBe(3)
  })

  it('only the one whose reactions changed', () => {
    const { rerender } = render(list())
    rerender(list({ reactions: new Map([...reactions, ['a', { friend: { emoji: '👍', at: at(5) } }]]) }))
    expect(renders.count).toBe(4)
    expect(screen.getAllByRole('button', { name: /^Reactions:/ })).toHaveLength(2)
  })

  it('an edited message, and the reply quoting it', () => {
    const { rerender } = render(list())
    const edited = { ...original, content: 'lunch at 2?', edited_at: at(6) }
    rerender(list({ messages: [edited, reply, plain] }))
    expect(renders.count).toBe(5)
    expect(screen.getByRole('button', { name: /lunch at 2\?/ })).toBeInTheDocument() // the quote shows the edit
  })

  it('tapping a quote still scrolls to and flashes the original', async () => {
    const scrollIntoView = vi.fn()
    window.HTMLElement.prototype.scrollIntoView = scrollIntoView
    render(list())
    await userEvent.setup().click(screen.getByRole('button', { name: /In reply to Alice: text a/ }))
    const row = document.querySelector('[data-message-id="a"]')
    expect(scrollIntoView).toHaveBeenCalled()
    expect(scrollIntoView.mock.contexts[0]).toBe(row)
    expect(row.className).toContain('bg-blue-500/15')
    delete window.HTMLElement.prototype.scrollIntoView
  })
})
