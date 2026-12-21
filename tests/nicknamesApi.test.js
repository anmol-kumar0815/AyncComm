import { describe, it, expect, vi, beforeEach } from 'vitest'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc } }))
import { fetchChatList } from '../src/lib/api/chats.js'
import { setContactNickname } from '../src/lib/api/friends.js'
import { friendlyError } from '../src/lib/api/errors.js'

beforeEach(() => vi.clearAllMocks())

const row = (over = {}) => ({ friend_id: 'f1', friend_email: 'bob@x.co', friend_name: 'bob', conversation_id: null, last_message_id: null, unread_count: 0, ...over })

describe('fetchChatList and nicknames', () => {
  it('shows the nickname as the name, and keeps the nickname and their own name for the contact screen', async () => {
    rpc.mockResolvedValue({ data: [row({ friend_name: 'Bobby', friend_nickname: 'Bobby', friend_profile_name: 'bob' })], error: null })
    const [c] = await fetchChatList()
    expect(c).toMatchObject({ friendId: 'f1', name: 'Bobby', nickname: 'Bobby', profileName: 'bob' })
  })

  it('without a nickname, the name is their own name', async () => {
    rpc.mockResolvedValue({ data: [row({ friend_nickname: null, friend_profile_name: 'bob' })], error: null })
    expect((await fetchChatList())[0]).toMatchObject({ name: 'bob', nickname: null, profileName: 'bob' })
  })

  it('copes with a database that does not have nicknames yet (before migration 010)', async () => {
    rpc.mockResolvedValue({ data: [row()], error: null })
    expect((await fetchChatList())[0]).toMatchObject({ name: 'bob', nickname: null, profileName: 'bob' })
  })
})

describe('setContactNickname', () => {
  it('sends the friend and the nickname, and returns what was saved', async () => {
    rpc.mockResolvedValue({ data: 'Bobby', error: null })
    expect(await setContactNickname('f1', ' Bobby ')).toBe('Bobby')
    expect(rpc).toHaveBeenCalledWith('set_contact_nickname', { p_contact_id: 'f1', p_nickname: ' Bobby ' })
  })

  it('null removes it', async () => {
    rpc.mockResolvedValue({ data: null, error: null })
    expect(await setContactNickname('f1', null)).toBeNull()
    expect(rpc).toHaveBeenCalledWith('set_contact_nickname', { p_contact_id: 'f1', p_nickname: null })
  })

  it('explains a refusal in plain language', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'invalid_nickname' } })
    await expect(setContactNickname('f1', 'x'.repeat(61))).rejects.toThrow('A nickname can be at most 60 characters.')
  })

  it.each([
    ['not_a_contact', /friends list/],
    ['invalid_nickname', /60 characters/],
  ])('friendlyError: %s', (message, re) => {
    expect(friendlyError({ message })).toMatch(re)
  })
})
