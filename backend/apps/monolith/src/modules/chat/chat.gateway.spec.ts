import { Socket } from 'socket.io';

import { ChatGateway } from './chat.gateway';

function createClient(id: string, userId: string): Socket {
  return {
    id,
    handshake: {
      auth: {},
      query: { userId },
    },
    data: {},
    disconnect: jest.fn(),
    join: jest.fn(),
    leave: jest.fn(),
  } as unknown as Socket;
}

describe('ChatGateway socket registration', () => {
  it('delivers user events to every connected device and removes only the disconnected socket', () => {
    const gateway = new ChatGateway();
    const emit = jest.fn();
    const to = jest.fn(() => ({ emit }));
    gateway.server = { to } as any;

    const firstDevice = createClient('socket-1', 'user-1');
    const secondDevice = createClient('socket-2', 'user-1');
    gateway.handleConnection(firstDevice);
    gateway.handleConnection(secondDevice);

    gateway.sendToUser('user-1', 'message.received', { id: 'message-1' });

    expect(to).toHaveBeenCalledWith('socket-1');
    expect(to).toHaveBeenCalledWith('socket-2');
    expect(emit).toHaveBeenCalledTimes(2);

    gateway.handleDisconnect(firstDevice);
    emit.mockClear();
    to.mockClear();

    gateway.sendToUser('user-1', 'message.received', { id: 'message-2' });

    expect(to).toHaveBeenCalledTimes(1);
    expect(to).toHaveBeenCalledWith('socket-2');
    expect(emit).toHaveBeenCalledTimes(1);
  });
});
