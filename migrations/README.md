# Database migrations

Supabase has no CLI wired into this repo, so migrations are plain SQL you paste
into **Supabase Dashboard -> SQL Editor** (or `psql`). Run them **in order**, and always run *all* of them: later files redefine some functions from earlier ones, so re-running only `002` after `004` would revert part of `004`.
Every file is idempotent: running one twice is harmless, and they upgrade an
existing project in place (no data is dropped).

| File | What it does |
| --- | --- |
| `001_schema.sql` | Tables (if missing), chat media columns on `messages`, `last_read_at` for unread counts, constraints, indexes, profile-on-signup trigger, realtime publication |
| `002_functions.sql` | RPCs the app calls: `email_has_password`, `send_friend_request`, `accept_friend_request`, `decline_friend_request`, `get_pending_requests`, `get_or_create_conversation`, `mark_conversation_read`, `get_chat_list` |
| `003_rls_and_storage.sql` | Turns **Row Level Security on** for every table, with policies; creates the private `chat-media` storage bucket and its access policies |
| `004_receipts_edit_delete_presence.sql` | Delivered/read timestamps per message, `edit_message` (15-minute window, removed by `009`) and `delete_message` (tombstone), `last_seen_at`, richer `get_chat_list`, storage delete policy. Also stops clients forging receipts/timestamps on insert |
| `005_delete_for_me.sql` | `message_hidden` + `hide_message`: "delete for me" hides a message from your view only. RLS hides it from every read; `get_chat_list` skips it for the preview and unread count |
| `006_password_signup.sql` | Password sign-up: new accounts with a password are marked `has_password` at creation (and existing ones backfilled); `email_has_password` reads the real password record |
| `007_replies.sql` | Replies: `messages.reply_to_id` points at the quoted message (a pointer, never a copy, so edits and "delete for everyone" show through; `on delete set null`). A trigger only accepts a message from the same conversation. Redefines `delete_message` so a tombstone drops its quote too |
| `008_reactions.sql` | Emoji reactions: `message_reactions` (one per person per message; taking one off sets `emoji` to NULL so Realtime only ever sends RLS-checked updates), readable by the conversation's members, written only through `react_to_message`. Redefines `delete_message` so deleting for everyone also clears reactions. Adds the table to Realtime |
| `009_edit_without_time_limit.sql` | Redefines `edit_message` without the 15-minute window: you can edit your own text message at any age |
| `010_nicknames.sql` | Nicknames: `contact_nicknames` (one per person per friend, readable only by its owner; removing one sets `nickname` to NULL so Realtime only sends RLS-checked updates), written only through `set_contact_nickname` (friends only, up to 60 characters). Redefines `get_chat_list` so `friend_name` is your nickname for them when you gave one, plus `friend_nickname` / `friend_profile_name`. Adds the table to Realtime |
| `011_clear_chat.sql` | Clear chat, for you only, with nothing deleted: `conversation_participants.cleared_at` is your cut-off, and the `messages` select policy and `get_chat_list` hide everything sent at or before it. `clear_conversation` sets it and logs each clear in `conversation_clears` (readable only by its owner; added to Realtime so your other tabs clear too). `restore_cleared_chat(user, conversation, latest_only)` rolls it back and can only be run from the SQL editor or the service role (see the main README) |
| `add_has_password.sql` | Older one-off; already covered by `001`. Safe to skip |

Dev data: run `seed.sql` (repo root) after the migrations to create the
`dev_user@example.com` / `alice@example.com` / `bob@example.com` accounts
(password `password123`) that the dev auto-login uses.

> `disable_rls.sql` (repo root) turns RLS **off** for local experiments. After
> `003` it is neither needed nor safe: the app now reads through RLS and the
> RPCs. Don't run it against anything you care about.

## Tests

```sh
npm test            # includes tests/sql: runs 001-003 on an in-process Postgres (PGlite)
```

`tests/sql/migrations.test.js` applies the migrations to a fresh database *and*
to a "legacy" one (old schema, RLS off, existing data), twice each, then checks
the friend-request lifecycle, chat list/unread counts, message constraints, that
outsiders can't read other people's chats, and the storage bucket policies.
It stubs Supabase's `auth`/`storage` schemas (`migrations/tests/`), so it
verifies our SQL, not Supabase itself.
