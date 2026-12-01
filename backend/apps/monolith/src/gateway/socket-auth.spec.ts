import * as jwt from 'jsonwebtoken';
import { Socket } from 'socket.io';

import { authenticateSocket } from './socket-auth';

const SECRET = 'socket-auth-test-secret';

const makeClient = (auth: unknown, query: Record<string, unknown> = {}): Socket =>
  ({ handshake: { auth, query } }) as unknown as Socket;

describe('authenticateSocket', () => {
  beforeAll(() => {
    process.env.JWT_SECRET = SECRET;
  });

  it('returns the JWT subject for a valid token', () => {
    const token = jwt.sign({ sub: 'user-1' }, SECRET, { expiresIn: '5m' });
    expect(authenticateSocket(makeClient({ token }))).toEqual({ ok: true, userId: 'user-1' });
  });

  it('accepts the token from the handshake query as well', () => {
    const token = jwt.sign({ sub: 'user-2' }, SECRET, { expiresIn: '5m' });
    expect(authenticateSocket(makeClient(undefined, { token }))).toEqual({
      ok: true,
      userId: 'user-2',
    });
  });

  it('never falls back to a client-supplied userId', () => {
    expect(authenticateSocket(makeClient(undefined, { userId: 'victim' }))).toEqual({
      ok: false,
      reason: 'missing_token',
    });
  });

  it('rejects a token signed with the wrong secret', () => {
    const token = jwt.sign({ sub: 'user-3' }, 'other-secret', { expiresIn: '5m' });
    expect(authenticateSocket(makeClient({ token }))).toEqual({
      ok: false,
      reason: 'invalid_token',
    });
  });

  it('rejects an expired token', () => {
    const token = jwt.sign({ sub: 'user-4' }, SECRET, { expiresIn: '-1s' });
    expect(authenticateSocket(makeClient({ token }))).toEqual({
      ok: false,
      reason: 'invalid_token',
    });
  });

  it('rejects a token with no subject', () => {
    const token = jwt.sign({ role: 'admin' }, SECRET, { expiresIn: '5m' });
    expect(authenticateSocket(makeClient({ token }))).toEqual({
      ok: false,
      reason: 'invalid_token',
    });
  });

  it('rejects everything when JWT_SECRET is not configured', () => {
    const secret = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;
    try {
      const token = jwt.sign({ sub: 'user-5' }, secret as string, { expiresIn: '5m' });
      expect(authenticateSocket(makeClient({ token }))).toEqual({
        ok: false,
        reason: 'missing_secret',
      });
    } finally {
      process.env.JWT_SECRET = secret;
    }
  });
});
