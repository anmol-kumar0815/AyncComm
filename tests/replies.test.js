import { describe, it, expect } from 'vitest'
import { canReply } from '../src/lib/receipts.js'
import { quoteSummary } from '../src/lib/format.js'
import { friendlyError } from '../src/lib/api/errors.js'

const msg = (over = {}) => ({ id: 'm', sender_id: 'me', media_type: 'text', content: 'lunch at 1?', created_at: '2026-01-01T10:00:00Z', ...over })
const who = { meId: 'me', friendName: 'Alice' }

describe('canReply', () => {
  it("works on any sent message, mine or theirs, text or media", () => {
    expect(canReply(msg())).toBe(true)
    expect(canReply(msg({ sender_id: 'alice' }))).toBe(true)
    expect(canReply(msg({ media_type: 'image', delivered_at: 'x', read_at: 'y' }))).toBe(true)
  })
  it('not on a message that has not reached the server (a reply needs something to point at), nor on a deleted one', () => {
    expect(canReply(msg({ pending: true }))).toBe(false)
    expect(canReply(msg({ failed: true }))).toBe(false)
    expect(canReply(msg({ deleted_at: 'x', content: null }))).toBe(false)
  })
})

describe('quoteSummary', () => {
  it('names the author: "You" for my messages, the friend for theirs', () => {
    expect(quoteSummary(msg(), who)).toEqual({ status: 'ok', mine: true, author: 'You', text: 'lunch at 1?' })
    expect(quoteSummary(msg({ sender_id: 'alice' }), who)).toMatchObject({ mine: false, author: 'Alice' })
  })
  it('summarises photos, voice notes and deleted messages the way the chat list does', () => {
    expect(quoteSummary(msg({ media_type: 'image', content: '' }), who).text).toBe('📷 Photo')
    expect(quoteSummary(msg({ media_type: 'image', content: 'sunset' }), who).text).toBe('📷 sunset')
    expect(quoteSummary(msg({ media_type: 'audio', content: '', media_duration_ms: 4200 }), who).text).toBe('🎤 Voice message (0:04)')
  })
  it('never shows the text of a message deleted for everyone', () => {
    const q = quoteSummary(msg({ deleted_at: 'x', content: null }), who)
    expect(q.text).toBe('🚫 This message was deleted')
    expect(q.author).toBe('You') // who wrote it is still known
  })
  it('a quote still being fetched is "loading"; one I cannot see (deleted for me) is "unavailable"', () => {
    expect(quoteSummary(undefined, who)).toMatchObject({ status: 'loading', author: '' })
    expect(quoteSummary(null, who)).toMatchObject({ status: 'unavailable', author: '', text: 'Message unavailable' })
  })
})

it('explains a refused reply in plain words', () => {
  expect(friendlyError({ message: 'invalid_reply' })).toMatch(/replying to isn't in this chat/)
})
