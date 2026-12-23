// Verifies migrations/001-011 against an in-process Postgres (PGlite) with
// stubbed Supabase `auth`/`storage` schemas. Runs the same scenarios twice:
//   fresh  - empty database
//   legacy - the pre-media schema with RLS off, plus existing data (an upgrade)
// Each statement is its own transaction, and we switch into the `anon` /
// `authenticated` roles with JWT claims exactly like PostgREST does.
import { describe, it, expect, beforeAll } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const sql = (rel) => readFileSync(path.join(root, rel), 'utf8')
const MIGRATIONS = ['001_schema', '002_functions', '003_rls_and_storage', '004_receipts_edit_delete_presence', '005_delete_for_me', '006_password_signup', '007_replies', '008_reactions', '009_edit_without_time_limit', '010_nicknames', '011_clear_chat'].map((n) => `migrations/${n}.sql`)

const A = '00000000-0000-0000-0000-00000000000a'
const B = '00000000-0000-0000-0000-00000000000b'
const C = '00000000-0000-0000-0000-00000000000c'
const D = '00000000-0000-0000-0000-00000000000d'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function applyAll(db) {
  for (const f of MIGRATIONS) await db.exec(sql(f))
}

describe.each([
  ['fresh database', false],
  ['legacy database (upgrade in place)', true],
])('migrations on a %s', (_name, legacy) => {
  let db
  const q = async (text, params) => (await db.query(text, params)).rows
  const one = async (text, params) => Object.values((await q(text, params))[0] ?? {})[0]
  const admin = () => db.exec('reset role')
  const anon = async () => {
    await db.exec(`select set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claims','',false); set role anon`)
  }
  const as = async (id, email) => {
    await admin()
    await db.query(
      `select set_config('request.jwt.claim.sub', $1, false),
              set_config('request.jwt.claims', json_build_object('sub',$1::text,'email',$2::text,'role','authenticated')::text, false)`,
      [id, email],
    )
    await db.exec('set role authenticated')
  }
  const denied = async (text, params) => {
    await expect(db.query(text, params)).rejects.toThrow()
  }
  let conv

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(sql('migrations/tests/00_stub_supabase.sql'))
    if (legacy) await db.exec(sql('migrations/tests/01_legacy_schema.sql'))
    await applyAll(db)
    await applyAll(db) // idempotent: a second run must be a no-op, not an error
    await db.query(
      `insert into auth.users (id, email, raw_user_meta_data) values
        ($1,'alice@example.com','{"display_name":"Alice"}'), ($2,'bob@example.com','{}'), ($3,'carol@example.com','{}')`,
      [A, B, C],
    )
  }, 60_000)

  if (legacy) {
    it('keeps existing users and backfills the new columns', async () => {
      const [p] = await q(`select email, has_password from profiles where display_name = 'Legacy'`)
      expect(p).toEqual({ email: 'Legacy@Example.com', has_password: false })
      expect(await one(`select count(*)::int from information_schema.columns where table_name='messages' and column_name in ('media_path','media_duration_ms','media_width','media_height','media_mime')`)).toBe(5)
    })
  }

  it('creates profiles for new auth users with sensible display names', async () => {
    expect(await one(`select count(*)::int from profiles where id in ($1,$2,$3)`, [A, B, C])).toBe(3)
    expect(await one(`select display_name from profiles where id=$1`, [A])).toBe('Alice')
    expect(await one(`select display_name from profiles where id=$1`, [B])).toBe('bob')
  })

  it('exposes only email_has_password to signed-out visitors', async () => {
    await anon()
    expect(await one(`select email_has_password('alice@example.com')`)).toBe(false)
    await denied('select * from profiles')
    await denied('select * from get_chat_list()')
    await denied(`select send_friend_request('bob@example.com')`)
    await denied('select * from messages')
    await admin()
    await q(`update auth.users set encrypted_password = 'hashed-secret' where id = $1`, [A]) // what signUp does
    await anon()
    expect(await one(`select email_has_password('  ALICE@example.com ')`)).toBe(true)
    expect(await one(`select email_has_password('nobody@example.com')`)).toBe(false)
  })

  it('lets a user read/edit only their own profile, and never their email', async () => {
    await as(A, 'alice@example.com')
    expect(await one('select count(*)::int from profiles')).toBe(1)
    await q(`update profiles set display_name = 'Alice W' where id = auth.uid()`)
    await denied(`update profiles set email = 'evil@example.com' where id = auth.uid()`)
    await q(`update profiles set display_name = 'Alice' where id = auth.uid()`)
  })

  it('runs the friend request lifecycle', async () => {
    await as(A, 'alice@example.com')
    expect(await one(`select send_friend_request('bob@example.com')`)).toBe('sent')
    expect(await one(`select send_friend_request(' BOB@example.com')`)).toBe('already_pending')
    expect(await one(`select send_friend_request('alice@example.com')`)).toBe('self')
    expect(await one(`select send_friend_request('not-an-email')`)).toBe('invalid_email')
    expect(await one(`select send_friend_request('dave@example.com')`)).toBe('sent') // not registered yet
    await denied(`insert into friends (user_id, friend_id) values (auth.uid(), '${C}')`)
    await denied(`insert into friend_requests (sender_id, receiver_email) values (auth.uid(), 'x@example.com')`)

    await admin()
    const bobsRequestId = await one(`select id from friend_requests where receiver_email = 'bob@example.com'`)

    await as(C, 'carol@example.com')
    expect(await one('select count(*)::int from get_pending_requests()')).toBe(0)
    expect(await one('select count(*)::int from friend_requests')).toBe(0)
    await denied('select accept_friend_request($1)', [bobsRequestId]) // addressed to Bob, not Carol

    await as(B, 'bob@example.com')
    const pending = await q('select * from get_pending_requests()')
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ sender_id: A, sender_email: 'alice@example.com', sender_name: 'Alice' })
    await q('select accept_friend_request($1)', [pending[0].id])
    expect(await one('select count(*)::int from get_pending_requests()')).toBe(0)
    await denied('select accept_friend_request($1)', [pending[0].id]) // not twice
    expect(await one(`select send_friend_request('alice@example.com')`)).toBe('already_friends')
  })

  it('auto-accepts when both people invite each other', async () => {
    await as(C, 'carol@example.com')
    expect(await one(`select send_friend_request('alice@example.com')`)).toBe('sent')
    await as(A, 'alice@example.com')
    expect(await one(`select send_friend_request('carol@example.com')`)).toBe('accepted')
    expect(await one('select count(*)::int from get_chat_list()')).toBe(2)
  })

  it('lets a declined request be re-sent, and shows pre-signup invites after joining', async () => {
    await admin()
    await db.query(`insert into auth.users (id, email) values ($1,'dave@example.com')`, [D])
    await as(D, 'dave@example.com')
    const [req] = await q('select * from get_pending_requests()')
    expect(req.sender_name).toBe('Alice')
    await q('select decline_friend_request($1)', [req.id])
    expect(await one('select count(*)::int from get_pending_requests()')).toBe(0)
    await as(A, 'alice@example.com')
    expect(await one(`select send_friend_request('dave@example.com')`)).toBe('sent')
  })

  it('opens one conversation per friend pair and refuses non-friends', async () => {
    await as(A, 'alice@example.com')
    conv = await one('select get_or_create_conversation($1)', [B])
    expect(conv).toBeTruthy()
    expect(await one('select get_or_create_conversation($1)', [B])).toBe(conv)
    await as(B, 'bob@example.com')
    expect(await one('select get_or_create_conversation($1)', [A])).toBe(conv) // same from the other side
    await as(A, 'alice@example.com')
    await denied('select get_or_create_conversation($1)', [D])
    await denied('insert into conversations default values')
  })

  it('stores text, image and voice messages and enforces their shape', async () => {
    await as(A, 'alice@example.com')
    await q(`insert into messages (conversation_id, sender_id, content) values ($1, auth.uid(), 'hello bob')`, [conv])
    await sleep(8)
    await q(
      `insert into messages (conversation_id, sender_id, content, media_type, media_path, media_mime, media_width, media_height)
       values ($1::uuid, auth.uid(), 'nice view', 'image', $1::text || '/a.jpg', 'image/jpeg', 800, 600)`, [conv])
    await sleep(8)
    await q(
      `insert into messages (conversation_id, sender_id, content, media_type, media_path, media_mime, media_duration_ms)
       values ($1::uuid, auth.uid(), '', 'audio', $1::text || '/v.webm', 'audio/webm', 4200)`, [conv])

    await denied(`insert into messages (conversation_id, sender_id, content) values ($1, $2, 'spoof')`, [conv, B])
    await denied(`insert into messages (conversation_id, sender_id, content, media_type) values ($1, auth.uid(), 'x', 'image')`, [conv])
    await denied(`insert into messages (conversation_id, sender_id, content) values ($1, auth.uid(), '   ')`, [conv])
    await denied(`insert into messages (conversation_id, sender_id, content) values ($1, auth.uid(), repeat('x', 4001))`, [conv])
    await denied(`insert into messages (conversation_id, sender_id, content, media_type, media_path) values ($1, auth.uid(), 'x', 'video', 'p')`, [conv])
    await denied(`update messages set content = 'edited'`)
    await denied('delete from messages')
    expect(await one('select count(*)::int from messages')).toBe(3)
  })

  it('hides conversations and messages from people who are not in them', async () => {
    await as(C, 'carol@example.com') // Alice's friend, but not in the Alice/Bob chat
    expect(await one('select count(*)::int from messages')).toBe(0)
    expect(await one('select count(*)::int from conversations')).toBe(0)
    await denied(`insert into messages (conversation_id, sender_id, content) values ($1, auth.uid(), 'sneaky')`, [conv])
  })

  it('builds the chat list with last message and unread counts, and clears them on read', async () => {
    await as(B, 'bob@example.com')
    expect(await one('select count(*)::int from messages')).toBe(3)
    const [row] = await q(`select * from get_chat_list() where friend_email = 'alice@example.com'`)
    expect(row).toMatchObject({
      friend_name: 'Alice', conversation_id: conv, unread_count: 3,
      last_message_type: 'audio', last_message_duration_ms: 4200, last_message_sender_id: A,
    })
    await q('select mark_conversation_read($1)', [conv])
    expect(await one(`select unread_count from get_chat_list() where friend_email = 'alice@example.com'`)).toBe(0)
    expect(await one('select count(*)::int from conversation_participants')).toBe(1) // only his own row
    await denied('update conversation_participants set last_read_at = now()')

    await as(A, 'alice@example.com')
    const names = (await q('select friend_name from get_chat_list()')).map((r) => r.friend_name)
    expect(names).toEqual(['bob', 'carol']) // latest activity first, silent friends after
    expect(await one('select sum(unread_count)::int from get_chat_list()')).toBe(0) // own messages never unread
  })

  it('guards the private chat-media bucket by conversation membership', async () => {
    expect(await one(`select public from storage.buckets where id='chat-media'`)).toBe(false)
    expect(await one(`select file_size_limit from storage.buckets where id='chat-media'`)).toBe(10485760)
    await as(A, 'alice@example.com')
    await q(`insert into storage.objects (bucket_id, name, owner) values ('chat-media', $1::text || '/a.jpg', auth.uid())`, [conv])
    await denied(`insert into storage.objects (bucket_id, name, owner) values ('chat-media', 'not-a-uuid/a.jpg', auth.uid())`)
    await denied(`insert into storage.objects (bucket_id, name, owner) values ('chat-media', 'a.jpg', auth.uid())`)
    await as(C, 'carol@example.com')
    await denied(`insert into storage.objects (bucket_id, name, owner) values ('chat-media', $1::text || '/evil.jpg', auth.uid())`, [conv])
    expect(await one('select count(*)::int from storage.objects')).toBe(0)
    await as(B, 'bob@example.com')
    expect(await one('select count(*)::int from storage.objects')).toBe(1)
  })

  // ---------------------------------------------------------------------------
  // 004: receipts, edit, delete, last seen
  // ---------------------------------------------------------------------------
  describe('receipts, edit, delete and last seen', () => {
    let ping // id of a fresh message from Alice to Bob

    const receipts = async (id) => (await q('select delivered_at, read_at from messages where id = $1', [id]))[0]

    it('marks a message delivered only for the recipient, and read only when the chat is opened', async () => {
      await as(A, 'alice@example.com')
      ping = await one(`insert into messages (conversation_id, sender_id, content) values ($1, auth.uid(), 'ping') returning id`, [conv])
      expect(await receipts(ping)).toEqual({ delivered_at: null, read_at: null })

      await as(C, 'carol@example.com') // not in the conversation
      await q('select mark_messages_delivered()')
      expect(await receipts(ping)).toBeUndefined() // she can't even see it
      await as(A, 'alice@example.com')
      await q('select mark_messages_delivered()') // the sender's app opening doesn't deliver her own message
      expect((await receipts(ping)).delivered_at).toBeNull()

      await as(B, 'bob@example.com')
      await q('select mark_messages_delivered()')
      const afterDelivery = await receipts(ping)
      expect(afterDelivery.delivered_at).not.toBeNull()
      expect(afterDelivery.read_at).toBeNull() // delivered is not read

      await q('select mark_conversation_read($1)', [conv])
      const afterRead = await receipts(ping)
      expect(afterRead.read_at).not.toBeNull()

      // opening the chat again must not move the timestamps ("message info" has to stay truthful)
      await q('select mark_conversation_read($1)', [conv])
      await q('select mark_messages_delivered()')
      expect(await receipts(ping)).toEqual(afterRead)

      // the sender can see both times
      await as(A, 'alice@example.com')
      expect(await receipts(ping)).toEqual(afterRead)
    })

    it('reading an undelivered message also delivers it', async () => {
      await as(A, 'alice@example.com')
      const id = await one(`insert into messages (conversation_id, sender_id, content) values ($1, auth.uid(), 'quick read') returning id`, [conv])
      await as(B, 'bob@example.com')
      await q('select mark_conversation_read($1)', [conv])
      const r = await receipts(id)
      expect(r.delivered_at).not.toBeNull()
      expect(r.read_at).not.toBeNull()
    })

    it("lets nobody forge receipts, timestamps or edit flags on insert, or touch them afterwards", async () => {
      await as(A, 'alice@example.com')
      for (const col of ['read_at', 'delivered_at', 'created_at', 'edited_at', 'deleted_at']) {
        await denied(`insert into messages (conversation_id, sender_id, content, ${col}) values ($1, auth.uid(), 'forged', now())`, [conv])
      }
      await denied(`update messages set read_at = now() where id = $1`, [ping])
      await as(B, 'bob@example.com')
      await denied(`update messages set read_at = null where id = $1`, [ping])
    })

    it('edits your own recent text message and records that it was edited', async () => {
      await as(A, 'alice@example.com')
      const [m] = await q('select * from edit_message($1, $2)', [ping, '  ping!  '])
      expect(m).toMatchObject({ content: 'ping!', id: ping })
      expect(m.edited_at).not.toBeNull()
      expect(await receipts(ping)).toMatchObject({ delivered_at: expect.anything(), read_at: expect.anything() }) // receipts survive edits

      const firstEdit = m.edited_at
      await sleep(8)
      const [same] = await q('select * from edit_message($1, $2)', [ping, 'ping!'])
      expect(same.edited_at).toEqual(firstEdit) // saving without a change isn't an "edit"

      await as(B, 'bob@example.com')
      expect(await one('select content from messages where id = $1', [ping])).toBe('ping!')
    })

    it("refuses edits that aren't yours, aren't text, or are blank/too long, but not old ones", async () => {
      await as(B, 'bob@example.com')
      await denied('select * from edit_message($1, $2)', [ping, "bob's edit"]) // someone else's message

      await as(A, 'alice@example.com')
      const imageId = await one(`select id from messages where media_type = 'image' and conversation_id = $1`, [conv])
      await denied('select * from edit_message($1, $2)', [imageId, 'caption'])
      await denied('select * from edit_message($1, $2)', [ping, '   '])
      await denied('select * from edit_message($1, $2)', [ping, 'x'.repeat(4001)])

      expect(await one('select content from messages where id = $1', [ping])).toBe('ping!')

      await admin()
      await q(`update messages set created_at = now() - interval '30 days' where id = $1`, [ping])
      await as(A, 'alice@example.com')
      expect(await one('select content from edit_message($1, $2)', [ping, 'edited a month later'])).toBe('edited a month later')
    })

    it('deletes for everyone: clears content and media, keeps the row, returns the file to remove', async () => {
      await as(B, 'bob@example.com')
      const imageId = await one(`select id from messages where media_type = 'image' and conversation_id = $1`, [conv])
      await denied('select delete_message($1)', [imageId]) // not Bob's to delete

      await as(A, 'alice@example.com')
      expect(await one('select delete_message($1)', [imageId])).toBe(`${conv}/a.jpg`)
      expect(await one('select delete_message($1)', [imageId])).toBeNull() // second time: nothing to remove

      await as(B, 'bob@example.com')
      const [row] = await q('select content, media_path, media_mime, media_width, deleted_at, media_type from messages where id = $1', [imageId])
      expect(row).toMatchObject({ content: null, media_path: null, media_mime: null, media_width: null, media_type: 'image' })
      expect(row.deleted_at).not.toBeNull()

      await as(A, 'alice@example.com')
      await denied('select * from edit_message($1, $2)', [imageId, 'resurrect'])
      expect(await one('select count(*)::int from messages where id = $1', [imageId])).toBe(1)
    })

    it('shows a deleted last message in the chat list without leaking its text, and never counts it as unread', async () => {
      await as(A, 'alice@example.com')
      const id = await one(`insert into messages (conversation_id, sender_id, content) values ($1, auth.uid(), 'oops wrong chat') returning id`, [conv])
      await as(B, 'bob@example.com')
      expect(await one(`select unread_count from get_chat_list() where friend_email = 'alice@example.com'`)).toBeGreaterThan(0)
      await as(A, 'alice@example.com')
      await q('select delete_message($1)', [id])
      await as(B, 'bob@example.com')
      const [row] = await q(`select * from get_chat_list() where friend_email = 'alice@example.com'`)
      expect(row).toMatchObject({ last_message_id: id, last_message_deleted: true, last_message_content: null })
      await q('select mark_conversation_read($1)', [conv])
      expect(await one(`select unread_count from get_chat_list() where friend_email = 'alice@example.com'`)).toBe(0)
    })

    it('shares last seen with friends only, and does not write it more than every 20 seconds', async () => {
      await as(A, 'alice@example.com')
      await q('select touch_last_seen()')
      await as(B, 'bob@example.com')
      const seen = await one(`select friend_last_seen_at from get_chat_list() where friend_email = 'alice@example.com'`)
      expect(seen).not.toBeNull()

      await as(A, 'alice@example.com')
      await q('select touch_last_seen()')
      await as(B, 'bob@example.com')
      expect(await one(`select friend_last_seen_at from get_chat_list() where friend_email = 'alice@example.com'`)).toEqual(seen) // throttled

      await as(C, 'carol@example.com') // Alice's friend, but not Bob's
      expect(await one(`select count(*)::int from get_chat_list() where friend_email = 'bob@example.com'`)).toBe(0)
      await denied('select last_seen_at from profiles where id = $1', [A]).catch(async () => {})
      expect(await one('select count(*)::int from profiles where id = $1', [A])).toBe(0) // RLS: other people's profiles are invisible
    })

    it('anonymous visitors can call none of the new functions', async () => {
      await anon()
      for (const fn of ['mark_messages_delivered()', 'touch_last_seen()', `edit_message('${ping}', 'x')`, `delete_message('${ping}')`]) {
        await denied(`select ${fn}`)
      }
    })

    it('lets only the uploader delete a chat file', async () => {
      await as(B, 'bob@example.com') // recipient, in the conversation, but not the uploader
      expect((await db.query('delete from storage.objects')).affectedRows).toBe(0)
      await as(C, 'carol@example.com')
      expect((await db.query('delete from storage.objects')).affectedRows).toBe(0)
      await as(A, 'alice@example.com')
      expect((await db.query('delete from storage.objects')).affectedRows).toBe(1)
    })
  })

  // ---------------------------------------------------------------------------
  // 005: delete for me
  // ---------------------------------------------------------------------------
  describe('delete for me', () => {
    let keep, gone, lastOne
    const send = async (who, text) => {
      await as(who, who === A ? 'alice@example.com' : 'bob@example.com')
      const id = await one(`insert into messages (conversation_id, sender_id, content) values ($1, auth.uid(), $2) returning id`, [conv, text])
      await sleep(8)
      return id
    }
    const visibleTo = async (who, id) => {
      await as(who, who === A ? 'alice@example.com' : 'bob@example.com')
      return (await one('select count(*)::int from messages where id = $1', [id])) === 1
    }

    it("hides a message from the person who hid it, and only from them", async () => {
      keep = await send(A, 'dfm keep')
      gone = await send(A, 'dfm hide me')

      await as(B, 'bob@example.com') // Bob hides Alice's message
      await q('select hide_message($1)', [gone])
      expect(await visibleTo(B, gone)).toBe(false)
      expect(await visibleTo(B, keep)).toBe(true)
      expect(await visibleTo(A, gone)).toBe(true) // Alice still has it

      // ...also for your OWN messages: Alice hides hers; Bob (who never hid it) keeps seeing it
      await as(A, 'alice@example.com')
      await q('select hide_message($1)', [keep])
      expect(await visibleTo(A, keep)).toBe(false)
      expect(await visibleTo(B, keep)).toBe(true)
    })

    it('is idempotent and private: nobody can read, add or remove anyone elses hidden rows', async () => {
      await as(B, 'bob@example.com')
      await q('select hide_message($1)', [gone]) // again: no error
      expect(await one('select count(*)::int from message_hidden')).toBe(1) // only his own row
      await denied(`insert into message_hidden (message_id, user_id) values ($1, $2)`, [keep, A]) // no direct writes
      await denied('delete from message_hidden')
      await as(A, 'alice@example.com')
      expect(await one('select count(*)::int from message_hidden')).toBe(1) // Alice sees only hers (the one she hid), not Bob's
      expect(await one('select message_id from message_hidden')).toBe(keep)
    })

    it('only works on messages in your own conversations', async () => {
      await as(C, 'carol@example.com')
      await denied('select hide_message($1)', [gone])
      await denied('select hide_message($1)', ['00000000-0000-0000-0000-0000000000ff'])
      await anon()
      await denied('select hide_message($1)', [gone])
    })

    it('hidden messages are skipped by the chat list: last message and unread count', async () => {
      lastOne = await send(A, 'dfm newest')
      await as(B, 'bob@example.com')
      const before = (await q(`select * from get_chat_list() where friend_email = 'alice@example.com'`))[0]
      expect(before).toMatchObject({ last_message_id: lastOne })
      expect(before.unread_count).toBeGreaterThan(0)

      await q('select hide_message($1)', [lastOne])
      const after = (await q(`select * from get_chat_list() where friend_email = 'alice@example.com'`))[0]
      expect(after.last_message_id).not.toBe(lastOne) // falls back to the previous visible message
      expect(after.unread_count).toBe(before.unread_count - 1)

      await as(A, 'alice@example.com') // Alice's own list is unaffected by Bob's hiding
      expect((await q(`select * from get_chat_list() where friend_email = 'bob@example.com'`))[0].last_message_id).toBe(lastOne)
    })

    it('works with the other features: deleting for everyone, receipts and tombstones', async () => {
      // Alice deletes for everyone a message Bob already hid: allowed, nothing breaks
      await as(A, 'alice@example.com')
      await q('select delete_message($1)', [gone])
      await as(B, 'bob@example.com')
      expect(await visibleTo(B, gone)).toBe(false) // still hidden, not resurrected as a tombstone
      await q('select mark_conversation_read($1)', [conv]) // read-marking ignores hidden rows without error
      // hiding a tombstone someone else is still looking at
      await as(A, 'alice@example.com')
      expect(await visibleTo(A, gone)).toBe(true)
      await q('select hide_message($1)', [gone])
      expect(await visibleTo(A, gone)).toBe(false)
    })

    it('deleting a message removes its hidden rows with it (no orphans)', async () => {
      await admin()
      const id = await one(`insert into messages (conversation_id, sender_id, content) values ($1, $2, 'temp') returning id`, [conv, A])
      await q('insert into message_hidden (message_id, user_id) values ($1, $2)', [id, B])
      await q('delete from messages where id = $1', [id])
      expect(await one('select count(*)::int from message_hidden where message_id = $1', [id])).toBe(0)
    })
  })

  // ---------------------------------------------------------------------------
  // 006: password sign-up
  // ---------------------------------------------------------------------------
  describe('password sign-up', () => {
    const E = '00000000-0000-0000-0000-0000000000e1'
    const F = '00000000-0000-0000-0000-0000000000e2'

    it('creates profiles with has_password = true for accounts that have a password, and false for passwordless ones', async () => {
      await admin()
      await db.query(`insert into auth.users (id, email, encrypted_password, raw_user_meta_data) values
        ($1, 'Erin@Example.com', 'hash', '{"display_name":"Erin Q"}'), ($2, 'finn@example.com', null, '{}')`, [E, F])
      expect(await q('select email, display_name, has_password from profiles where id = $1', [E])).toEqual([
        { email: 'erin@example.com', display_name: 'Erin Q', has_password: true },
      ])
      expect((await q('select has_password from profiles where id = $1', [F]))[0].has_password).toBe(false)
    })

    it('tells the sign-in screen "sign in" for password accounts and "create account" for everything else', async () => {
      await anon()
      expect(await one(`select email_has_password(' ERIN@example.com ')`)).toBe(true)
      expect(await one(`select email_has_password('finn@example.com')`)).toBe(false) // exists, but passwordless
      expect(await one(`select email_has_password('nobody@example.com')`)).toBe(false)
      expect(await one(`select email_has_password('')`)).toBe(false)
    })

    it('reveals nothing but a boolean: anonymous visitors still cannot read users or profiles', async () => {
      await anon()
      await denied('select * from profiles')
      await denied('select email from auth.users')
    })

    it('does not depend on the has_password flag (it cannot drift)', async () => {
      await admin()
      await q('update profiles set has_password = false where id = $1', [E])
      await anon()
      expect(await one(`select email_has_password('erin@example.com')`)).toBe(true)
    })
  })

  // ---------------------------------------------------------------------------
  // 007: replies
  // ---------------------------------------------------------------------------
  describe('replies', () => {
    const EMAIL = { [A]: 'alice@example.com', [B]: 'bob@example.com', [C]: 'carol@example.com' }
    const INSERT = `insert into messages (conversation_id, sender_id, content, reply_to_id) values ($1, auth.uid(), $2, $3) returning id`
    const send = async (who, text, replyTo = null, c = conv) => {
      await as(who, EMAIL[who])
      const id = await one(INSERT, [c, text, replyTo])
      await sleep(8)
      return id
    }
    const quoteOf = async (id) => {
      await admin()
      return one('select reply_to_id from messages where id = $1', [id])
    }
    let original

    it("lets either person quote a message from their conversation, their own or the other person's", async () => {
      original = await send(A, 'lunch at 1?')
      const fromBob = await send(B, 'sure', original)
      const fromAlice = await send(A, 'or 2', original)
      expect(await quoteOf(fromBob)).toBe(original)
      expect(await quoteOf(fromAlice)).toBe(original)
      expect(await quoteOf(original)).toBeNull() // a normal message quotes nothing

      await as(B, EMAIL[B]) // and the recipient reads the pointer like any other column
      expect(await one('select reply_to_id from messages where id = $1', [fromAlice])).toBe(original)
    })

    it('refuses a quote from another conversation and a made-up id with the same error', async () => {
      await as(A, EMAIL[A])
      const aliceAndCarol = await one('select get_or_create_conversation($1)', [C])
      const elsewhere = await send(A, 'hi carol', null, aliceAndCarol)

      // Alice is in both conversations and still can't carry a message from one into the other
      await as(A, EMAIL[A])
      await expect(db.query(INSERT, [conv, 'look', elsewhere])).rejects.toThrow(/invalid_reply/)
      await as(B, EMAIL[B]) // Bob was never in the other conversation
      await expect(db.query(INSERT, [conv, 'look', elsewhere])).rejects.toThrow(/invalid_reply/)
      await expect(db.query(INSERT, [conv, 'look', '00000000-0000-0000-0000-0000000000ff'])).rejects.toThrow(/invalid_reply/)
      // and Carol can't quote into a chat she isn't in at all
      await as(C, EMAIL[C])
      await denied(INSERT, [conv, 'sneaky', original])
    })

    it('stores a pointer, not a copy: deleting the original for everyone leaves nothing of it in the reply', async () => {
      const doomed = await send(A, 'secret plan')
      const reply = await send(B, 'great plan', doomed)
      await as(A, EMAIL[A])
      await q('select delete_message($1)', [doomed])

      await as(B, EMAIL[B])
      expect(await one('select reply_to_id from messages where id = $1', [reply])).toBe(doomed) // still points at it...
      const [quoted] = await q('select content, deleted_at from messages where id = $1', [doomed])
      expect(quoted.content).toBeNull() // ...which now holds no text
      expect(quoted.deleted_at).not.toBeNull()
      expect(JSON.stringify(await q('select * from messages where id = $1', [reply]))).not.toContain('secret plan')
    })

    it('accepts a reply to a message deleted in the meantime (a race while typing)', async () => {
      const gone = await send(A, 'nvm')
      await as(A, EMAIL[A])
      await q('select delete_message($1)', [gone])
      expect(await quoteOf(await send(B, 'what was that?', gone))).toBe(gone)
    })

    it('deleting a reply for everyone drops its quote too', async () => {
      const reply = await send(B, 'replying', original)
      await as(B, EMAIL[B])
      await q('select delete_message($1)', [reply])
      expect(await quoteOf(reply)).toBeNull()
    })

    it('keeps the reply, without a quote, if the original row is ever removed', async () => {
      const temp = await send(A, 'temp')
      const reply = await send(B, 'keep me', temp)
      await admin()
      await q('delete from messages where id = $1', [temp])
      expect(await one('select content from messages where id = $1', [reply])).toBe('keep me')
      expect(await quoteOf(reply)).toBeNull()
    })

    it('still forbids changing a message directly, quote included', async () => {
      const reply = await send(B, 'cannot repoint', original)
      await as(B, EMAIL[B])
      await denied('update messages set reply_to_id = null where id = $1', [reply])
    })
  })

  // ---------------------------------------------------------------------------
  // 008: reactions
  // ---------------------------------------------------------------------------
  describe('reactions', () => {
    const EMAIL = { [A]: 'alice@example.com', [B]: 'bob@example.com', [C]: 'carol@example.com' }
    let target
    const react = async (who, id, emoji) => {
      await as(who, EMAIL[who])
      await q('select react_to_message($1, $2)', [id, emoji])
    }
    // what the people in the chat see: user -> emoji, removed ones left out
    const reactionsOn = async (id, viewer = A) => {
      await as(viewer, EMAIL[viewer])
      const rows = await q('select user_id, emoji from message_reactions where message_id = $1 and emoji is not null order by user_id', [id])
      return Object.fromEntries(rows.map((r) => [r.user_id, r.emoji]))
    }

    it('lets both people react, to their own message or the other one, one emoji each', async () => {
      await as(A, EMAIL[A])
      target = await one(`insert into messages (conversation_id, sender_id, content) values ($1, auth.uid(), 'pizza tonight?') returning id`, [conv])
      await react(B, target, '❤️')
      await react(A, target, '👍') // on her own message
      expect(await reactionsOn(target)).toEqual({ [A]: '👍', [B]: '❤️' })
      expect(await reactionsOn(target, B)).toEqual({ [A]: '👍', [B]: '❤️' }) // both see the same
    })

    it('a new emoji replaces mine; taking it off leaves the other person', async () => {
      await react(B, target, '😂')
      expect(await reactionsOn(target)).toEqual({ [A]: '👍', [B]: '😂' })
      await react(B, target, null)
      expect(await reactionsOn(target)).toEqual({ [A]: '👍' })
      await react(B, target, '') // again, and with '': still fine
      await react(B, target, null)
      expect(await reactionsOn(target)).toEqual({ [A]: '👍' })
    })

    it('takes a reaction off with an UPDATE (row kept, emoji null), so realtime never sends a DELETE', async () => {
      await react(A, target, null)
      await admin()
      expect(await q('select emoji from message_reactions where message_id = $1 and user_id = $2', [target, A])).toEqual([{ emoji: null }])
      await react(A, target, '👍') // and it can come back
      expect(await reactionsOn(target)).toEqual({ [A]: '👍' })
    })

    it('accepts real emoji (flags, skin tones, families, keycaps) and refuses text', async () => {
      for (const e of ['🇮🇳', '👍🏽', '👨‍👩‍👧‍👦', '1️⃣', '🙏']) {
        await react(B, target, e)
        expect((await reactionsOn(target))[B]).toBe(e)
      }
      await as(B, EMAIL[B])
      for (const bad of ['lol', 'ok👍', '👍 👍', '1', '<b>', '😀'.repeat(17)]) {
        await expect(db.query('select react_to_message($1, $2)', [target, bad])).rejects.toThrow(/invalid_reaction/)
      }
      expect((await reactionsOn(target))[B]).toBe('🙏') // unchanged by the refused ones
    })

    it('only the people in the conversation can see or add reactions', async () => {
      await as(C, EMAIL[C])
      expect(await one('select count(*)::int from message_reactions')).toBe(0)
      await expect(db.query('select react_to_message($1, $2)', [target, '😈'])).rejects.toThrow(/message_not_found/)
      await expect(db.query('select react_to_message($1, $2)', ['00000000-0000-0000-0000-0000000000ff', '👍'])).rejects.toThrow(/message_not_found/)
      await anon()
      await denied('select react_to_message($1, $2)', [target, '👍'])
      await denied('select * from message_reactions')
    })

    it('nobody can write reactions directly, not even their own', async () => {
      await as(B, EMAIL[B])
      await denied(`insert into message_reactions (message_id, user_id, conversation_id, emoji) values ($1, auth.uid(), $2, '👍')`, [target, conv])
      await denied(`update message_reactions set emoji = '💩' where message_id = $1`, [target])
      await denied('delete from message_reactions where message_id = $1', [target])
      await admin()
      await denied(`insert into message_reactions (message_id, user_id, conversation_id, emoji) values ($1, $2, $3, 'nope')`, [target, C, conv]) // the table rule too
    })

    it('deleting a message for everyone takes its reactions off, and it cannot get new ones', async () => {
      expect(Object.keys(await reactionsOn(target))).toHaveLength(2)
      await as(A, EMAIL[A])
      await q('select delete_message($1)', [target])
      expect(await reactionsOn(target, B)).toEqual({})
      await as(B, EMAIL[B])
      await expect(db.query('select react_to_message($1, $2)', [target, '👍'])).rejects.toThrow(/not_reactable/)
      await q('select react_to_message($1, null)', [target]) // taking one off is always fine
    })

    it('removes reactions with their message if it is ever removed outright', async () => {
      await as(A, EMAIL[A])
      const temp = await one(`insert into messages (conversation_id, sender_id, content) values ($1, auth.uid(), 'temp') returning id`, [conv])
      await react(B, temp, '👍')
      await admin()
      await q('delete from messages where id = $1', [temp])
      expect(await one('select count(*)::int from message_reactions where message_id = $1', [temp])).toBe(0)
    })

    it('is published for realtime', async () => {
      await admin()
      expect(await one(`select count(*)::int from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'message_reactions'`)).toBe(1)
    })
  })

  // ---------------------------------------------------------------------------
  // 010: nicknames
  // ---------------------------------------------------------------------------
  describe('nicknames', () => {
    const EMAIL = { [A]: 'alice@example.com', [B]: 'bob@example.com', [C]: 'carol@example.com', [D]: 'dave@example.com' }
    const nick = async (who, contact, nickname) => {
      await as(who, EMAIL[who])
      return one('select set_contact_nickname($1, $2)', [contact, nickname])
    }
    const listed = async (who, friendEmail) => {
      await as(who, EMAIL[who])
      const [row] = await q('select friend_name, friend_nickname, friend_profile_name from get_chat_list() where friend_email = $1', [friendEmail])
      return row
    }

    it('shows your nickname for a friend as their name in your chat list, and keeps their own name alongside', async () => {
      expect(await listed(A, 'bob@example.com')).toEqual({ friend_name: 'bob', friend_nickname: null, friend_profile_name: 'bob' })
      expect(await nick(A, B, 'Bobby')).toBe('Bobby')
      expect(await listed(A, 'bob@example.com')).toEqual({ friend_name: 'Bobby', friend_nickname: 'Bobby', friend_profile_name: 'bob' })
    })

    it('is private: the friend, and everyone else, still see the real name and cannot read it', async () => {
      expect(await listed(B, 'alice@example.com')).toEqual({ friend_name: 'Alice', friend_nickname: null, friend_profile_name: 'Alice' })
      await as(B, EMAIL[B])
      expect(await one('select count(*)::int from contact_nicknames')).toBe(0) // Alice's nickname for him is hidden from Bob
      await as(C, EMAIL[C])
      expect(await one('select count(*)::int from contact_nicknames')).toBe(0)
      await as(A, EMAIL[A])
      expect(await q('select contact_id, nickname from contact_nicknames')).toEqual([{ contact_id: B, nickname: 'Bobby' }])
      await anon()
      await denied('select * from contact_nicknames')
      await denied('select set_contact_nickname($1, $2)', [B, 'x'])
    })

    it('each person keeps their own nicknames: both sides can name each other independently', async () => {
      expect(await nick(B, A, 'Ali')).toBe('Ali')
      expect(await listed(B, 'alice@example.com')).toMatchObject({ friend_name: 'Ali' })
      expect(await listed(A, 'bob@example.com')).toMatchObject({ friend_name: 'Bobby' })
    })

    it('a new nickname replaces the old one; tidies whitespace; blank or null removes it (row kept, so realtime sends no DELETE)', async () => {
      expect(await nick(A, B, '  Bob   the\n builder ')).toBe('Bob the builder')
      expect(await listed(A, 'bob@example.com')).toMatchObject({ friend_name: 'Bob the builder' })
      expect(await nick(A, B, '   ')).toBe(null)
      expect(await listed(A, 'bob@example.com')).toEqual({ friend_name: 'bob', friend_nickname: null, friend_profile_name: 'bob' })
      await admin()
      expect(await q('select nickname from contact_nicknames where owner_id = $1 and contact_id = $2', [A, B])).toEqual([{ nickname: null }])
      expect(await nick(A, B, null)).toBe(null) // removing again is fine
      expect(await nick(A, B, 'Bobby')).toBe('Bobby') // and it can come back
    })

    it('allows up to 60 characters', async () => {
      expect(await nick(A, C, 'x'.repeat(60))).toBe('x'.repeat(60))
      await as(A, EMAIL[A])
      await expect(db.query('select set_contact_nickname($1, $2)', [C, 'x'.repeat(61)])).rejects.toThrow(/invalid_nickname/)
      expect(await listed(A, 'carol@example.com')).toMatchObject({ friend_nickname: 'x'.repeat(60) }) // unchanged
    })

    it('only for your friends, never yourself or a stranger', async () => {
      await as(A, EMAIL[A])
      await expect(db.query('select set_contact_nickname($1, $2)', [D, 'Dave'])).rejects.toThrow(/not_a_contact/) // invited, never accepted
      await expect(db.query('select set_contact_nickname($1, $2)', [A, 'Me'])).rejects.toThrow(/not_a_contact/)
      await expect(db.query('select set_contact_nickname($1, $2)', ['00000000-0000-0000-0000-0000000000ff', 'Ghost'])).rejects.toThrow(/not_a_contact/)
      await as(C, EMAIL[C])
      await expect(db.query('select set_contact_nickname($1, $2)', [B, 'Bob'])).rejects.toThrow(/not_a_contact/) // Alice's friend, not Carol's
    })

    it('nobody can write nicknames directly, not even their own', async () => {
      await as(A, EMAIL[A])
      await denied(`insert into contact_nicknames (owner_id, contact_id, nickname) values (auth.uid(), $1, 'Cee')`, [C])
      await denied(`update contact_nicknames set nickname = 'hacked' where contact_id = $1`, [B])
      await denied('delete from contact_nicknames')
      await admin()
      await denied(`insert into contact_nicknames (owner_id, contact_id, nickname) values ($1, $2, ' padded ')`, [C, A]) // the table rule too
      await denied(`insert into contact_nicknames (owner_id, contact_id, nickname) values ($1, $1, 'me')`, [C])
    })

    it('sorts friends you have not talked to yet by the nickname', async () => {
      const G = '00000000-0000-0000-0000-0000000000f1'
      const H = '00000000-0000-0000-0000-0000000000f2'
      await admin()
      await db.query(`insert into auth.users (id, email) values ($1, 'gina@example.com'), ($2, 'hank@example.com')`, [G, H])
      await q('insert into friends (user_id, friend_id) values ($1, $2), ($1, $3)', [A, G, H])
      const silent = async () => {
        await as(A, EMAIL[A])
        return (await q('select friend_name from get_chat_list() where friend_id in ($1, $2)', [G, H])).map((r) => r.friend_name)
      }
      expect(await silent()).toEqual(['gina', 'hank'])
      await nick(A, H, 'Aaron')
      expect(await silent()).toEqual(['Aaron', 'gina'])
      await nick(A, G, 'Zed')
      expect(await silent()).toEqual(['Aaron', 'Zed'])
    })

    it('is published for realtime', async () => {
      await admin()
      expect(await one(`select count(*)::int from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'contact_nicknames'`)).toBe(1)
    })
  })

  // ---------------------------------------------------------------------------
  // 011: clear chat (for me only, nothing deleted, developers can roll it back)
  // ---------------------------------------------------------------------------
  describe('clear chat', () => {
    const EMAIL = { [A]: 'alice@example.com', [B]: 'bob@example.com', [C]: 'carol@example.com' }
    let first, second, kept
    const send = async (who, text) => {
      await as(who, EMAIL[who])
      const id = await one('insert into messages (conversation_id, sender_id, content) values ($1, auth.uid(), $2) returning id', [conv, text])
      await sleep(8)
      return id
    }
    const visible = async (who) => {
      await as(who, EMAIL[who])
      return (await q('select id from messages where conversation_id = $1 order by created_at, id', [conv])).map((r) => r.id)
    }
    const chatRow = async (who, friendEmail) => {
      await as(who, EMAIL[who])
      return (await q('select last_message_id, unread_count from get_chat_list() where friend_email = $1', [friendEmail]))[0]
    }

    it('empties the chat for the person who cleared it, and only for them', async () => {
      first = await send(A, 'clear: from alice')
      second = await send(B, 'clear: from bob')
      const aliceBefore = await visible(A)
      expect(await visible(B)).toEqual(expect.arrayContaining([first, second]))

      await as(B, EMAIL[B])
      const cut = await one('select clear_conversation($1)', [conv])
      expect(cut).toBeInstanceOf(Date)
      expect(await visible(B)).toEqual([])
      expect(await visible(A)).toEqual(aliceBefore) // Alice keeps everything
      await sleep(8)
    })

    it('shows what is sent afterwards, from either side', async () => {
      kept = await send(A, 'clear: after the clear')
      const mine = await send(B, 'clear: bob after the clear')
      expect(await visible(B)).toEqual([kept, mine])
    })

    it('applies to the chat list: last message and unread count only from after the clear', async () => {
      await as(A, EMAIL[A])
      await q('select mark_conversation_read($1)', [conv])
      await as(B, EMAIL[B])
      await q('select clear_conversation($1)', [conv])
      expect(await chatRow(B, EMAIL[A])).toEqual({ last_message_id: null, unread_count: 0 })
      await sleep(8)
      const fresh = await send(A, 'clear: are you there?')
      expect(await chatRow(B, EMAIL[A])).toEqual({ last_message_id: fresh, unread_count: 1 })
      expect((await chatRow(A, EMAIL[B])).last_message_id).toBe(fresh) // Alice's list never changed
    })

    it('hides cleared messages from quotes too (a reply to one says it is unavailable)', async () => {
      await as(A, EMAIL[A])
      const reply = await one('insert into messages (conversation_id, sender_id, content, reply_to_id) values ($1, auth.uid(), $2, $3) returning id', [conv, 'clear: replying to old', first])
      await as(B, EMAIL[B])
      expect(await one('select reply_to_id from messages where id = $1', [reply])).toBe(first) // the pointer is there
      expect(await one('select count(*)::int from messages where id = $1', [first])).toBe(0) // the original isn't
    })

    it('deletes nothing: every message is still in the database', async () => {
      await admin()
      expect(await q('select content from messages where id in ($1, $2) order by created_at', [first, second]))
        .toEqual([{ content: 'clear: from alice' }, { content: 'clear: from bob' }])
    })

    it('only for your own conversations; nobody can move the cut-off or write the log', async () => {
      await as(C, EMAIL[C])
      await expect(db.query('select clear_conversation($1)', [conv])).rejects.toThrow(/conversation_not_found/)
      await anon()
      await denied('select clear_conversation($1)', [conv])
      await denied('select * from conversation_clears')
      await as(B, EMAIL[B])
      await denied('update conversation_participants set cleared_at = null')
      await denied(`insert into conversation_clears (conversation_id, user_id) values ($1, auth.uid())`, [conv])
      await denied('update conversation_clears set restored_at = now()')
      await denied('delete from conversation_clears')
    })

    it('each person sees only their own clears in the log (it powers realtime to their other tabs)', async () => {
      await as(B, EMAIL[B])
      expect(await one('select count(*)::int from conversation_clears')).toBe(2)
      await as(A, EMAIL[A])
      expect(await one('select count(*)::int from conversation_clears')).toBe(0)
      await as(C, EMAIL[C])
      expect(await one('select count(*)::int from conversation_clears')).toBe(0)
    })

    it('logs every clear for developers, and only they can roll it back', async () => {
      await admin()
      const log = await q('select previous_cleared_at, restored_at from conversation_clears where user_id = $1 and conversation_id = $2 order by cleared_at', [B, conv])
      expect(log).toHaveLength(2)
      expect(log[0]).toEqual({ previous_cleared_at: null, restored_at: null })
      expect(log[1].previous_cleared_at).toBeInstanceOf(Date)

      for (const who of [A, B, C]) {
        await as(who, EMAIL[who])
        await denied('select restore_cleared_chat($1, $2)', [B, conv])
      }
      await anon()
      await denied('select restore_cleared_chat($1, $2)', [B, conv])
    })

    it('rolls back just the latest clear', async () => {
      await admin()
      expect(await one('select restore_cleared_chat($1, $2, true)', [B, conv])).toBe(1)
      const now = await visible(B)
      expect(now).toEqual(expect.arrayContaining([kept]))
      expect(now).not.toContain(first) // the first clear still applies
    })

    it('rolls back everything, bringing the messages back exactly as they were', async () => {
      await admin()
      expect(await one('select restore_cleared_chat($1, $2)', [B, conv])).toBe(1) // the one still in effect
      expect(await visible(B)).toEqual(expect.arrayContaining([first, second, kept]))
      // everything in the chat except what Bob deleted "for me" one by one, which is a separate thing
      await admin()
      const expected = (await q(
        `select id from messages m where conversation_id = $1
           and not exists (select 1 from message_hidden h where h.message_id = m.id and h.user_id = $2)
         order by created_at, id`, [conv, B])).map((r) => r.id)
      expect(await visible(B)).toEqual(expected)
      await admin()
      expect(await one('select restore_cleared_chat($1, $2)', [B, conv])).toBe(0) // nothing left to undo
      expect(await one('select count(*)::int from conversation_clears where user_id = $1 and restored_at is null', [B])).toBe(0)
      await expect(db.query('select restore_cleared_chat($1, $2)', [C, conv])).rejects.toThrow(/participant_not_found/)
    })

    it('is published for realtime, so your other tabs and devices clear at once', async () => {
      await admin()
      expect(await one(`select count(*)::int from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'conversation_clears'`)).toBe(1)
    })
  })
})
