// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../src/hooks/useMediaUrl', () => ({ useMediaUrl: () => ({ url: 'blob:x', failed: false }) }))
const hook = { value: null }
vi.mock('../src/hooks/useMessages', () => ({ useMessages: () => hook.value }))
vi.mock('../src/lib/api/chats', () => ({ markConversationRead: vi.fn() }))
// the full picker: one button standing in for the whole emoji grid
vi.mock('emoji-picker-react', () => ({ default: ({ onEmojiClick }) => <button type="button" onClick={() => onEmojiClick({ emoji: '🎉' })}>Pick 🎉</button> }))

import MessageBubble from '../src/components/chat/MessageBubble.jsx'
import MessageActionsDialog from '../src/components/chat/MessageActionsDialog.jsx'
import ChatThread from '../src/components/chat/ChatThread.jsx'
import { ChatsContext } from '../src/hooks/chatsContext.js'
import { ToastProvider } from '../src/components/ui/toast.jsx'
import { LONG_PRESS_MS } from '../src/hooks/useMessageGestures.js'
import { summarizeReactions } from '../src/lib/reactions.js'

const ME = 'me'
const FRIEND = 'f1'
const msg = (id, over = {}) => ({
  id, conversation_id: 'c1', sender_id: FRIEND, content: `text ${id}`, media_type: 'text', media_path: null, media_duration_ms: null,
  media_width: null, media_height: null, reply_to_id: null, created_at: new Date(Date.now() - 60_000).toISOString(), ...over,
})
const summary = (byUser) => summarizeReactions(byUser, { meId: ME, friendName: 'Alice' })
const touch = { pointerId: 3, isPrimary: true, pointerType: 'touch', clientX: 30, clientY: 30 }

const bubble = (message, extra = {}) => {
  const h = { onRetry: vi.fn(), onDiscard: vi.fn(), onOpenImage: vi.fn(), onOpenActions: vi.fn(), onReply: vi.fn(), onOpenReactions: vi.fn() }
  render(<MessageBubble message={msg('m1', message)} mine={false} startsRun endsRun {...h} {...extra} />)
  return h
}

beforeEach(() => vi.clearAllMocks())
afterEach(() => vi.useRealTimers())

describe('the reactions pill under a bubble', () => {
  it('shows each emoji once, with a count when more than one person reacted, and says who to screen readers', () => {
    bubble({}, { reactions: summary({ [ME]: { emoji: '👍', at: '1' }, [FRIEND]: { emoji: '❤️', at: '2' } }) })
    const pill = screen.getByRole('button', { name: 'Reactions: You 👍, Alice ❤️' })
    expect(pill).toHaveTextContent('👍❤️2')
  })

  it('a single reaction has no count', () => {
    bubble({}, { reactions: summary({ [FRIEND]: { emoji: '😂', at: '1' } }) })
    expect(screen.getByRole('button', { name: 'Reactions: Alice 😂' })).toHaveTextContent(/^😂$/)
  })

  it('tapping it shows who reacted', async () => {
    const h = bubble({}, { reactions: summary({ [FRIEND]: { emoji: '😂', at: '1' } }) })
    await userEvent.setup().click(screen.getByRole('button', { name: /Reactions:/ }))
    expect(h.onOpenReactions).toHaveBeenCalledWith('m1')
  })

  it('a deleted message shows no reactions', () => {
    bubble({ deleted_at: 'x', content: null }, { reactions: summary({ [FRIEND]: { emoji: '😂', at: '1' } }) })
    expect(screen.queryByRole('button', { name: /Reactions:/ })).not.toBeInTheDocument()
  })
})

describe('opening the message sheet', () => {
  it('a long press on a touch screen opens it', () => {
    vi.useFakeTimers()
    const h = bubble({})
    fireEvent.pointerDown(screen.getByText('text m1'), touch)
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS - 50) })
    expect(h.onOpenActions).not.toHaveBeenCalled() // not yet: that's still a tap
    act(() => { vi.advanceTimersByTime(60) })
    expect(h.onOpenActions).toHaveBeenCalledWith('m1')
  })

  it.each([
    ['letting go early (a tap)', (el) => fireEvent.pointerUp(el, touch)],
    ['moving the finger (scrolling or swiping)', (el) => fireEvent.pointerMove(el, { ...touch, clientY: 80 })],
    ['the browser cancelling the touch', (el) => fireEvent.pointerCancel(el, touch)],
  ])('%s is not a long press', (_name, interrupt) => {
    vi.useFakeTimers()
    const h = bubble({})
    const el = screen.getByText('text m1')
    fireEvent.pointerDown(el, touch)
    interrupt(el)
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS * 2) })
    expect(h.onOpenActions).not.toHaveBeenCalled()
  })

  it('holding the mouse button does nothing special (it selects text on a computer)', () => {
    vi.useFakeTimers()
    const h = bubble({})
    fireEvent.pointerDown(screen.getByText('text m1'), { ...touch, pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS * 2) })
    expect(h.onOpenActions).not.toHaveBeenCalled()
  })

  it("Android's own long-press menu opens ours instead (right away, and only once)", () => {
    vi.useFakeTimers()
    const h = bubble({})
    const el = screen.getByText('text m1')
    fireEvent.pointerDown(el, touch)
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    el.dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(true)
    expect(h.onOpenActions).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS * 2) })
    expect(h.onOpenActions).toHaveBeenCalledTimes(1)
  })

  it('a right-click on a computer keeps the browser menu', () => {
    bubble({})
    const el = screen.getByText('text m1')
    fireEvent.pointerDown(el, { ...touch, pointerType: 'mouse', button: 2 }) // a right-click starts like any press
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    el.dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(false)
  })

  it("lifting the finger after a long press on a photo doesn't also open the photo", () => {
    vi.useFakeTimers()
    const h = bubble({ media_type: 'image', media_path: 'c/p.jpg', media_width: 400, media_height: 300, content: '' })
    const photo = screen.getByRole('button', { name: /Open photo/ })
    fireEvent.pointerDown(photo, touch)
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS) })
    fireEvent.pointerUp(photo, touch)
    fireEvent.click(photo, { detail: 1 })
    expect(h.onOpenActions).toHaveBeenCalled()
    expect(h.onOpenImage).not.toHaveBeenCalled()
  })

  it('on a computer, the React button (shown on hover) opens it', async () => {
    const h = bubble({})
    await userEvent.setup().click(screen.getByRole('button', { name: 'React' }))
    expect(h.onOpenActions).toHaveBeenCalledWith('m1')
  })

  it('unsent and deleted messages have no React button', () => {
    bubble({ pending: true })
    expect(screen.queryByRole('button', { name: 'React' })).not.toBeInTheDocument()
    document.body.innerHTML = ''
    bubble({ deleted_at: 'x', content: null })
    expect(screen.queryByRole('button', { name: 'React' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Message options' })).toBeInTheDocument() // can still be deleted for me
  })
})

describe('reacting in the message sheet', () => {
  const dialog = (message, over = {}) => {
    const props = { onClose: vi.fn(), onReact: vi.fn(), onReply: vi.fn(), onCopy: vi.fn(), onEdit: vi.fn(), onDeleteForEveryone: vi.fn(), onDeleteForMe: vi.fn(), ...over }
    render(<MessageActionsDialog message={message} meId={ME} friendName="Alice" {...props} />)
    return props
  }

  it('offers the six quick reactions; picking one reacts and closes', async () => {
    const h = dialog(msg('t'))
    const bar = screen.getByRole('group', { name: 'React' })
    expect(within(bar).getAllByRole('button', { name: /^React with/ }).map((b) => b.textContent)).toEqual(['👍', '❤️', '😂', '😮', '😢', '🙏'])
    await userEvent.setup().click(screen.getByRole('button', { name: 'React with 😮' }))
    expect(h.onReact).toHaveBeenCalledWith('t', '😮')
    expect(h.onClose).toHaveBeenCalled()
  })

  it('shows my current reaction pressed; picking it again takes it off', async () => {
    const h = dialog(msg('t'), { reactions: summary({ [ME]: { emoji: '❤️', at: '1' } }) })
    const mine = screen.getByRole('button', { name: 'Remove your ❤️ reaction' })
    expect(mine).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'React with 👍' })).toHaveAttribute('aria-pressed', 'false')
    await userEvent.setup().click(mine)
    expect(h.onReact).toHaveBeenCalledWith('t', '❤️') // the hook turns "same again" into "take it off"
  })

  it('"+" opens the full picker for any emoji, and a reaction from there shows in the row next time', async () => {
    const u = userEvent.setup()
    const h = dialog(msg('t'))
    await u.click(screen.getByRole('button', { name: 'More emoji' }))
    await u.click(await screen.findByRole('button', { name: 'Pick 🎉' }))
    expect(h.onReact).toHaveBeenCalledWith('t', '🎉')

    document.body.innerHTML = ''
    dialog(msg('t'), { reactions: summary({ [ME]: { emoji: '🎉', at: '1' } }) })
    expect(screen.getByRole('button', { name: 'Remove your 🎉 reaction' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('works on my own messages too, but not on deleted ones', () => {
    dialog(msg('t', { sender_id: ME }))
    expect(screen.getByRole('group', { name: 'React' })).toBeInTheDocument()
    document.body.innerHTML = ''
    dialog(msg('t', { deleted_at: 'x', content: null }))
    expect(screen.queryByRole('group', { name: 'React' })).not.toBeInTheDocument()
  })

  it('the reactions view lists who reacted; tapping mine takes it off', async () => {
    const h = dialog(msg('t'), { initialView: 'reactions', reactions: summary({ [FRIEND]: { emoji: '😂', at: '1' }, [ME]: { emoji: '👍', at: '2' } }) })
    expect(screen.getByRole('dialog', { name: 'Reactions' })).toBeInTheDocument()
    expect(screen.getByText('Alice').closest('li')).toHaveTextContent('Alice😂')
    expect(screen.queryByRole('button', { name: /Alice/ })).not.toBeInTheDocument() // not mine to remove
    await userEvent.setup().click(screen.getByRole('button', { name: 'Remove your 👍 reaction' }))
    expect(h.onReact).toHaveBeenCalledWith('t', null)
    expect(h.onClose).toHaveBeenCalled()
  })

  it('Copy is there for text and captions, not for a voice note or a deleted message', async () => {
    const h = dialog(msg('t'))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Copy' }))
    expect(h.onCopy).toHaveBeenCalledWith('t')
    for (const m of [msg('v', { media_type: 'audio', media_path: 'p', content: '' }), msg('d', { deleted_at: 'x', content: null })]) {
      document.body.innerHTML = ''
      dialog(m)
      expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument()
    }
  })
})

describe('reactions in a conversation', () => {
  const friend = { friendId: FRIEND, name: 'Alice', email: 'a@x.co', lastSeenAt: null, unread: 0 }
  let m
  function mount(messages, over = {}) {
    m = {
      messages, originals: new Map(), reactions: new Map(), status: 'ready', error: '', hasMore: false, loadingMore: false, loadEarlier: vi.fn(), reload: vi.fn(),
      sendText: vi.fn(), sendImage: vi.fn(), sendAudio: vi.fn(), retry: vi.fn(), discard: vi.fn(), react: vi.fn(async () => {}),
      editMessage: vi.fn(async () => {}), deleteMessage: vi.fn(async () => {}), hideMessage: vi.fn(async () => {}), notifyTyping: vi.fn(), friendTyping: false, ...over,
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
  const sheet = () => screen.queryByRole('dialog', { name: 'Message options' })

  it('long press, tap an emoji: it reacts to that message', async () => {
    vi.useFakeTimers()
    mount([msg('a'), msg('b')])
    fireEvent.pointerDown(screen.getByText('text b'), touch)
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS) })
    expect(sheet()).toBeInTheDocument()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'React with 👍' }), touch) // a new touch on the sheet
    fireEvent.click(screen.getByRole('button', { name: 'React with 👍' }), { detail: 1 })
    expect(m.react).toHaveBeenCalledWith('b', '👍')
    expect(sheet()).not.toBeInTheDocument()
  })

  it("the click left over from the long press doesn't close the sheet it just opened", () => {
    vi.useFakeTimers()
    mount([msg('a')])
    const text = screen.getByText('text a')
    fireEvent.pointerDown(text, touch)
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS) })
    fireEvent.pointerUp(text, touch)
    fireEvent.click(sheet(), { detail: 1 }) // lands on the backdrop, which normally closes it
    expect(sheet()).toBeInTheDocument()

    fireEvent.pointerDown(sheet(), touch) // a real tap on the backdrop still closes it
    fireEvent.click(sheet(), { detail: 1 })
    expect(sheet()).not.toBeInTheDocument()
  })

  it('tapping the pill opens the list of who reacted', async () => {
    mount([msg('a')], { reactions: new Map([['a', { [FRIEND]: { emoji: '😂', at: '1' } }]]) })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Reactions: Alice 😂' }))
    expect(screen.getByRole('dialog', { name: 'Reactions' })).toHaveTextContent('Alice')
  })

  it('tells the user when a reaction could not be saved', async () => {
    const u = userEvent.setup()
    mount([msg('a')], { react: vi.fn(async () => { throw new Error("Couldn't react to the message.") }) })
    await u.click(screen.getByRole('button', { name: 'React' }))
    await u.click(screen.getByRole('button', { name: 'React with 🙏' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't react")
  })

  it('Copy puts the text on the clipboard', async () => {
    const u = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    mount([msg('a', { content: 'call me at 5' })])
    await u.click(screen.getByRole('button', { name: 'Message options' }))
    await u.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledWith('call me at 5')
    expect(await screen.findByRole('status')).toHaveTextContent('Copied')
  })

  it('says so if the clipboard refuses', async () => {
    const u = userEvent.setup()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    mount([msg('a')])
    await u.click(screen.getByRole('button', { name: 'Message options' }))
    await u.click(screen.getByRole('button', { name: 'Copy' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't copy")
  })
})
