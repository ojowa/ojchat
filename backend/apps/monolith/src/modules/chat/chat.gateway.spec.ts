import * as jwt from 'jsonwebtoken';
import { Socket } from 'socket.io';

import { ChatGateway } from './chat.gateway';

const SECRET = 'chat-gateway-test-secret';

function createClient(id: string, auth: Record<string, unknown> = {}): Socket {
  return {
    id,
    handshake: { auth, query: {} },
    data: {},
    disconnect: jest.fn(),
    join: jest.fn(),
    leave: jest.fn(),
  } as unknown as Socket;
}

const signedFor = (userId: string) => ({
  token: jwt.sign({ sub: userId }, SECRET, { expiresIn: '5m' }),
});

describe('ChatGateway socket registration', () => {
  beforeAll(() => {
    process.env.JWT_SECRET = SECRET;
  });

  it('rejects a connection that carries no token', () => {
    const gateway = new ChatGateway();
    const client = createClient('socket-1');

    gateway.handleConnection(client);

    expect(client.disconnect).toHaveBeenCalled();
    expect(client.data.userId).toBeUndefined();
  });

  it('rejects a connection that claims an identity in the handshake query', () => {
    const gateway = new ChatGateway();
    const spoofed = {
      ...createClient('socket-2'),
      handshake: { auth: {}, query: { userId: 'victim-id' } },
    } as unknown as Socket;

    gateway.handleConnection(spoofed);

    expect(spoofed.disconnect).toHaveBeenCalled();
    expect(spoofed.data.userId).toBeUndefined();
  });

  it('rejects an invalid token', () => {
    const gateway = new ChatGateway();
    const client = createClient('socket-3', { token: 'not-a-jwt' });

    gateway.handleConnection(client);

    expect(client.disconnect).toHaveBeenCalled();
    expect(client.data.userId).toBeUndefined();
  });

  it('uses the JWT subject even when a spoofed userId is also present', () => {
    const gateway = new ChatGateway();
    const client = createClient('socket-4', {
      token: jwt.sign({ sub: 'real-user' }, SECRET, { expiresIn: '5m' }),
    });
    (client.handshake as unknown as { query: Record<string, string> }).query = { userId: 'victim' };

    gateway.handleConnection(client);

    expect(client.disconnect).not.toHaveBeenCalled();
    expect(client.data.userId).toBe('real-user');
  });

  it('delivers user events to every connected device and removes only the disconnected socket', () => {
    const gateway = new ChatGateway();
    const emit = jest.fn();
    const to = jest.fn(() => ({ emit }));
    gateway.server = { to } as any;

    const firstDevice = createClient('socket-5', signedFor('user-1'));
    const secondDevice = createClient('socket-6', signedFor('user-1'));
    gateway.handleConnection(firstDevice);
    gateway.handleConnection(secondDevice);

    gateway.sendToUser('user-1', 'message.received', { id: 'message-1' });

    expect(to).toHaveBeenCalledWith('socket-5');
    expect(to).toHaveBeenCalledWith('socket-6');
    expect(emit).toHaveBeenCalledTimes(2);

    gateway.handleDisconnect(firstDevice);
    emit.mockClear();
    to.mockClear();

    gateway.sendToUser('user-1', 'message.received', { id: 'message-2' });

    expect(to).toHaveBeenCalledTimes(1);
    expect(to).toHaveBeenCalledWith('socket-6');
    expect(emit).toHaveBeenCalledTimes(1);
  });
});
