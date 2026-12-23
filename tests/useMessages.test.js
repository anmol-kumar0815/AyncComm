// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

const channel = { handlers: [], subscribeCb: null, send: vi.fn() }
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    channel: vi.fn(() => ({
      on(_type, _filter, cb) { channel.handlers.push(cb); return this },
      subscribe(cb) { channel.subscribeCb = cb; cb('SUBSCRIBED'); return this },
      send: (...a) => channel.send(...a),
    })),
    removeChannel: vi.fn(),
  },
}))
vi.mock('../src/lib/api/messages', () => ({
  fetchMessages: vi.fn(),
  insertMessage: vi.fn(),
  uploadChatMedia: vi.fn(),
  fetchMessage: vi.fn(),
  fetchMessagesByIds: vi.fn(async () => []),
  fetchReactions: vi.fn(async () => []),
  reactToMessage: vi.fn(async () => {}),
  editMessage: vi.fn(),
  deleteMessage: vi.fn(),
  hideMessage: vi.fn(),
  clearChat: vi.fn(),
}))

import { useMessages } from '../src/hooks/useMessages.js'
import { clearChat, deleteMessage, editMessage, hideMessage, fetchMessage, fetchMessages, fetchMessagesByIds, fetchReactions, insertMessage, reactToMessage, uploadChatMedia } from '../src/lib/api/messages'

// channel.handlers order is the order useMessages registers them
const [ON_INSERT, ON_UPDATE, ON_TYPING, ON_HIDDEN, ON_REACTION_INSERT, ON_REACTION_UPDATE, ON_CLEARED] = [0, 1, 2, 3, 4, 5, 6]

const ME = 'me'
const FRIEND = 'friend'
const CONV = 'conv-1'
const row = (id, over = {}) => ({
  id, conversation_id: CONV, sender_id: FRIEND, content: id, media_type: 'text', media_path: null,
  media_mime: null, media_duration_ms: null, media_width: null, media_height: null,
  created_at: '2026-01-01T10:00:00Z', ...over,
})
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }

async function setup(history = [row('h1')]) {
  fetchMessages.mockResolvedValue({ messages: history, hasMore: false })
  const hook = renderHook(() => useMessages(CONV, ME))
  await waitFor(() => expect(hook.result.current.status).toBe('ready'))
  return hook
}

afterEach(() => vi.useRealTimers())
beforeEach(() => {
  vi.clearAllMocks()
  channel.handlers = []
  channel.send = vi.fn()
  let n = 0
  vi.stubGlobal('crypto', { randomUUID: () => `uuid-${++n}` })
  URL.createObjectURL = vi.fn(() => 'blob:local')
  URL.revokeObjectURL = vi.fn()
})

describe('loading', () => {
  it('shows history oldest-first once loaded', async () => {
    const { result } = await setup([row('a', { created_at: '2026-01-01T10:00:00Z' }), row('b', { created_at: '2026-01-01T10:01:00Z' })])
    expect(result.current.messages.map((m) => m.id)).toEqual(['a', 'b'])
  })
  it('reports a load failure and can retry', async () => {
    fetchMessages.mockRejectedValueOnce(new Error("Couldn't load messages."))
    const { result } = renderHook(() => useMessages(CONV, ME))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error).toMatch(/load/)
    fetchMessages.mockResolvedValueOnce({ messages: [row('a')], hasMore: false })
    await act(async () => { await result.current.reload() })
    expect(result.current.status).toBe('ready')
  })
  it('loads earlier pages and prepends them without duplicating', async () => {
    const { result } = await setup([row('b', { created_at: '2026-01-01T10:01:00Z' })])
    fetchMessages.mockResolvedValueOnce({ messages: [row('a', { created_at: '2026-01-01T10:00:00Z' }), row('b', { created_at: '2026-01-01T10:01:00Z' })], hasMore: true })
    await act(async () => { await result.current.loadEarlier() })
    expect(result.current.messages.map((m) => m.id)).toEqual(['a', 'b'])
    expect(result.current.hasMore).toBe(true)
    expect(fetchMessages).toHaveBeenLastCalledWith(CONV, { before: '2026-01-01T10:01:00Z' })
  })
})

describe('sending text', () => {
  it('shows the message instantly as pending, then confirms it with the server copy', async () => {
    const { result } = await setup()
    const d = deferred()
    insertMessage.mockReturnValueOnce(d.promise)

    act(() => { result.current.sendText('hello') })
    const pending = result.current.messages.find((m) => m.content === 'hello')
    expect(pending).toMatchObject({ pending: true, sender_id: ME, id: 'uuid-1' })

    await act(async () => { d.resolve(row('uuid-1', { sender_id: ME, content: 'hello', created_at: '2026-01-01T10:05:00Z' })) })
    const saved = result.current.messages.find((m) => m.id === 'uuid-1')
    expect(saved.pending).toBeUndefined()
    expect(saved.created_at).toBe('2026-01-01T10:05:00Z')

    const payload = insertMessage.mock.calls[0][0]
    expect(payload).toMatchObject({ id: 'uuid-1', conversation_id: CONV, sender_id: ME, content: 'hello', media_type: 'text' })
    expect(payload).not.toHaveProperty('created_at') // the server's clock decides
  })

  it('does not duplicate when realtime echoes our own message before the insert returns', async () => {
    const { result } = await setup()
    const d = deferred()
    insertMessage.mockReturnValueOnce(d.promise)
    act(() => { result.current.sendText('hi') })

    const server = row('uuid-1', { sender_id: ME, content: 'hi', created_at: '2026-01-01T10:05:00Z' })
    act(() => { channel.handlers[ON_INSERT]({ new: server }) }) // echo wins the race
    await act(async () => { d.resolve(server) })

    expect(result.current.messages.filter((m) => m.id === 'uuid-1')).toHaveLength(1)
    expect(result.current.messages.find((m) => m.id === 'uuid-1').pending).toBeUndefined()
  })

  it('shows messages from the other person as they arrive', async () => {
    const { result } = await setup()
    act(() => { channel.handlers[ON_INSERT]({ new: row('in-1', { created_at: '2026-01-01T11:00:00Z' }) }) })
    expect(result.current.messages.at(-1).id).toBe('in-1')
  })
})

describe('failure and retry', () => {
  it('marks a failed send, keeps the text, and retry delivers the same message id', async () => {
    const { result } = await setup()
    insertMessage.mockRejectedValueOnce(Object.assign(new Error("Can't reach the server."), { code: undefined }))
    await act(async () => { result.current.sendText('lost?') })
    const failed = result.current.messages.find((m) => m.id === 'uuid-1')
    expect(failed).toMatchObject({ failed: true, pending: false, content: 'lost?' })
    expect(failed.error).toMatch(/reach the server/)

    insertMessage.mockResolvedValueOnce(row('uuid-1', { sender_id: ME, content: 'lost?' }))
    await act(async () => { result.current.retry('uuid-1') })
    const ok = result.current.messages.find((m) => m.id === 'uuid-1')
    expect(ok.failed).toBeUndefined()
    expect(ok.pending).toBeUndefined()
    expect(insertMessage.mock.calls.map((c) => c[0].id)).toEqual(['uuid-1', 'uuid-1'])
    expect(result.current.messages.filter((m) => m.content === 'lost?')).toHaveLength(1)
  })

  it('treats "already exists" on retry as success (the first attempt landed, we lost the reply)', async () => {
    const { result } = await setup()
    insertMessage.mockRejectedValueOnce(new Error('timeout'))
    await act(async () => { result.current.sendText('once') })

    insertMessage.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505' }))
    fetchMessage.mockResolvedValueOnce(row('uuid-1', { sender_id: ME, content: 'once' }))
    await act(async () => { result.current.retry('uuid-1') })

    expect(fetchMessage).toHaveBeenCalledWith('uuid-1')
    const matches = result.current.messages.filter((m) => m.id === 'uuid-1')
    expect(matches).toHaveLength(1)
    expect(matches[0].failed).toBeUndefined()
  })

  it('discard removes a failed message', async () => {
    const { result } = await setup()
    insertMessage.mockRejectedValueOnce(new Error('nope'))
    await act(async () => { result.current.sendText('x') })
    act(() => result.current.discard('uuid-1'))
    expect(result.current.messages.find((m) => m.id === 'uuid-1')).toBeUndefined()
  })
})

describe('media', () => {
  it('uploads a photo once even if the insert has to be retried', async () => {
    const { result } = await setup()
    uploadChatMedia.mockResolvedValue(`${CONV}/p.jpg`)
    insertMessage.mockRejectedValueOnce(new Error('offline'))
    const blob = new Blob(['img'], { type: 'image/jpeg' })

    await act(async () => { result.current.sendImage({ blob, width: 800, height: 600, mime: 'image/jpeg' }, 'sunset') })
    const failed = result.current.messages.find((m) => m.id === 'uuid-1')
    expect(failed).toMatchObject({ failed: true, media_type: 'image', content: 'sunset', localUrl: 'blob:local' })

    insertMessage.mockResolvedValueOnce(row('uuid-1', { sender_id: ME, media_type: 'image', media_path: `${CONV}/p.jpg`, content: 'sunset' }))
    await act(async () => { result.current.retry('uuid-1') })

    expect(uploadChatMedia).toHaveBeenCalledTimes(1) // not re-uploaded on retry
    expect(insertMessage.mock.calls[1][0]).toMatchObject({
      media_type: 'image', media_path: `${CONV}/p.jpg`, media_mime: 'image/jpeg', media_width: 800, media_height: 600, content: 'sunset',
    })
    // the local preview survives the swap to the server copy, so the picture doesn't flash
    expect(result.current.messages.find((m) => m.id === 'uuid-1').localUrl).toBe('blob:local')
  })

  it('sends a voice note with its measured duration', async () => {
    const { result } = await setup()
    uploadChatMedia.mockResolvedValue(`${CONV}/v.webm`)
    insertMessage.mockResolvedValue(row('uuid-1', { sender_id: ME, media_type: 'audio', media_path: `${CONV}/v.webm`, media_duration_ms: 4200, content: '' }))
    await act(async () => { result.current.sendAudio({ blob: new Blob(['a']), mime: 'audio/webm', durationMs: 4200 }) })
    expect(uploadChatMedia).toHaveBeenCalledWith(CONV, expect.any(Blob), 'audio/webm')
    expect(insertMessage.mock.calls[0][0]).toMatchObject({ media_type: 'audio', media_mime: 'audio/webm', media_duration_ms: 4200, content: '', media_path: `${CONV}/v.webm` })
  })

  it('revokes local blob URLs when the chat closes', async () => {
    const { result, unmount } = await setup()
    uploadChatMedia.mockResolvedValue('p')
    insertMessage.mockResolvedValue(row('uuid-1', { sender_id: ME, media_type: 'image', media_path: 'p' }))
    await act(async () => { result.current.sendImage({ blob: new Blob(['i']), width: 1, height: 1, mime: 'image/jpeg' }) })
    unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local')
  })
})

describe('receipts arriving live', () => {
  it('turns a sent message into delivered, then read, as the server updates the row', async () => {
    const { result } = await setup([row('mine', { sender_id: ME })])
    expect(result.current.messages[0].delivered_at).toBeUndefined()
    act(() => channel.handlers[ON_UPDATE]({ new: row('mine', { sender_id: ME, delivered_at: '2026-01-01T10:00:05Z' }) }))
    expect(result.current.messages[0]).toMatchObject({ delivered_at: '2026-01-01T10:00:05Z' })
    expect(result.current.messages[0].read_at).toBeUndefined()
    act(() => channel.handlers[ON_UPDATE]({ new: row('mine', { sender_id: ME, delivered_at: '2026-01-01T10:00:05Z', read_at: '2026-01-01T10:01:00Z' }) }))
    expect(result.current.messages[0].read_at).toBe('2026-01-01T10:01:00Z')
    expect(result.current.messages).toHaveLength(1)
  })
  it("shows the other person's edit and delete", async () => {
    const { result } = await setup([row('theirs', { content: 'v1' })])
    act(() => channel.handlers[ON_UPDATE]({ new: row('theirs', { content: 'v2', edited_at: '2026-01-01T10:02:00Z' }) }))
    expect(result.current.messages[0]).toMatchObject({ content: 'v2', edited_at: '2026-01-01T10:02:00Z' })
    act(() => channel.handlers[ON_UPDATE]({ new: row('theirs', { content: null, deleted_at: '2026-01-01T10:03:00Z' }) }))
    expect(result.current.messages[0]).toMatchObject({ content: null, deleted_at: '2026-01-01T10:03:00Z' })
  })
})

describe('editing and deleting my messages', () => {
  const mine = () => row('mine', { sender_id: ME, content: 'original' })

  it('edit shows the new text immediately, then settles on the server copy', async () => {
    const { result } = await setup([mine()])
    let finish
    editMessage.mockReturnValueOnce(new Promise((r) => { finish = r }))
    let done
    act(() => { done = result.current.editMessage('mine', 'fixed') })
    expect(result.current.messages[0]).toMatchObject({ content: 'fixed' })
    expect(result.current.messages[0].edited_at).toBeTruthy()
    await act(async () => { finish(row('mine', { sender_id: ME, content: 'fixed', edited_at: '2026-01-01T10:05:00Z' })); await done })
    expect(result.current.messages[0]).toMatchObject({ content: 'fixed', edited_at: '2026-01-01T10:05:00Z' })
    expect(editMessage).toHaveBeenCalledWith('mine', 'fixed')
  })

  it('puts the old text back and reports why if the server refuses (e.g. deleted meanwhile)', async () => {
    const { result } = await setup([mine()])
    editMessage.mockRejectedValueOnce(new Error("This message can't be edited."))
    await act(async () => {
      await expect(result.current.editMessage('mine', 'too late')).rejects.toThrow(/can't be edited/)
    })
    expect(result.current.messages[0]).toMatchObject({ content: 'original' })
    expect(result.current.messages[0].edited_at).toBeUndefined()
  })

  it('delete turns the bubble into a tombstone at once', async () => {
    const { result } = await setup([row('mine', { sender_id: ME, media_type: 'image', media_path: 'c/p.jpg', content: 'secret caption' })])
    deleteMessage.mockResolvedValueOnce()
    await act(async () => { await result.current.deleteMessage('mine') })
    expect(result.current.messages[0]).toMatchObject({ content: null, media_path: null })
    expect(result.current.messages[0].deleted_at).toBeTruthy()
    expect(deleteMessage).toHaveBeenCalledWith('mine')
  })

  it('brings the message back if deleting failed', async () => {
    const { result } = await setup([mine()])
    deleteMessage.mockRejectedValueOnce(new Error("Couldn't delete the message."))
    await act(async () => { await expect(result.current.deleteMessage('mine')).rejects.toThrow() })
    expect(result.current.messages[0]).toMatchObject({ content: 'original' })
    expect(result.current.messages[0].deleted_at).toBeUndefined()
  })
})

describe('delete for me', () => {
  const two = () => [row('a', { created_at: '2026-01-01T10:00:00Z' }), row('b', { created_at: '2026-01-01T10:01:00Z' })]

  it('removes the message at once and tells the server', async () => {
    const { result } = await setup(two())
    hideMessage.mockResolvedValueOnce()
    await act(async () => { await result.current.hideMessage('a') })
    expect(result.current.messages.map((m) => m.id)).toEqual(['b'])
    expect(hideMessage).toHaveBeenCalledWith('a')
  })

  it('works on my own messages and on tombstones too', async () => {
    const { result } = await setup([row('mine', { sender_id: ME }), row('gone', { deleted_at: '2026-01-01T10:00:00Z', content: null, created_at: '2026-01-01T10:01:00Z' })])
    hideMessage.mockResolvedValue()
    await act(async () => { await result.current.hideMessage('mine'); await result.current.hideMessage('gone') })
    expect(result.current.messages).toEqual([])
  })

  it('brings the message back, unchanged, if the server refuses', async () => {
    const { result } = await setup(two())
    hideMessage.mockRejectedValueOnce(new Error("Couldn't delete the message."))
    await act(async () => { await expect(result.current.hideMessage('a')).rejects.toThrow() })
    expect(result.current.messages.map((m) => m.id)).toEqual(['a', 'b'])
    // and it is no longer treated as hidden: live updates for it apply again
    act(() => channel.handlers[ON_UPDATE]({ new: row('a', { content: 'edited', created_at: '2026-01-01T10:00:00Z' }) }))
    expect(result.current.messages[0].content).toBe('edited')
  })

  it('does not let a late realtime echo resurrect it', async () => {
    const { result } = await setup(two())
    hideMessage.mockResolvedValueOnce()
    await act(async () => { await result.current.hideMessage('a') })
    act(() => channel.handlers[ON_UPDATE]({ new: row('a', { read_at: '2026-01-01T10:05:00Z', created_at: '2026-01-01T10:00:00Z' }) }))
    act(() => channel.handlers[ON_INSERT]({ new: row('a', { created_at: '2026-01-01T10:00:00Z' }) }))
    expect(result.current.messages.map((m) => m.id)).toEqual(['b'])
  })

  it('does not let a catch-up fetch after reconnecting bring it back either', async () => {
    const { result } = await setup(two())
    hideMessage.mockResolvedValueOnce()
    await act(async () => { await result.current.hideMessage('a') })
    fetchMessages.mockResolvedValueOnce({ messages: two(), hasMore: false })
    await act(async () => { channel.subscribeCb('SUBSCRIBED') })
    expect(result.current.messages.map((m) => m.id)).toEqual(['b'])
  })

  it('drops a message hidden from another tab of the same account, and ignores unrelated ones', async () => {
    const { result } = await setup(two())
    act(() => channel.handlers[ON_HIDDEN]({ new: { message_id: 'not-in-this-chat', user_id: ME } }))
    expect(result.current.messages).toHaveLength(2)
    act(() => channel.handlers[ON_HIDDEN]({ new: { message_id: 'b', user_id: ME } }))
    expect(result.current.messages.map((m) => m.id)).toEqual(['a'])
  })
})

describe('clear chat', () => {
  const at = (sec, frac = '') => `2026-01-01T10:00:${String(sec).padStart(2, '0')}${frac}+00:00`
  const three = () => [row('a', { created_at: at(1) }), row('b', { created_at: at(2), sender_id: ME }), row('c', { created_at: at(3) })]
  const CUT = at(10, '.123456')

  it('empties the screen before the server is even asked, then tells the server', async () => {
    const { result } = await setup(three())
    let onScreenWhenAsked
    clearChat.mockImplementationOnce(async () => { onScreenWhenAsked = result.current.messages.map((m) => m.id); return CUT })
    await act(async () => { await result.current.clearChat() })
    expect(onScreenWhenAsked).toEqual([]) // the DOM was already empty when the request went out
    expect(clearChat).toHaveBeenCalledWith(CONV)
    expect(result.current.messages).toEqual([])
    expect(result.current.hasMore).toBe(false) // nothing older to load either
  })

  it('keeps a message that is still sending (the server decides about it) and drops failed ones', async () => {
    const { result } = await setup(three())
    const sending = deferred()
    insertMessage.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(sending.promise)
    await act(async () => { result.current.sendText('never sent') })
    act(() => { result.current.sendText('on its way') })
    expect(result.current.messages.map((m) => m.content)).toEqual(['a', 'b', 'c', 'never sent', 'on its way'])

    clearChat.mockResolvedValueOnce(CUT)
    await act(async () => { await result.current.clearChat() })
    expect(result.current.messages.map((m) => m.content)).toEqual(['on its way'])
    await act(async () => { sending.resolve(row('uuid-2', { sender_id: ME, content: 'on its way', created_at: at(11) })) })
    expect(result.current.messages.map((m) => [m.content, Boolean(m.pending)])).toEqual([['on its way', false]])
  })

  it('also drops a message that reached us meanwhile but was sent before the clear', async () => {
    const { result } = await setup(three())
    const server = deferred()
    clearChat.mockReturnValueOnce(server.promise)
    let done
    act(() => { done = result.current.clearChat() })
    act(() => channel.handlers[ON_INSERT]({ new: row('late', { created_at: at(10, '.123455') }) }))
    expect(result.current.messages.map((m) => m.id)).toEqual(['late']) // not known to be cleared yet
    await act(async () => { server.resolve(CUT); await done })
    expect(result.current.messages).toEqual([])
  })

  it('shows what is sent after the clear, and nothing from before comes back (realtime, catch-up, load earlier)', async () => {
    const { result } = await setup(three())
    clearChat.mockResolvedValueOnce(CUT)
    await act(async () => { await result.current.clearChat() })

    act(() => channel.handlers[ON_UPDATE]({ new: row('a', { created_at: at(1), read_at: at(20) }) })) // a receipt for an old one
    act(() => channel.handlers[ON_INSERT]({ new: row('new', { created_at: at(10, '.123457') }) }))
    expect(result.current.messages.map((m) => m.id)).toEqual(['new'])

    fetchMessages.mockResolvedValueOnce({ messages: [...three(), row('new', { created_at: at(10, '.123457') })], hasMore: false })
    await act(async () => { channel.subscribeCb('SUBSCRIBED') })
    expect(result.current.messages.map((m) => m.id)).toEqual(['new'])
  })

  it('brings everything back if the server refuses, and says why', async () => {
    fetchMessages.mockResolvedValueOnce({ messages: three(), hasMore: true })
    const { result } = renderHook(() => useMessages(CONV, ME))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    clearChat.mockRejectedValueOnce(new Error("Couldn't clear the chat."))
    await act(async () => { await expect(result.current.clearChat()).rejects.toThrow("Couldn't clear the chat.") })
    expect(result.current.messages.map((m) => m.id)).toEqual(['a', 'b', 'c'])
    expect(result.current.hasMore).toBe(true)
    // and nothing is treated as cleared any more: live updates apply again
    act(() => channel.handlers[ON_UPDATE]({ new: row('a', { created_at: at(1), content: 'edited' }) }))
    expect(result.current.messages[0].content).toBe('edited')
  })

  it('replies to a cleared message say it is unavailable', async () => {
    fetchMessagesByIds.mockResolvedValueOnce([row('old1', { created_at: at(0) })])
    const { result } = await setup([row('r1', { reply_to_id: 'old1', created_at: at(1) })])
    await waitFor(() => expect(result.current.originals.get('old1')).toBeTruthy())
    clearChat.mockResolvedValueOnce(CUT)
    await act(async () => { await result.current.clearChat() })
    expect(result.current.originals.get('old1')).toBeNull()
  })

  it('a clear from another tab or device of mine empties the chat here too; nobody else\'s does', async () => {
    const { result } = await setup(three())
    act(() => channel.handlers[ON_CLEARED]({ new: { conversation_id: CONV, user_id: FRIEND, cleared_at: CUT } }))
    expect(result.current.messages).toHaveLength(3)
    act(() => channel.handlers[ON_CLEARED]({ new: { conversation_id: CONV, user_id: ME, cleared_at: at(2) } }))
    expect(result.current.messages.map((m) => m.id)).toEqual(['c']) // sent after that cut-off
    act(() => channel.handlers[ON_CLEARED]({ new: { conversation_id: CONV, user_id: ME, cleared_at: at(1) } })) // an older one changes nothing
    expect(result.current.messages.map((m) => m.id)).toEqual(['c'])
    expect(clearChat).not.toHaveBeenCalled()
  })
})

describe('typing', () => {
  it('shows "typing" when the friend broadcasts it and clears it when they stop', async () => {
    const { result } = await setup()
    act(() => channel.handlers[ON_TYPING]({ payload: { userId: FRIEND, typing: true } }))
    expect(result.current.friendTyping).toBe(true)
    act(() => channel.handlers[ON_TYPING]({ payload: { userId: FRIEND, typing: false } }))
    expect(result.current.friendTyping).toBe(false)
  })
  it('gives up on a stale "typing" (their tab closed mid-sentence)', async () => {
    const { result } = await setup() // (real timers while loading; waitFor needs them)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    act(() => channel.handlers[ON_TYPING]({ payload: { userId: FRIEND, typing: true } }))
    expect(result.current.friendTyping).toBe(true)
    act(() => { vi.advanceTimersByTime(4900) })
    expect(result.current.friendTyping).toBe(true)
    act(() => { vi.advanceTimersByTime(200) })
    expect(result.current.friendTyping).toBe(false)
  })
  it('stops showing it when their message actually arrives', async () => {
    const { result } = await setup()
    act(() => channel.handlers[ON_TYPING]({ payload: { userId: FRIEND, typing: true } }))
    act(() => channel.handlers[ON_INSERT]({ new: row('hi', { created_at: '2026-01-01T11:00:00Z' }) }))
    expect(result.current.friendTyping).toBe(false)
  })
  it('ignores my own echo', async () => {
    const { result } = await setup()
    act(() => channel.handlers[ON_TYPING]({ payload: { userId: ME, typing: true } }))
    expect(result.current.friendTyping).toBe(false)
  })
  it('broadcasts my typing on the conversation channel', async () => {
    const { result } = await setup()
    act(() => result.current.notifyTyping(true))
    expect(channel.send).toHaveBeenCalledWith({ type: 'broadcast', event: 'typing', payload: { userId: ME, typing: true } })
  })
})

describe('reconnecting', () => {
  it('never leaves a silent hole: after a long absence it shows the newest page and lets you load earlier', async () => {
    const { result } = await setup([row('old', { created_at: '2026-01-01T09:00:00Z' })])
    expect(result.current.hasMore).toBe(false)
    fetchMessages.mockResolvedValueOnce({ messages: [row('new1', { created_at: '2026-01-02T09:00:00Z' }), row('new2', { created_at: '2026-01-02T09:01:00Z' })], hasMore: true })
    await act(async () => { channel.subscribeCb('SUBSCRIBED') })
    expect(result.current.messages.map((m) => m.id)).toEqual(['new1', 'new2'])
    expect(result.current.hasMore).toBe(true)
  })

  it('fetches what it missed when the realtime channel re-subscribes', async () => {
    await setup()
    expect(fetchMessages).toHaveBeenCalledTimes(1)
    fetchMessages.mockResolvedValueOnce({ messages: [row('h1'), row('missed', { created_at: '2026-01-01T12:00:00Z' })], hasMore: false })
    await act(async () => { channel.subscribeCb('SUBSCRIBED') })
    expect(fetchMessages).toHaveBeenCalledTimes(2)
  })
})

describe('replies', () => {
  it('sends the quoted message id with a text reply, and shows the quote while it is still sending', async () => {
    const { result } = await setup([row('h1')])
    const d = deferred()
    insertMessage.mockReturnValueOnce(d.promise)
    act(() => { result.current.sendText('sure', { replyToId: 'h1' }) })
    expect(result.current.messages.find((m) => m.id === 'uuid-1')).toMatchObject({ pending: true, reply_to_id: 'h1' })
    expect(insertMessage.mock.calls[0][0]).toMatchObject({ content: 'sure', reply_to_id: 'h1' })
    await act(async () => { d.resolve(row('uuid-1', { sender_id: ME, content: 'sure', reply_to_id: 'h1' })) })
    expect(result.current.messages.find((m) => m.id === 'uuid-1').reply_to_id).toBe('h1')
  })

  it('a normal message replies to nothing', async () => {
    const { result } = await setup()
    insertMessage.mockResolvedValue(row('uuid-1', { sender_id: ME }))
    await act(async () => { result.current.sendText('plain') })
    expect(insertMessage.mock.calls[0][0].reply_to_id).toBeNull()
  })

  it('photos and voice notes can be replies too', async () => {
    const { result } = await setup([row('h1')])
    uploadChatMedia.mockResolvedValue('p')
    insertMessage.mockResolvedValue(row('x', { sender_id: ME }))
    await act(async () => { result.current.sendImage({ blob: new Blob(['i']), width: 1, height: 1, mime: 'image/jpeg' }, 'look', { replyToId: 'h1' }) })
    await act(async () => { result.current.sendAudio({ blob: new Blob(['a']), mime: 'audio/webm', durationMs: 900 }, { replyToId: 'h1' }) })
    expect(insertMessage.mock.calls.map((c) => [c[0].media_type, c[0].reply_to_id])).toEqual([['image', 'h1'], ['audio', 'h1']])
  })

  it('fetches quoted messages older than the loaded history once, in one request; ones I cannot see become null', async () => {
    fetchMessagesByIds.mockResolvedValueOnce([row('old1', { content: 'from last week' })])
    const { result } = await setup([
      row('r1', { reply_to_id: 'old1' }),
      row('r2', { reply_to_id: 'old1', created_at: '2026-01-01T10:01:00Z' }),
      row('r3', { reply_to_id: 'gone', created_at: '2026-01-01T10:02:00Z' }),
      row('r4', { reply_to_id: 'r1', created_at: '2026-01-01T10:03:00Z' }), // quotes a loaded message: no fetch
    ])
    await waitFor(() => expect(result.current.originals.get('old1')).toMatchObject({ content: 'from last week' }))
    expect(fetchMessagesByIds).toHaveBeenCalledTimes(1)
    expect(fetchMessagesByIds.mock.calls[0][0].sort()).toEqual(['gone', 'old1'])
    expect(result.current.originals.get('gone')).toBeNull()
    expect(result.current.originals.has('r1')).toBe(false)

    act(() => { channel.handlers[ON_INSERT]({ new: row('r5', { reply_to_id: 'old1', created_at: '2026-01-01T11:00:00Z' }) }) })
    expect(fetchMessagesByIds).toHaveBeenCalledTimes(1) // already known
  })

  it('a reply arriving live to an old message fetches that message', async () => {
    const { result } = await setup()
    fetchMessagesByIds.mockResolvedValueOnce([row('old9')])
    act(() => { channel.handlers[ON_INSERT]({ new: row('in-1', { reply_to_id: 'old9', created_at: '2026-01-01T11:00:00Z' }) }) })
    await waitFor(() => expect(result.current.originals.get('old9')).toBeTruthy())
    expect(fetchMessagesByIds).toHaveBeenCalledWith(['old9'])
  })

  it('retries a failed quote fetch the next time the list changes', async () => {
    fetchMessagesByIds.mockRejectedValueOnce(new Error('offline'))
    const { result } = await setup([row('r1', { reply_to_id: 'old1' })])
    await waitFor(() => expect(fetchMessagesByIds).toHaveBeenCalledTimes(1))
    expect(result.current.originals.has('old1')).toBe(false) // still "loading", not "unavailable"

    fetchMessagesByIds.mockResolvedValueOnce([row('old1')])
    act(() => { channel.handlers[ON_INSERT]({ new: row('in-1', { created_at: '2026-01-01T11:00:00Z' }) }) })
    await waitFor(() => expect(result.current.originals.get('old1')).toBeTruthy())
    expect(fetchMessagesByIds).toHaveBeenCalledTimes(2)
  })

  it('an edit or delete of a fetched original shows in its quotes', async () => {
    fetchMessagesByIds.mockResolvedValueOnce([row('old1', { content: 'secret' })])
    const { result } = await setup([row('r1', { reply_to_id: 'old1' })])
    await waitFor(() => expect(result.current.originals.get('old1')).toBeTruthy())
    act(() => { channel.handlers[ON_UPDATE]({ new: row('old1', { content: null, deleted_at: '2026-01-01T12:00:00Z' }) }) })
    expect(result.current.originals.get('old1')).toMatchObject({ content: null, deleted_at: '2026-01-01T12:00:00Z' })
  })

  it('deleting the quoted message for me turns its quotes into "unavailable" without asking the server for it again', async () => {
    const { result } = await setup([row('h1'), row('r1', { reply_to_id: 'h1', created_at: '2026-01-01T10:01:00Z' })])
    hideMessage.mockResolvedValueOnce()
    await act(async () => { await result.current.hideMessage('h1') })
    expect(result.current.originals.get('h1')).toBeNull()
    expect(fetchMessagesByIds).not.toHaveBeenCalled() // it would come back from a server that hasn't hidden it yet
  })

  it('the same happens when I delete it for me in another tab, even if it was only quoted here', async () => {
    fetchMessagesByIds.mockResolvedValueOnce([row('old1')])
    const { result } = await setup([row('r1', { reply_to_id: 'old1' })])
    await waitFor(() => expect(result.current.originals.get('old1')).toBeTruthy())
    act(() => { channel.handlers[ON_HIDDEN]({ new: { message_id: 'old1', user_id: ME } }) })
    expect(result.current.originals.get('old1')).toBeNull()
  })

  it('deleting a reply for everyone drops its quote at once, and puts it back if the server refuses', async () => {
    const { result } = await setup([row('h1'), row('mine', { sender_id: ME, reply_to_id: 'h1', created_at: '2026-01-01T10:01:00Z' })])
    const server = deferred()
    deleteMessage.mockReturnValueOnce(server.promise)
    let done
    act(() => { done = result.current.deleteMessage('mine').catch(() => {}) })
    expect(result.current.messages.find((m) => m.id === 'mine').reply_to_id).toBeNull()
    await act(async () => { server.reject(new Error("Couldn't delete the message.")); await done })
    expect(result.current.messages.find((m) => m.id === 'mine').reply_to_id).toBe('h1')
  })
})

describe('reactions', () => {
  const r = (message_id, user_id, emoji, reacted_at = '2026-01-01T10:30:00Z') => ({ message_id, user_id, emoji, reacted_at })
  const on = (result, id) => result.current.reactions.get(id)

  it('loads the reactions of the history page in one request', async () => {
    fetchReactions.mockResolvedValueOnce([r('h1', FRIEND, '👍'), r('h1', ME, '❤️'), r('h2', FRIEND, '😂')])
    const { result } = await setup([row('h1'), row('h2', { created_at: '2026-01-01T10:01:00Z' })])
    await waitFor(() => expect(on(result, 'h2')).toBeTruthy())
    expect(fetchReactions).toHaveBeenCalledTimes(1)
    expect(fetchReactions).toHaveBeenCalledWith(['h1', 'h2'])
    expect(on(result, 'h1')).toEqual({ [FRIEND]: { emoji: '👍', at: '2026-01-01T10:30:00Z' }, [ME]: { emoji: '❤️', at: '2026-01-01T10:30:00Z' } })
  })

  it('loads them for older pages too', async () => {
    const { result } = await setup([row('b', { created_at: '2026-01-01T10:01:00Z' })])
    fetchMessages.mockResolvedValueOnce({ messages: [row('a')], hasMore: false })
    fetchReactions.mockResolvedValueOnce([r('a', FRIEND, '🙏')])
    await act(async () => { await result.current.loadEarlier() })
    await waitFor(() => expect(on(result, 'a')?.[FRIEND]?.emoji).toBe('🙏'))
    expect(fetchReactions).toHaveBeenLastCalledWith(['a'])
  })

  it("shows the other person's reactions live: added, changed, taken off", async () => {
    const { result } = await setup()
    act(() => { channel.handlers[ON_REACTION_INSERT]({ new: r('h1', FRIEND, '👍') }) })
    expect(on(result, 'h1')[FRIEND].emoji).toBe('👍')
    act(() => { channel.handlers[ON_REACTION_UPDATE]({ new: r('h1', FRIEND, '😮') }) })
    expect(on(result, 'h1')[FRIEND].emoji).toBe('😮')
    act(() => { channel.handlers[ON_REACTION_UPDATE]({ new: r('h1', FRIEND, null) }) })
    expect(on(result, 'h1')).toBeUndefined()
  })

  it('my reaction shows at once; another emoji replaces it; the same one again takes it off', async () => {
    const { result } = await setup()
    const server = deferred()
    reactToMessage.mockReturnValueOnce(server.promise)
    let done
    act(() => { done = result.current.react('h1', '👍') })
    expect(on(result, 'h1')[ME].emoji).toBe('👍') // before the server answers
    await act(async () => { server.resolve(); await done })
    expect(reactToMessage).toHaveBeenLastCalledWith('h1', '👍')

    await act(async () => { await result.current.react('h1', '❤️') })
    expect(on(result, 'h1')[ME].emoji).toBe('❤️')
    expect(reactToMessage).toHaveBeenLastCalledWith('h1', '❤️')

    await act(async () => { await result.current.react('h1', '❤️') })
    expect(on(result, 'h1')).toBeUndefined()
    expect(reactToMessage).toHaveBeenLastCalledWith('h1', null)
  })

  it("taking off a reaction I don't have does nothing", async () => {
    const { result } = await setup()
    await act(async () => { await result.current.react('h1', null) })
    expect(reactToMessage).not.toHaveBeenCalled()
  })

  it('puts my previous reaction back if the server refuses', async () => {
    fetchReactions.mockResolvedValueOnce([r('h1', ME, '👍')])
    const { result } = await setup()
    await waitFor(() => expect(on(result, 'h1')).toBeTruthy())
    reactToMessage.mockRejectedValueOnce(new Error("You can't react to a deleted message."))
    await act(async () => { await expect(result.current.react('h1', '😂')).rejects.toThrow(/deleted message/) })
    expect(on(result, 'h1')[ME]).toEqual({ emoji: '👍', at: '2026-01-01T10:30:00Z' })
  })

  it('catching up after being away replaces what we had (a reaction taken off meanwhile goes)', async () => {
    fetchReactions.mockResolvedValueOnce([r('h1', FRIEND, '👍')])
    const { result } = await setup()
    await waitFor(() => expect(on(result, 'h1')).toBeTruthy())
    fetchMessages.mockResolvedValueOnce({ messages: [row('h1')], hasMore: false })
    fetchReactions.mockResolvedValueOnce([])
    await act(async () => { channel.subscribeCb('SUBSCRIBED') })
    await waitFor(() => expect(on(result, 'h1')).toBeUndefined())
  })

  it('a slow fetch cannot undo a reaction that changed while it was in flight', async () => {
    const { result } = await setup()
    const slow = deferred()
    fetchMessages.mockResolvedValueOnce({ messages: [row('h1')], hasMore: false })
    fetchReactions.mockReturnValueOnce(slow.promise)
    await act(async () => { channel.subscribeCb('SUBSCRIBED') }) // catch-up starts fetching reactions
    act(() => { channel.handlers[ON_REACTION_INSERT]({ new: r('h1', FRIEND, '❤️') }) }) // ...and one arrives live meanwhile
    await act(async () => { slow.resolve([]) }) // the fetch was taken before that reaction
    expect(on(result, 'h1')[FRIEND].emoji).toBe('❤️')
  })

  it('a failed reactions fetch leaves the messages showing', async () => {
    fetchReactions.mockRejectedValueOnce(new Error('offline'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { result } = await setup()
    expect(result.current.status).toBe('ready')
    expect(result.current.messages).toHaveLength(1)
    await waitFor(() => expect(warn).toHaveBeenCalled())
    warn.mockRestore()
  })
})
