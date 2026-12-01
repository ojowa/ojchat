import type { Socket } from 'socket.io';
import * as jwt from 'jsonwebtoken';

export type SocketAuthResult =
  | { ok: true; userId: string }
  | { ok: false; reason: 'missing_token' | 'invalid_token' | 'missing_secret' };

/**
 * Resolves the identity of a websocket connection from a verified JWT only.
 *
 * This is the websocket counterpart of `AuthMiddleware`: the handshake's
 * `userId` query parameter (or any other client-supplied value) is NEVER
 * consulted, because that would be the exact `x-user-id` spoofing hole that
 * was closed on the HTTP path — just moved to `/chat` and `/calls`.
 *
 * The mobile client already sends `auth: { token }` on both namespaces.
 */
export function authenticateSocket(client: Socket): SocketAuthResult {
  const handshake = client.handshake as unknown as {
    auth?: { token?: unknown };
    query?: { token?: unknown };
  };
  const rawToken = handshake?.auth?.token ?? handshake?.query?.token;
  const token = typeof rawToken === 'string' && rawToken.length > 0 ? rawToken : null;
  if (!token) return { ok: false, reason: 'missing_token' };

  const secret = process.env.JWT_SECRET;
  if (!secret) return { ok: false, reason: 'missing_secret' };

  try {
    const payload: unknown = jwt.verify(token, secret);
    const sub = (payload as { sub?: unknown })?.sub;
    if (typeof sub !== 'string' || sub.length === 0) {
      return { ok: false, reason: 'invalid_token' };
    }
    return { ok: true, userId: sub };
  } catch {
    return { ok: false, reason: 'invalid_token' };
  }
}
