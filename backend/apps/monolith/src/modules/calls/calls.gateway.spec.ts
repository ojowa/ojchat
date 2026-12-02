import * as jwt from 'jsonwebtoken';
import { Socket } from 'socket.io';

import { CallsGateway } from './calls.gateway';

const SECRET = 'calls-gateway-test-secret';

type Emitted = { socketId: string; event: string; data: any };

function createGateway() {
  const gateway = new CallsGateway();
  const emitted: Emitted[] = [];
  gateway.server = {
    to: (socketId: string) => ({
      emit: (event: string, data: any) => emitted.push({ socketId, event, data }),
    }),
  } as any;
  return { gateway, emitted };
}

function makeClient(id: string, userId?: string): Socket {
  const auth = userId ? { token: jwt.sign({ sub: userId }, SECRET, { expiresIn: '5m' }) } : {};
  return {
    id,
    handshake: { auth, query: {} },
    data: {},
    disconnect: jest.fn(),
    join: jest.fn(),
    leave: jest.fn(),
  } as unknown as Socket;
}

function connect(gateway: CallsGateway, id: string, userId: string): Socket {
  const client = makeClient(id, userId);
  gateway.handleConnection(client);
  return client;
}

/** Starts a call the way the mobile client does: caller emits `call.initiated`. */
function startCall(gateway: CallsGateway, caller: Socket, callId: string, calleeId: string) {
  gateway.handleCallInitiated(caller, { callId, calleeId, callType: 'audio' });
}

describe('CallsGateway authorization', () => {
  beforeAll(() => {
    process.env.JWT_SECRET = SECRET;
  });

  it('rejects connections that carry no token', () => {
    const gateway = new CallsGateway();
    const client = makeClient('socket-1');

    gateway.handleConnection(client);

    expect(client.disconnect).toHaveBeenCalled();
    expect(client.data.userId).toBeUndefined();
  });

  it('registers the verified JWT subject even when the handshake claims another user', () => {
    const gateway = new CallsGateway();
    const client = makeClient('socket-2', 'real-user');
    (client.handshake as any).query = { userId: 'victim' };

    gateway.handleConnection(client);

    expect(client.disconnect).not.toHaveBeenCalled();
    expect(client.data.userId).toBe('real-user');
  });

  it('rings the callee with the verified caller identity, not one from the payload', () => {
    const { gateway, emitted } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    connect(gateway, 'socket-callee', 'callee-1');

    gateway.handleCallInitiated(caller, {
      callId: 'call-1',
      calleeId: 'callee-1',
      callerId: 'spoofed-someone-else',
      callType: 'video',
      conversationId: 'conversation-1',
    } as any);

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      socketId: 'socket-callee',
      event: 'call.ringing',
      data: {
        callId: 'call-1',
        callerId: 'caller-1',
        conversationId: 'conversation-1',
      },
    });
  });

  it('lets only the callee answer', () => {
    const { gateway, emitted } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    const callee = connect(gateway, 'socket-callee', 'callee-1');
    startCall(gateway, caller, 'call-1', 'callee-1');
    emitted.length = 0;

    gateway.handleCallAnswered(caller, { callId: 'call-1' });

    expect(emitted).toHaveLength(0);

    gateway.handleCallAnswered(callee, { callId: 'call-1' });

    expect(emitted).toEqual([
      { socketId: 'socket-caller', event: 'call.answered', data: { callId: 'call-1' } },
    ]);
  });

  it('drops answered/rejected/ended for a guessed callId from a non-participant', () => {
    const { gateway, emitted } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    connect(gateway, 'socket-callee', 'callee-1');
    const outsider = connect(gateway, 'socket-outsider', 'outsider-1');
    startCall(gateway, caller, 'call-1', 'callee-1');
    emitted.length = 0;

    gateway.handleCallAnswered(outsider, { callId: 'call-1' });
    gateway.handleCallRejected(outsider, { callId: 'call-1', reason: 'declined' });
    gateway.handleCallEnded(outsider, { callId: 'call-1' });

    expect(emitted).toHaveLength(0);
    // The room must survive: an outsider cannot tear down someone else's call.
    expect((gateway as any).callRooms.has('call-1')).toBe(true);
  });

  it('rejects a call from the caller side too, since answering belongs to the callee', () => {
    const { gateway, emitted } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    connect(gateway, 'socket-callee', 'callee-1');
    startCall(gateway, caller, 'call-1', 'callee-1');
    emitted.length = 0;

    gateway.handleCallRejected(caller, { callId: 'call-1' });

    expect(emitted).toHaveLength(0);
    expect((gateway as any).callRooms.has('call-1')).toBe(true);
  });

  it('lets either participant end the call and notifies only the other side', () => {
    const { gateway, emitted } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    const callee = connect(gateway, 'socket-callee', 'callee-1');
    startCall(gateway, caller, 'call-1', 'callee-1');
    gateway.handleCallAnswered(callee, { callId: 'call-1' });
    emitted.length = 0;

    gateway.handleCallEnded(callee, { callId: 'call-1' });

    expect(emitted).toEqual([
      { socketId: 'socket-caller', event: 'call.ended', data: { callId: 'call-1' } },
    ]);
    expect((gateway as any).callRooms.has('call-1')).toBe(false);
  });

  it('relays SDP and ICE between the participants of the call', () => {
    const { gateway, emitted } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    const callee = connect(gateway, 'socket-callee', 'callee-1');
    startCall(gateway, caller, 'call-1', 'callee-1');
    emitted.length = 0;

    gateway.handleSdpOffer(caller, {
      callId: 'call-1',
      sdp: { type: 'offer', sdp: 'v=0' },
      targetUserId: 'callee-1',
    });
    gateway.handleSdpAnswer(callee, {
      callId: 'call-1',
      sdp: { type: 'answer', sdp: 'v=0' },
      targetUserId: 'caller-1',
    });
    gateway.handleIceCandidate(callee, {
      callId: 'call-1',
      candidate: { candidate: 'candidate:1' },
      targetUserId: 'caller-1',
    });

    expect(emitted).toEqual([
      {
        socketId: 'socket-callee',
        event: 'sdp.offer',
        data: { callId: 'call-1', sdp: { type: 'offer', sdp: 'v=0' }, fromUserId: 'caller-1' },
      },
      {
        socketId: 'socket-caller',
        event: 'sdp.answer',
        data: { callId: 'call-1', sdp: { type: 'answer', sdp: 'v=0' }, fromUserId: 'callee-1' },
      },
      {
        socketId: 'socket-caller',
        event: 'ice.candidate',
        data: {
          callId: 'call-1',
          candidate: { candidate: 'candidate:1' },
          fromUserId: 'callee-1',
        },
      },
    ]);
  });

  it('drops signalling from a non-participant or aimed at someone outside the call', () => {
    const { gateway, emitted } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    connect(gateway, 'socket-callee', 'callee-1');
    connect(gateway, 'socket-outsider', 'outsider-1');
    connect(gateway, 'socket-bystander', 'bystander-1');
    startCall(gateway, caller, 'call-1', 'callee-1');
    emitted.length = 0;

    // Non-participant pushing an offer into someone else's call.
    gateway.handleSdpOffer(connect(gateway, 'socket-outsider-2', 'outsider-2'), {
      callId: 'call-1',
      sdp: {},
      targetUserId: 'callee-1',
    });
    // Participant aiming their offer at a user who is not in the call.
    gateway.handleSdpOffer(caller, { callId: 'call-1', sdp: {}, targetUserId: 'bystander-1' });
    // Same, for ICE candidates.
    gateway.handleIceCandidate(caller, {
      callId: 'call-1',
      candidate: {},
      targetUserId: 'outsider-1',
    });
    // Signalling for a callId that has no room at all.
    gateway.handleSdpOffer(caller, { callId: 'unknown-call', sdp: {}, targetUserId: 'callee-1' });

    expect(emitted).toHaveLength(0);
  });
});
