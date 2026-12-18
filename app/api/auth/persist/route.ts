import { NextRequest, NextResponse } from 'next/server';

/**
 * Re-issue the browser's Supabase session cookies via an HTTP Set-Cookie header.
 *
 * Why: the browser Supabase client writes the session with `document.cookie`.
 * Safari (WebKit Intelligent Tracking Prevention) caps cookies written from
 * JavaScript at 7 days, regardless of the max-age requested, so a user who
 * doesn't come back for a week is silently logged out. Cookies set by the
 * server in a Set-Cookie header are not subject to that cap.
 *
 * This route only echoes back the auth cookies the browser itself sent, with
 * the same options @supabase/ssr uses (path=/, SameSite=Lax, 400 days). It
 * never refreshes or rotates a token, so it can't invalidate a session.
 * AuthProvider calls it right after the browser writes a new session, when
 * the next token refresh is far away (no risk of echoing a stale token over
 * a freshly rotated one).
 */

// sb-<project-ref>-auth-token, plus its chunks (.0, .1, ...) when the session is large.
const AUTH_COOKIE = /^sb-[a-z0-9]+-auth-token(\.\d+)?$/;

const COOKIE_OPTIONS = {
  path: '/',
  sameSite: 'lax' as const,
  httpOnly: false, // the browser client must still be able to read it
  maxAge: 400 * 24 * 60 * 60,
};

export async function POST(request: NextRequest) {
  const response = NextResponse.json({ ok: true });
  response.headers.set('Cache-Control', 'no-store');

  for (const { name, value } of request.cookies.getAll()) {
    if (AUTH_COOKIE.test(name) && value) {
      response.cookies.set(name, value, COOKIE_OPTIONS);
    }
  }

  return response;
}
