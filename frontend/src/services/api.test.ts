import { afterEach, describe, expect, it, vi } from 'vitest';
import { post } from './api';

describe('session API client', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('fetches a new CSRF token after logout before the next login', async () => {
    const calls: string[] = [];
    let issued = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      calls.push(input);
      if (input.endsWith('/auth/csrf')) return new Response(JSON.stringify({ csrf: `token-${++issued}` }), { status: 200 });
      if (input.endsWith('/auth/login')) {
        expect((init?.headers as Record<string, string>)['x-csrf-token']).toBe(`token-${issued}`);
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    await post('/auth/login', { phone: '01700000000', password: 'local-test-password' });
    await post('/auth/logout', {});
    await post('/auth/login', { phone: '01700000000', password: 'local-test-password' });
    expect(calls).toEqual(['/api/v1/auth/csrf', '/api/v1/auth/login', '/api/v1/auth/logout', '/api/v1/auth/csrf', '/api/v1/auth/login']);
  });
});
