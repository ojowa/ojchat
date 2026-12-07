import * as jwt from 'jsonwebtoken';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Socket } from 'socket.io';
import { Repository } from 'typeorm';
import { CallSession } from '@app/common/entities';

import { CallsGateway } from './calls.gateway';

const SECRET = 'calls-gateway-test-secret';

type Emitted = { socketId: string; event: string; data: any };
type CallStore = { repository: Repository<CallSession>; sessions: Partial<CallSession>[] };

function createCallStore(initial: Partial<CallSession>[] = []): CallStore {
  const sessions = [...initial];
  const matches = (session: Partial<CallSession>, criteria: Record<string, any>) =>
    Object.entries(criteria).every(([key, expected]) => {
      if (expected && typeof expected === 'object' && expected._type === 'in') {
        return expected._value.includes((session as Record<string, any>)[key]);
      }
      return (session as Record<string, any>)[key] === expected;
    });

  const repository = {
    find: jest.fn(async ({ where }: { where: Record<string, any>[] }) =>
      sessions.filter((session) => where.some((criteria) => matches(session, criteria))),
    ),
    findOne: jest.fn(
      async ({ where }: { where: Record<string, any> }) =>
        sessions.find((session) => matches(session, where)) ?? null,
    ),
    create: jest.fn((session) => session),
    insert: jest.fn(async (session: Partial<CallSession>) => {
      sessions.push({ ...session, startedAt: session.startedAt ?? new Date() });
      return { identifiers: [{ id: session.id }] };
    }),
    update: jest.fn(async (criteria, changes: Partial<CallSession>) => {
      const where = typeof criteria === 'string' ? { id: criteria } : criteria;
      let affected = 0;
      for (const session of sessions) {
        if (matches(session, where)) {
          Object.assign(session, changes);
          affected += 1;
        }
      }
      return { affected };
    }),
  };
  return { repository: repository as unknown as Repository<CallSession>, sessions };
}

function createGateway(callStore = createCallStore(), eventEmitter?: EventEmitter2) {
  const gateway = new CallsGateway(callStore.repository, eventEmitter);
  const emitted: Emitted[] = [];
  gateway.server = {
    to: (socketId: string) => ({
      emit: (event: string, data: any) => emitted.push({ socketId, event, data }),
    }),
  } as any;
  return { gateway, emitted, callStore };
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
async function startCall(gateway: CallsGateway, caller: Socket, callId: string, calleeId: string) {
  await gateway.handleCallInitiated(caller, { callId, calleeId, callType: 'audio' });
}

describe('CallsGateway authorization', () => {
  beforeAll(() => {
    process.env.JWT_SECRET = SECRET;
  });

  it('rejects connections that carry no token', () => {
    const { gateway } = createGateway();
    const client = makeClient('socket-1');

    gateway.handleConnection(client);

    expect(client.disconnect).toHaveBeenCalled();
    expect(client.data.userId).toBeUndefined();
  });

  it('registers the verified JWT subject even when the handshake claims another user', () => {
    const { gateway } = createGateway();
    const client = makeClient('socket-2', 'real-user');
    (client.handshake as any).query = { userId: 'victim' };

    gateway.handleConnection(client);

    expect(client.disconnect).not.toHaveBeenCalled();
    expect(client.data.userId).toBe('real-user');
  });

  it('rings the callee with the verified caller identity, not one from the payload', async () => {
    const { gateway, emitted } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    connect(gateway, 'socket-callee', 'callee-1');

    await gateway.handleCallInitiated(caller, {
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

  it('acknowledges call initiation only after the call room is persisted', async () => {
    const { gateway } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-ack');
    connect(gateway, 'socket-callee', 'callee-ack');
    const ack = jest.fn();

    await gateway.handleCallInitiated(
      caller,
      { callId: 'call-ack', calleeId: 'callee-ack', callType: 'audio' },
      ack,
    );

    expect(ack).toHaveBeenCalledWith({ ok: true, callId: 'call-ack' });
  });

  it('does not persist or notify twice for a duplicate initiation event', async () => {
    const eventEmitter = { emit: jest.fn() } as unknown as EventEmitter2;
    const { gateway, emitted, callStore } = createGateway(createCallStore(), eventEmitter);
    const caller = connect(gateway, 'socket-caller', 'caller-idempotent');
    connect(gateway, 'socket-callee', 'callee-idempotent');
    const firstAck = jest.fn();
    const duplicateAck = jest.fn();
    const initiation = {
      callId: 'call-idempotent',
      calleeId: 'callee-idempotent',
      callType: 'audio',
    };

    await gateway.handleCallInitiated(caller, initiation, firstAck);
    await gateway.handleCallInitiated(caller, initiation, duplicateAck);

    expect(firstAck).toHaveBeenCalledWith({ ok: true, callId: 'call-idempotent' });
    expect(duplicateAck).toHaveBeenCalledWith({ ok: true, callId: 'call-idempotent' });
    expect(callStore.repository.insert).toHaveBeenCalledTimes(1);
    expect(emitted.filter((event) => event.event === 'call.ringing')).toHaveLength(1);
    expect(eventEmitter.emit).toHaveBeenCalledTimes(1);
  });

  it('replays an active ringing call when the callee reconnects', async () => {
    const { gateway, emitted } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-replay');
    await gateway.handleCallInitiated(caller, {
      callId: 'call-replay',
      calleeId: 'callee-replay',
      callType: 'video',
      conversationId: 'conversation-replay',
    });

    const reconnectedCallee = makeClient('socket-callee-reconnected', 'callee-replay');
    await gateway.handleConnection(reconnectedCallee);

    expect(reconnectedCallee.join).toHaveBeenCalledWith('call-replay');
    expect(emitted).toContainEqual(
      expect.objectContaining({
        socketId: 'socket-callee-reconnected',
        event: 'call.ringing',
        data: expect.objectContaining({
          callId: 'call-replay',
          callerId: 'caller-replay',
          callType: 'video',
          conversationId: 'conversation-replay',
        }),
      }),
    );
  });

  it('persists ringing calls and restores them after the gateway is recreated', async () => {
    const callStore = createCallStore();
    const firstGateway = createGateway(callStore);
    const caller = connect(firstGateway.gateway, 'socket-caller', 'caller-durable');
    const ack = jest.fn();

    await firstGateway.gateway.handleCallInitiated(
      caller,
      {
        callId: 'call-durable',
        calleeId: 'callee-durable',
        callType: 'video',
        conversationId: 'conversation-durable',
      },
      ack,
    );

    expect(ack).toHaveBeenCalledWith({ ok: true, callId: 'call-durable' });
    expect(callStore.sessions[0]).toMatchObject({
      id: 'call-durable',
      callerId: 'caller-durable',
      calleeId: 'callee-durable',
      callType: 'video',
      conversationId: 'conversation-durable',
      status: 'ringing',
    });

    const restartedGateway = createGateway(callStore);
    const reconnectedCallee = makeClient('socket-callee-after-restart', 'callee-durable');
    await restartedGateway.gateway.handleConnection(reconnectedCallee);

    expect(reconnectedCallee.join).toHaveBeenCalledWith('call-durable');
    expect(restartedGateway.emitted).toContainEqual(
      expect.objectContaining({
        socketId: 'socket-callee-after-restart',
        event: 'call.ringing',
        data: expect.objectContaining({
          callId: 'call-durable',
          callerId: 'caller-durable',
          callType: 'video',
          conversationId: 'conversation-durable',
        }),
      }),
    );
  });

  it('marks expired persisted ringing calls ended and does not replay them', async () => {
    const callStore = createCallStore([
      {
        id: 'call-expired',
        callerId: 'caller-expired',
        calleeId: 'callee-expired',
        callType: 'audio',
        status: 'ringing',
        startedAt: new Date(Date.now() - 31_000),
      },
    ]);
    const { gateway, emitted } = createGateway(callStore);
    const callee = makeClient('socket-callee-expired', 'callee-expired');

    await gateway.handleConnection(callee);

    expect(callStore.sessions[0]).toMatchObject({
      id: 'call-expired',
      status: 'ended',
      endReason: 'timeout',
    });

    expect(emitted).not.toContainEqual(expect.objectContaining({ event: 'call.ringing' }));
  });

  it('does not replay a persisted call that was already answered', async () => {
    const callStore = createCallStore([
      {
        id: 'call-answered-before-restart',
        callerId: 'caller-answered',
        calleeId: 'callee-answered',
        callType: 'video',
        status: 'active',
        startedAt: new Date(),
      },
    ]);
    const { gateway, emitted } = createGateway(callStore);

    await gateway.handleConnection(makeClient('socket-callee-answered', 'callee-answered'));

    expect(emitted).not.toContainEqual(expect.objectContaining({ event: 'call.ringing' }));
  });

  it('lets only the callee answer', async () => {
    const { gateway, emitted, callStore } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    const callee = connect(gateway, 'socket-callee', 'callee-1');
    await startCall(gateway, caller, 'call-1', 'callee-1');
    emitted.length = 0;

    await gateway.handleCallAnswered(caller, { callId: 'call-1' });

    expect(emitted).toHaveLength(0);

    await gateway.handleCallAnswered(callee, { callId: 'call-1' });

    expect(emitted).toEqual([
      { socketId: 'socket-caller', event: 'call.answered', data: { callId: 'call-1' } },
    ]);
    expect(callStore.sessions[0]).toMatchObject({ status: 'active' });
  });

  it('drops answered/rejected/ended for a guessed callId from a non-participant', async () => {
    const { gateway, emitted } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    connect(gateway, 'socket-callee', 'callee-1');
    const outsider = connect(gateway, 'socket-outsider', 'outsider-1');
    await startCall(gateway, caller, 'call-1', 'callee-1');
    emitted.length = 0;

    await gateway.handleCallAnswered(outsider, { callId: 'call-1' });
    await gateway.handleCallRejected(outsider, { callId: 'call-1', reason: 'declined' });
    await gateway.handleCallEnded(outsider, { callId: 'call-1' });

    expect(emitted).toHaveLength(0);
    // The room must survive: an outsider cannot tear down someone else's call.
    expect((gateway as any).callRooms.has('call-1')).toBe(true);
  });

  it('rejects a call from the caller side too, since answering belongs to the callee', async () => {
    const { gateway, emitted } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    connect(gateway, 'socket-callee', 'callee-1');
    await startCall(gateway, caller, 'call-1', 'callee-1');
    emitted.length = 0;

    await gateway.handleCallRejected(caller, { callId: 'call-1' });

    expect(emitted).toHaveLength(0);
    expect((gateway as any).callRooms.has('call-1')).toBe(true);
  });

  it('lets either participant end the call and notifies only the other side', async () => {
    const { gateway, emitted, callStore } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    const callee = connect(gateway, 'socket-callee', 'callee-1');
    await startCall(gateway, caller, 'call-1', 'callee-1');
    await gateway.handleCallAnswered(callee, { callId: 'call-1' });
    emitted.length = 0;

    await gateway.handleCallEnded(callee, { callId: 'call-1' });

    expect(emitted).toEqual([
      { socketId: 'socket-caller', event: 'call.ended', data: { callId: 'call-1' } },
    ]);
    expect((gateway as any).callRooms.has('call-1')).toBe(false);
    expect(callStore.sessions[0]).toMatchObject({ status: 'ended', endReason: 'ended' });
  });

  it('relays SDP and ICE between the participants of the call', async () => {
    const { gateway, emitted } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    const callee = connect(gateway, 'socket-callee', 'callee-1');
    await startCall(gateway, caller, 'call-1', 'callee-1');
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

  it('drops signalling from a non-participant or aimed at someone outside the call', async () => {
    const { gateway, emitted } = createGateway();
    const caller = connect(gateway, 'socket-caller', 'caller-1');
    connect(gateway, 'socket-callee', 'callee-1');
    connect(gateway, 'socket-outsider', 'outsider-1');
    connect(gateway, 'socket-bystander', 'bystander-1');
    await startCall(gateway, caller, 'call-1', 'callee-1');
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
