import { describe, it, expect } from 'vitest'
import { applyReactions, nextReaction, QUICK_REACTIONS, reactionsLabel, summarizeReactions } from '../src/lib/reactions.js'
import { canReact } from '../src/lib/receipts.js'
import { friendlyError } from '../src/lib/api/errors.js'

const row = (message_id, user_id, emoji, reacted_at = '2026-01-01T10:00:00Z') => ({ message_id, user_id, emoji, reacted_at })
const who = { meId: 'me', friendName: 'Alice' }

describe('nextReaction (WhatsApp rule: one each, the same again takes it off)', () => {
  it('puts on, replaces, and takes off', () => {
    expect(nextReaction(null, '👍')).toBe('👍')
    expect(nextReaction('👍', '❤️')).toBe('❤️')
    expect(nextReaction('👍', '👍')).toBeNull()
    expect(nextReaction('👍', null)).toBeNull()
    expect(nextReaction(null, null)).toBeNull()
  })
  it('offers WhatsApp’s six quick reactions', () => {
    expect(QUICK_REACTIONS).toEqual(['👍', '❤️', '😂', '😮', '😢', '🙏'])
  })
})

describe('applyReactions', () => {
  it('adds, replaces and removes per person, without touching the input', () => {
    const empty = new Map()
    const one = applyReactions(empty, [row('m', 'a', '👍'), row('m', 'b', '😂')])
    expect(empty.size).toBe(0)
    expect(one.get('m')).toEqual({ a: { emoji: '👍', at: '2026-01-01T10:00:00Z' }, b: { emoji: '😂', at: '2026-01-01T10:00:00Z' } })
    const two = applyReactions(one, [row('m', 'a', '❤️'), row('m', 'b', null)])
    expect(two.get('m')).toEqual({ a: { emoji: '❤️', at: '2026-01-01T10:00:00Z' } })
    expect(one.get('m').b).toBeTruthy() // previous map untouched
  })
  it('drops a message with no reactions left', () => {
    expect(applyReactions(applyReactions(new Map(), [row('m', 'a', '👍')]), [row('m', 'a', null)]).has('m')).toBe(false)
  })
  it('a fetch is the whole truth for the messages it covers, and leaves the others alone', () => {
    const had = applyReactions(new Map(), [row('m1', 'a', '👍'), row('m2', 'a', '😮')])
    const after = applyReactions(had, [row('m1', 'b', '🙏')], ['m1'])
    expect(after.get('m1')).toEqual({ b: { emoji: '🙏', at: '2026-01-01T10:00:00Z' } }) // a's 👍 was taken off meanwhile
    expect(after.get('m2')).toEqual(had.get('m2'))
  })
})

describe('summarizeReactions', () => {
  it('lists who reacted with what, in order, naming me "You"', () => {
    const s = summarizeReactions({ f: { emoji: '😂', at: '2026-01-01T10:05:00Z' }, me: { emoji: '👍', at: '2026-01-01T10:01:00Z' } }, who)
    expect(s.list.map((r) => [r.name, r.emoji, r.mine])).toEqual([['You', '👍', true], ['Alice', '😂', false]])
    expect(s).toMatchObject({ total: 2, mine: '👍', emojis: ['👍', '😂'] })
  })
  it('shows a shared emoji once, counted', () => {
    const s = summarizeReactions({ f: { emoji: '❤️', at: '1' }, me: { emoji: '❤️', at: '2' } }, who)
    expect(s.emojis).toEqual(['❤️'])
    expect(s.total).toBe(2)
  })
  it('puts the most used emoji first', () => {
    const s = summarizeReactions({ a: { emoji: '😮', at: '2026-01-01T10:00:00Z' }, b: { emoji: '👍', at: '2026-01-01T10:01:00Z' }, c: { emoji: '👍', at: '2026-01-01T10:02:00Z' } }, who)
    expect(s.emojis).toEqual(['👍', '😮'])
  })
  it('is null without reactions, and "mine" is null when I have not reacted', () => {
    expect(summarizeReactions(undefined, who)).toBeNull()
    expect(summarizeReactions({}, who)).toBeNull()
    expect(summarizeReactions({ f: { emoji: '👍', at: '1' } }, who).mine).toBeNull()
  })
  it('reads well to a screen reader', () => {
    expect(reactionsLabel(summarizeReactions({ me: { emoji: '👍', at: '1' }, f: { emoji: '❤️', at: '2' } }, who))).toBe('Reactions: You 👍, Alice ❤️')
  })
})

describe('canReact', () => {
  const m = (over = {}) => ({ id: 'x', sender_id: 'me', media_type: 'text', created_at: '2026-01-01T10:00:00Z', ...over })
  it('any sent message, mine or theirs, any kind', () => {
    expect(canReact(m())).toBe(true)
    expect(canReact(m({ sender_id: 'f', media_type: 'audio' }))).toBe(true)
  })
  it('not before it is sent, nor once deleted', () => {
    expect(canReact(m({ pending: true }))).toBe(false)
    expect(canReact(m({ failed: true }))).toBe(false)
    expect(canReact(m({ deleted_at: 'x' }))).toBe(false)
  })
})

it('explains refused reactions in plain words', () => {
  expect(friendlyError({ message: 'not_reactable' })).toBe("You can't react to a deleted message.")
  expect(friendlyError({ message: 'invalid_reaction' })).toBe('A reaction has to be an emoji.')
})
