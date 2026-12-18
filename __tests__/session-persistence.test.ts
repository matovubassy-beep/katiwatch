/**
 * Session persistence — guards against changes that log users out.
 */
import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import fs from 'fs';
import path from 'path';
import { POST } from '../app/api/auth/persist/route';

const read = (p: string) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf-8');

describe('/api/auth/persist', () => {
  it('re-issues only Supabase auth cookies, with a long server-side max-age', async () => {
    const req = new NextRequest('https://example.com/api/auth/persist', {
      method: 'POST',
      headers: {
        cookie: [
          'sb-abcref-auth-token.0=chunk0',
          'sb-abcref-auth-token.1=chunk1',
          'sb-abcref-auth-token-code-verifier=verifier',
          'other=1',
        ].join('; '),
      },
    });
    const res = await POST(req);
    const set = res.cookies.getAll();
    const names = set.map(c => c.name).sort();

    expect(names).toEqual(['sb-abcref-auth-token.0', 'sb-abcref-auth-token.1']);
    for (const c of set) {
      expect(c.maxAge).toBe(400 * 24 * 60 * 60);
      expect(c.path).toBe('/');
      expect(c.httpOnly).toBe(false);
    }
    expect(set.find(c => c.name === 'sb-abcref-auth-token.0')?.value).toBe('chunk0');
  });

  it('sets nothing for a signed-out browser', async () => {
    const req = new NextRequest('https://example.com/api/auth/persist', { method: 'POST' });
    const res = await POST(req);
    expect(res.cookies.getAll()).toHaveLength(0);
  });
});

describe('logout scope', () => {
  it('no sign-out revokes the user on every device', () => {
    for (const file of [
      'components/AuthProvider.tsx',
      'panel/app/login/LoginForm.tsx',
      'panel/app/components/layout.tsx',
    ]) {
      expect(read(file), file).not.toMatch(/signOut\(\s*\)/);
    }
  });
});

describe('AuthProvider', () => {
  it('re-persists cookies after the browser writes a session', () => {
    const src = read('components/AuthProvider.tsx');
    expect(src).toContain("'/api/auth/persist'");
    expect(src).toContain("event === 'TOKEN_REFRESHED'");
    expect(src).toContain('PERSIST_MIN_SECONDS_LEFT');
  });
});
