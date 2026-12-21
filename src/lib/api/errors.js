/** Turn a Supabase/Postgrest/Auth/network error into something a person can act on. */
export function friendlyError(error, fallback = 'Something went wrong. Please try again.') {
  if (!error) return fallback
  const msg = String(error.message || '')

  // codes raised by the database functions (migrations 004 and 009)
  if (/not_editable/.test(msg)) return "This message can't be edited."
  if (/message_not_found/.test(msg)) return 'That message no longer exists.'
  if (/invalid_content/.test(msg)) return 'A message must be between 1 and 4000 characters.'
  if (/not_reactable/.test(msg)) return "You can't react to a deleted message." // migration 008
  if (/invalid_reaction/.test(msg)) return 'A reaction has to be an emoji.'
  if (/invalid_reply/.test(msg)) return "The message you're replying to isn't in this chat any more." // migration 007
  if (/not_a_contact/.test(msg)) return 'You can only give a nickname to someone in your friends list.' // migration 010
  if (/invalid_nickname/.test(msg)) return 'A nickname can be at most 60 characters.'
  const code = error.code || error.error_code || ''

  if (code === 'email_provider_disabled' || /email (sign-?ups?|logins?) (are|is) disabled/i.test(msg)) {
    return 'Email sign-in is switched off for this project. Ask the person who runs the app to turn on the Email provider in Supabase (Authentication → Sign In / Providers).'
  }
  if (code === 'signup_disabled' || /signups? not allowed/i.test(msg)) {
    return 'This app is invite-only. Ask the person who runs it to create your account.'
  }
  if (code === 'user_already_exists' || code === 'email_exists' || /already registered/i.test(msg)) {
    return 'An account with this email already exists. Go back and sign in instead.'
  }
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(msg)) return "That email and password don't match."
  if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit' || /rate limit|too many/i.test(msg)) {
    return 'Too many attempts. Please wait a minute and try again.'
  }
  if (code === 'weak_password') return 'Choose a stronger password (at least 8 characters).'
  if (code === 'email_not_confirmed') return 'Please confirm your email using the link we sent you.'
  if (code === 'user_banned') return 'This account has been disabled.'
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(msg)) {
    return "Can't reach the server. Check your connection and try again."
  }
  if (code === '42501' || code === 'PGRST301' || /jwt|not authenticated/i.test(msg)) return 'Your session has expired. Please sign in again.'
  // Unknown problem: say what the server said, so it can be diagnosed instead of guessed at.
  return withDetail(fallback, code, msg)
}

function withDetail(fallback, code, msg) {
  const detail = [code, msg].filter(Boolean).join(': ').slice(0, 200)
  return detail ? `${fallback} (${detail})` : fallback
}


/** Error carrying the original Postgres/Auth `code` (so callers can special-case e.g. 23505). */
export function apiError(error, fallback) {
  const e = new Error(friendlyError(error, fallback))
  e.code = error?.code
  return e
}
