// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../src/hooks/useMediaUrl', () => ({ useMediaUrl: () => ({ url: 'blob:x', failed: false }) }))
const hook = { value: null }
vi.mock('../src/hooks/useMessages', () => ({ useMessages: () => hook.value }))
vi.mock('../src/lib/api/chats', () => ({ markConversationRead: vi.fn() }))
vi.mock('emoji-picker-react', () => ({ default: () => <div /> }))
// The real dialog resizes the photo on a canvas, which jsdom can't do; all that matters here is what it sends.
vi.mock('../src/components/chat/ImagePreviewDialog', () => ({
  default: ({ onSend }) => <button type="button" onClick={() => onSend({ blob: 'img' }, 'caption')}>Send photo</button>,
}))

import MessageBubble from '../src/components/chat/MessageBubble.jsx'
import MessageList from '../src/components/chat/MessageList.jsx'
import MessageActionsDialog from '../src/components/chat/MessageActionsDialog.jsx'
import ChatThread from '../src/components/chat/ChatThread.jsx'
import { ChatsContext } from '../src/hooks/chatsContext.js'
import { ToastProvider } from '../src/components/ui/toast.jsx'
import { SWIPE_REPLY_PX } from '../src/hooks/useMessageGestures.js'

const ME = 'me'
const msg = (id, over = {}) => ({
  id, conversation_id: 'c1', sender_id: 'f1', content: `text ${id}`, media_type: 'text', media_path: null, media_duration_ms: null,
  media_width: null, media_height: null, reply_to_id: null, created_at: new Date(Date.now() - 60_000).toISOString(), ...over,
})
const quote = (over = {}) => ({ status: 'ok', mine: false, author: 'Alice', text: 'lunch at 1?', ...over })

/** A finger dragging across `el` (touch by default), in a few steps like a real one. */
function drag(el, { dx = 0, dy = 0, pointerType = 'touch', release = 'up' } = {}) {
  const p = { pointerId: 7, isPrimary: true, pointerType }
  fireEvent.pointerDown(el, { ...p, clientX: 20, clientY: 20 })
  for (const f of [0.25, 0.5, 0.75, 1]) fireEvent.pointerMove(el, { ...p, clientX: 20 + dx * f, clientY: 20 + dy * f })
  if (release === 'up') fireEvent.pointerUp(el, { ...p, clientX: 20 + dx, clientY: 20 + dy })
  else if (release === 'cancel') fireEvent.pointerCancel(el, p)
}
const FAR_ENOUGH = SWIPE_REPLY_PX + 20

const bubble = (message, extra = {}) => {
  const h = { onRetry: vi.fn(), onDiscard: vi.fn(), onOpenImage: vi.fn(), onOpenActions: vi.fn(), onReply: vi.fn() }
  const view = render(<MessageBubble message={msg('m1', message)} mine={false} startsRun endsRun {...h} {...extra} />)
  return { ...view, h }
}
const slider = (text) => screen.getByText(text).closest('.group')

beforeEach(() => vi.clearAllMocks())

describe('swipe right to reply', () => {
  it('a swipe far enough replies to that message; the bubble follows the finger and springs back', () => {
    const { h } = bubble({})
    const text = screen.getByText('text m1')
    const p = { pointerId: 7, isPrimary: true, pointerType: 'touch' }
    fireEvent.pointerDown(text, { ...p, clientX: 20, clientY: 20 })
    fireEvent.pointerMove(text, { ...p, clientX: 50, clientY: 22 })
    expect(slider('text m1').style.transform).toMatch(/translateX\(\d+px\)/) // it moves with the finger
    fireEvent.pointerMove(text, { ...p, clientX: 20 + FAR_ENOUGH, clientY: 22 })
    fireEvent.pointerUp(text, { ...p, clientX: 20 + FAR_ENOUGH, clientY: 22 })
    expect(h.onReply).toHaveBeenCalledWith('m1')
    expect(slider('text m1').style.transform).toBe('') // and settles back
  })

  it('works on my own messages too', () => {
    const { h } = bubble({ sender_id: ME }, { mine: true })
    drag(screen.getByText('text m1'), { dx: FAR_ENOUGH })
    expect(h.onReply).toHaveBeenCalledWith('m1')
  })

  it.each([
    ['a short swipe', { dx: SWIPE_REPLY_PX / 2 }],
    ['scrolling the chat, even with a sideways drift', { dx: FAR_ENOUGH, dy: FAR_ENOUGH * 2 }],
    ['a swipe to the left', { dx: -FAR_ENOUGH }],
    ['a mouse drag (that selects text on a computer)', { dx: FAR_ENOUGH, pointerType: 'mouse' }],
    ['a swipe the browser cancelled', { dx: FAR_ENOUGH, release: 'cancel' }],
  ])('%s does not reply', (_name, gesture) => {
    const { h } = bubble({})
    drag(screen.getByText('text m1'), gesture)
    expect(h.onReply).not.toHaveBeenCalled()
    expect(slider('text m1').style.transform).toBe('')
  })

  it.each([
    ['still sending', { pending: true }],
    ['failed to send', { failed: true }],
    ['deleted', { deleted_at: 'x', content: null }],
  ])('a message that is %s cannot be swiped', (_name, over) => {
    const { h } = bubble(over, { onRetry: vi.fn(), onDiscard: vi.fn() })
    drag(screen.getByText(over.deleted_at ? 'This message was deleted' : 'text m1'), { dx: FAR_ENOUGH })
    expect(h.onReply).not.toHaveBeenCalled()
  })

  it("dragging a voice note's seek bar seeks, it doesn't reply", () => {
    const { h } = bubble({ media_type: 'audio', media_path: 'c/v.webm', media_duration_ms: 9000, content: '' })
    drag(screen.getByRole('slider'), { dx: FAR_ENOUGH })
    expect(h.onReply).not.toHaveBeenCalled()
  })

  it("lifting the finger after swiping a photo doesn't also open it, but the next tap does", () => {
    const { h } = bubble({ media_type: 'image', media_path: 'c/p.jpg', media_width: 400, media_height: 300, content: '' })
    const photo = screen.getByRole('button', { name: /Open photo/ })
    drag(photo, { dx: FAR_ENOUGH })
    fireEvent.click(photo, { detail: 1 }) // the click a touch release produces
    expect(h.onReply).toHaveBeenCalled()
    expect(h.onOpenImage).not.toHaveBeenCalled()

    drag(photo) // a plain tap: down and up in place
    fireEvent.click(photo, { detail: 1 })
    expect(h.onOpenImage).toHaveBeenCalled()
  })

  it('only touch ghosts are swallowed: a keyboard click right after a swipe still works', () => {
    const { h } = bubble({ media_type: 'image', media_path: 'c/p.jpg', media_width: 400, media_height: 300, content: '' })
    const photo = screen.getByRole('button', { name: /Open photo/ })
    drag(photo, { dx: FAR_ENOUGH })
    fireEvent.click(photo, { detail: 0 }) // Enter / Space on a focused button
    expect(h.onOpenImage).toHaveBeenCalled()
  })
})

describe('a reply shows the message it quotes', () => {
  it('who wrote it and what it said, above the reply', () => {
    bubble({ content: 'sure!', reply_to_id: 'q' }, { quote: quote() })
    const block = screen.getByText('lunch at 1?').closest('div')
    expect(block).toHaveTextContent('In reply to Alice')
    expect(screen.getByText('sure!')).toBeInTheDocument()
  })

  it('tapping the quote goes to the original when it is loaded', async () => {
    const onJumpToQuote = vi.fn()
    bubble({ reply_to_id: 'q' }, { quote: quote(), onJumpToQuote })
    await userEvent.setup().click(screen.getByRole('button', { name: /In reply to Alice: lunch at 1\?/ }))
    expect(onJumpToQuote).toHaveBeenCalledWith('q')
  })

  it('a quote with nowhere to go is not a button', () => {
    bubble({ reply_to_id: 'q' }, { quote: quote({ status: 'unavailable', author: '', text: 'Message unavailable' }) })
    expect(screen.getByText('Message unavailable')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /In reply to/ })).not.toBeInTheDocument()
  })

  it('a reply deleted for everyone shows only the tombstone', () => {
    bubble({ deleted_at: 'x', content: null, reply_to_id: 'q' }, { quote: quote() })
    expect(screen.getByText('This message was deleted')).toBeInTheDocument()
    expect(screen.queryByText('lunch at 1?')).not.toBeInTheDocument()
  })

  it('an emoji-only reply stays in its bubble (to hold the quote) instead of going big', () => {
    bubble({ content: '👍', reply_to_id: 'q' }, { quote: quote() })
    expect(screen.getByText('👍').className).not.toContain('text-5xl')
  })
})

describe('MessageList: quotes and jumping to the original', () => {
  const props = (over = {}) => ({
    meId: ME, friendName: 'Alice', status: 'ready', error: '', hasMore: false, loadingMore: false,
    onLoadEarlier: vi.fn(), onReload: vi.fn(), onRetry: vi.fn(), onDiscard: vi.fn(), onOpenImage: vi.fn(), onOpenActions: vi.fn(), onReply: vi.fn(), ...over,
  })
  const original = msg('o', { sender_id: ME, content: 'are we still on?' })
  const reply = msg('r', { content: 'yes!', reply_to_id: 'o', created_at: new Date().toISOString() })
  let scrolled
  beforeEach(() => {
    scrolled = []
    window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() { scrolled.push(this.dataset.messageId) }
  })
  afterEach(() => { vi.useRealTimers(); delete window.HTMLElement.prototype.scrollIntoView })

  it('reads the quote from the loaded original, so it says "You" and follows edits', () => {
    const { rerender } = render(<MessageList {...props({ messages: [original, reply] })} />)
    expect(screen.getByRole('button', { name: 'In reply to You: are we still on?. Show the original message' })).toBeInTheDocument()
    rerender(<MessageList {...props({ messages: [{ ...original, content: 'are we still on tonight?', edited_at: 'x' }, reply] })} />)
    expect(screen.getByRole('button', { name: /In reply to You: are we still on tonight\?/ })).toBeInTheDocument()
  })

  it('tapping the quote scrolls the original into view and flashes it briefly', () => {
    vi.useFakeTimers()
    render(<MessageList {...props({ messages: [original, reply] })} />)
    fireEvent.click(screen.getByRole('button', { name: /In reply to You/ }))
    expect(scrolled).toEqual(['o'])
    const row = screen.getByText('are we still on?', { selector: 'p' }).closest('[data-message-id]')
    expect(row.className).toContain('bg-blue-500/15')
    act(() => { vi.advanceTimersByTime(2000) })
    expect(row.className).not.toContain('bg-blue-500/15')
  })

  it('uses a fetched original when the quoted message is older than the loaded history', () => {
    const originals = new Map([['o', { ...original, sender_id: 'f1', content: 'from last week' }]])
    render(<MessageList {...props({ messages: [reply], originals })} />)
    expect(screen.getByText('from last week')).toBeInTheDocument()
    expect(screen.getByText('Alice')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /In reply to/ })).not.toBeInTheDocument() // not on screen: nothing to scroll to
  })

  it('shows "Loading…" until the original arrives, and "Message unavailable" for one I deleted for me', () => {
    const { rerender } = render(<MessageList {...props({ messages: [reply] })} />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    rerender(<MessageList {...props({ messages: [reply], originals: new Map([['o', null]]) })} />)
    expect(screen.getByText('Message unavailable')).toBeInTheDocument()
  })
})

describe('Reply in the message options (for mouse and keyboard)', () => {
  const dialog = (message, h = {}) => {
    const props = { onClose: vi.fn(), onReply: vi.fn(), onEdit: vi.fn(), onDeleteForEveryone: vi.fn(), onDeleteForMe: vi.fn(), ...h }
    render(<MessageActionsDialog message={message} meId={ME} friendName="Alice" {...props} />)
    return props
  }
  it('replies to that message and closes', async () => {
    const h = dialog(msg('t'))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Reply' }))
    expect(h.onReply).toHaveBeenCalledWith('t')
    expect(h.onClose).toHaveBeenCalled()
  })
  it('is not offered on a deleted message', () => {
    dialog(msg('t', { deleted_at: 'x', content: null }))
    expect(screen.queryByRole('button', { name: 'Reply' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  })
})

describe('replying in a conversation', () => {
  const friend = { friendId: 'f1', name: 'Alice', email: 'a@x.co', lastSeenAt: null, unread: 0 }
  let m
  function mount(messages) {
    m = {
      messages, originals: new Map(), status: 'ready', error: '', hasMore: false, loadingMore: false, loadEarlier: vi.fn(), reload: vi.fn(),
      sendText: vi.fn(), sendImage: vi.fn(), sendAudio: vi.fn(), retry: vi.fn(), discard: vi.fn(),
      editMessage: vi.fn(async () => {}), deleteMessage: vi.fn(async () => {}), hideMessage: vi.fn(async () => {}), notifyTyping: vi.fn(), friendTyping: false,
    }
    hook.value = m
    const ctx = { setActiveConversation: vi.fn(), markReadLocal: vi.fn(), refresh: vi.fn(), onlineIds: new Set(), wentOffline: {} }
    return render(
      <MemoryRouter>
        <ToastProvider>
          <ChatsContext.Provider value={ctx}>
            <ChatThread conversationId="c1" meId={ME} friend={friend} />
          </ChatsContext.Provider>
        </ToastProvider>
      </MemoryRouter>,
    )
  }
  const replyBar = () => screen.queryByRole('button', { name: 'Cancel reply' })?.parentElement ?? null
  const openOptions = (u, text) => u.click(within(screen.getByText(text).closest('.group')).getByRole('button', { name: 'Message options' }))

  it('swipe a message, type, send: the text goes out as a reply to it and the box is back to normal', async () => {
    const u = userEvent.setup()
    mount([msg('a', { content: 'lunch at 1?' }), msg('b')])
    drag(screen.getByText('lunch at 1?'), { dx: FAR_ENOUGH })

    expect(replyBar()).toHaveTextContent('Alice')
    expect(replyBar()).toHaveTextContent('lunch at 1?')
    const box = screen.getByLabelText('Message')
    expect(box).toHaveFocus() // ready to type straight away
    await u.type(box, 'sure{Enter}')
    expect(m.sendText).toHaveBeenCalledWith('sure', { replyToId: 'a' })
    expect(replyBar()).toBeNull()

    await u.type(box, 'and then?{Enter}')
    expect(m.sendText).toHaveBeenLastCalledWith('and then?', { replyToId: null }) // only the first one was a reply
  })

  it('Reply from the options menu does the same, and quotes my own messages as "You"', async () => {
    const u = userEvent.setup()
    mount([msg('a', { sender_id: ME, content: 'running late' })])
    await openOptions(u, 'running late')
    await u.click(screen.getByRole('button', { name: 'Reply' }))
    expect(replyBar()).toHaveTextContent('You')
    expect(replyBar()).toHaveTextContent('running late')
  })

  it('the X or Esc cancels the reply and keeps what I typed', async () => {
    const u = userEvent.setup()
    mount([msg('a')])
    const box = screen.getByLabelText('Message')
    await u.type(box, 'draft')
    drag(screen.getByText('text a'), { dx: FAR_ENOUGH })
    await u.click(screen.getByRole('button', { name: 'Cancel reply' }))
    expect(replyBar()).toBeNull()
    expect(box).toHaveValue('draft')

    drag(screen.getByText('text a'), { dx: FAR_ENOUGH })
    await u.type(screen.getByLabelText('Message'), '{Escape}')
    expect(replyBar()).toBeNull()
    await u.type(screen.getByLabelText('Message'), '{Enter}')
    expect(m.sendText).toHaveBeenCalledWith('draft', { replyToId: null })
  })

  it('swiping another message switches the reply to that one', () => {
    mount([msg('a'), msg('b')])
    drag(screen.getByText('text a'), { dx: FAR_ENOUGH })
    drag(screen.getByText('text b'), { dx: FAR_ENOUGH })
    expect(replyBar()).toHaveTextContent('text b')
    expect(replyBar()).not.toHaveTextContent('text a')
  })

  it('a photo sent while replying is the reply', async () => {
    const u = userEvent.setup()
    mount([msg('a')])
    drag(screen.getByText('text a'), { dx: FAR_ENOUGH })
    const input = document.querySelector('input[type="file"]')
    await u.upload(input, new File(['x'], 'p.png', { type: 'image/png' }))
    await u.click(screen.getByRole('button', { name: 'Send photo' }))
    expect(m.sendImage).toHaveBeenCalledWith({ blob: 'img' }, 'caption', { replyToId: 'a' })
    expect(replyBar()).toBeNull()
  })

  describe('replying and editing replace each other', () => {
    const both = () => mount([msg('mine', { sender_id: ME, content: 'my text' }), msg('theirs', { content: 'their text' })])

    it('starting an edit ends the reply (it does not come back after the edit)', async () => {
      const u = userEvent.setup()
      both()
      drag(screen.getByText('their text'), { dx: FAR_ENOUGH })
      await openOptions(u, 'my text')
      await u.click(screen.getByRole('button', { name: /Edit message/ }))
      expect(screen.getByText('Editing message')).toBeInTheDocument()
      expect(replyBar()).toBeNull()
      await u.click(screen.getByRole('button', { name: 'Cancel editing' }))
      expect(replyBar()).toBeNull()
    })

    it('starting a reply ends the edit, without saving it', async () => {
      const u = userEvent.setup()
      both()
      await openOptions(u, 'my text')
      await u.click(screen.getByRole('button', { name: /Edit message/ }))
      drag(screen.getByText('their text'), { dx: FAR_ENOUGH })
      expect(screen.queryByText('Editing message')).not.toBeInTheDocument()
      expect(replyBar()).toHaveTextContent('their text')
      expect(m.editMessage).not.toHaveBeenCalled()
    })
  })

  it('the reply goes away if the message it answers disappears from the chat', () => {
    const view = mount([msg('a'), msg('b')])
    drag(screen.getByText('text a'), { dx: FAR_ENOUGH })
    hook.value = { ...m, messages: [msg('b')] } // e.g. deleted for me in another tab
    view.rerender(
      <MemoryRouter>
        <ToastProvider>
          <ChatsContext.Provider value={{ setActiveConversation: vi.fn(), markReadLocal: vi.fn(), refresh: vi.fn(), onlineIds: new Set(), wentOffline: {} }}>
            <ChatThread conversationId="c1" meId={ME} friend={friend} />
          </ChatsContext.Provider>
        </ToastProvider>
      </MemoryRouter>,
    )
    expect(replyBar()).toBeNull()
  })
})
