import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Ack } from '@nestjs/websockets/decorators/ack.decorator';
import { Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Server, Socket } from 'socket.io';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { In, Repository } from 'typeorm';
import { CallSession } from '@app/common/entities';
import { authenticateSocket } from '../../gateway/socket-auth';

export const CALL_RING_TIMEOUT_MS = 30_000;

interface CallRoom {
  callId: string;
  callerId: string;
  calleeId: string;
  callType: string;
  conversationId?: string;
  callerSocketId?: string;
  calleeSocketId?: string;
  connectedAt?: Date;
  expiresAt: number;
  timeout?: ReturnType<typeof setTimeout>;
}

@WebSocketGateway({ cors: { origin: '*' }, namespace: '/calls' })
export class CallsGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Server;
  private readonly logger = new Logger(CallsGateway.name);
  private userSockets = new Map<string, Set<string>>(); // userId -> Set<socketId>
  private callRooms = new Map<string, CallRoom>();

  constructor(
    @InjectRepository(CallSession) private readonly callRepository: Repository<CallSession>,
    private readonly eventEmitter?: EventEmitter2,
  ) {}

  async handleConnection(client: Socket) {
    // Identity comes from a verified JWT only. The previous implementation
    // trusted `handshake.query.userId` unconditionally, so anyone could
    // register as any user (and receive their calls) — the same spoofing
    // class as the HTTP x-user-id hole.
    const auth = authenticateSocket(client);
    if (!auth.ok) {
      this.logger.warn(`Rejecting calls connection ${client.id}: ${auth.reason}`);
      client.disconnect();
      return;
    }

    const sockets = this.userSockets.get(auth.userId) ?? new Set<string>();
    sockets.add(client.id);
    this.userSockets.set(auth.userId, sockets);
    client.data.userId = auth.userId;

    try {
      await this.restoreRingingCalls(auth.userId, client);
    } catch (error) {
      this.logger.error(
        `Failed to restore ringing calls for user ${auth.userId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    this.logger.log(`Client connected: ${client.id} (user: ${auth.userId})`);
  }

  private async restoreRingingCalls(userId: string, client: Socket): Promise<void> {
    const calls = await this.callRepository.find({
      where: [
        { callerId: userId, status: 'ringing' },
        { calleeId: userId, status: 'ringing' },
      ],
      order: { startedAt: 'ASC' },
    });

    for (const call of calls) {
      const startedAt = new Date(call.startedAt).getTime();
      if (!Number.isFinite(startedAt) || startedAt + CALL_RING_TIMEOUT_MS <= Date.now()) {
        const endedAt = new Date();
        const result = await this.callRepository.update(
          { id: call.id, status: 'ringing' },
          { status: 'ended', endedAt, endReason: 'timeout' },
        );
        if (result.affected !== 0) {
          this.sendToUser(call.callerId, 'call.ended', { callId: call.id, reason: 'timeout' });
          this.sendToUser(call.calleeId, 'call.ended', { callId: call.id, reason: 'timeout' });
        }
        continue;
      }

      const room = this.getOrCreateRoom(call, startedAt);
      if (userId === room.callerId) {
        room.callerSocketId = client.id;
        client.join(room.callId);
      }
      if (userId === room.calleeId) {
        room.calleeSocketId = client.id;
        client.join(room.callId);
        this.server.to(client.id).emit('call.ringing', {
          callId: room.callId,
          callerId: room.callerId,
          callType: room.callType,
          conversationId: room.conversationId,
        });
      }
    }
  }

  private getOrCreateRoom(call: CallSession, startedAt = new Date(call.startedAt).getTime()) {
    const existing = this.callRooms.get(call.id);
    if (existing) return existing;

    const room: CallRoom = {
      callId: call.id,
      callerId: call.callerId,
      calleeId: call.calleeId,
      callType: call.callType,
      conversationId: call.conversationId,
      expiresAt: startedAt + CALL_RING_TIMEOUT_MS,
    };
    this.callRooms.set(call.id, room);
    this.scheduleRingTimeout(room);
    return room;
  }

  private scheduleRingTimeout(room: CallRoom): void {
    room.timeout = setTimeout(
      () => {
        this.expireCall(room).catch((error) =>
          this.logger.error(
            `Unexpected timeout cleanup failure for call ${room.callId}`,
            error instanceof Error ? error.stack : String(error),
          ),
        );
      },
      Math.max(0, room.expiresAt - Date.now()),
    );
    (room.timeout as NodeJS.Timeout).unref?.();
  }

  private async expireCall(room: CallRoom): Promise<void> {
    let result: { affected?: number } | undefined;
    try {
      result = await this.callRepository.update(
        { id: room.callId, status: 'ringing' },
        { status: 'ended', endedAt: new Date(), endReason: 'timeout' },
      );
    } catch (error) {
      this.logger.error(
        `Failed to persist timeout for call ${room.callId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }

    if (result?.affected === 0) {
      try {
        const call = await this.callRepository.findOne({ where: { id: room.callId } });
        if (call?.status === 'active') {
          room.connectedAt = call.connectedAt ?? new Date();
          room.timeout = undefined;
          return;
        }
      } catch (error) {
        this.logger.error(
          `Failed to verify timed-out call ${room.callId}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    this.removeRoom(room);
    this.sendToUser(room.callerId, 'call.ended', { callId: room.callId, reason: 'timeout' });
    this.sendToUser(room.calleeId, 'call.ended', { callId: room.callId, reason: 'timeout' });
  }

  private removeRoom(room: CallRoom): void {
    if (room.timeout) clearTimeout(room.timeout);
    if (this.callRooms.get(room.callId) === room) this.callRooms.delete(room.callId);
  }

  handleDisconnect(client: Socket) {
    const userId = client.data.userId;
    if (userId) {
      const sockets = this.userSockets.get(userId);
      if (sockets) {
        sockets.delete(client.id);
        if (sockets.size === 0) {
          this.userSockets.delete(userId);
        }
      }
      this.logger.log(`Client disconnected: ${client.id} (user: ${userId})`);
    }
  }

  /**
   * Resolves a call room only when the sending socket's verified identity is
   * one of the two participants. Rooms are keyed by a client-generated
   * callId, which is guessable, so knowing the id must never authorize
   * answering, rejecting, ending or relaying signalling for someone else's
   * call.
   */
  private getRoomAsParticipant(client: Socket, callId: unknown): CallRoom | null {
    const userId = client.data.userId as string | undefined;
    if (!userId) return null;
    if (typeof callId !== 'string' || callId.length === 0) return null;
    const room = this.callRooms.get(callId);
    if (!room) return null;
    return room.callerId === userId || room.calleeId === userId ? room : null;
  }

  private getRoomAsCallee(client: Socket, callId: unknown): CallRoom | null {
    const room = this.getRoomAsParticipant(client, callId);
    return room && room.calleeId === client.data.userId ? room : null;
  }

  /**
   * A signalling relay is allowed only when the sender is a participant of
   * the call and `targetUserId` is the *other* participant — otherwise any
   * authenticated user could push arbitrary SDP/ICE payloads at any other
   * user by inventing a callId.
   */
  private getRelayRoom(client: Socket, callId: unknown, targetUserId: unknown): CallRoom | null {
    const room = this.getRoomAsParticipant(client, callId);
    if (!room) return null;
    if (typeof targetUserId !== 'string') return null;
    const senderId = client.data.userId;
    const otherParticipant = room.callerId === senderId ? room.calleeId : room.callerId;
    return targetUserId === otherParticipant ? room : null;
  }

  @SubscribeMessage('call.initiated')
  async handleCallInitiated(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: { callId: string; calleeId: string; callType: string; conversationId?: string },
    @Ack()
    acknowledge?: (response: { ok: boolean; callId: string }) => void,
  ) {
    const callerId = client.data.userId as string | undefined;
    this.logger.debug(
      `call.initiated received: callId=${data.callId} callerId=${callerId} calleeId=${data.calleeId} callType=${data.callType}`,
    );

    if (!callerId) {
      this.logger.warn(`call.initiated rejected: no callerId for socket ${client.id}`);
      acknowledge?.({ ok: false, callId: data.callId });
      return;
    }

    if (
      typeof data.callId !== 'string' ||
      !data.callId ||
      typeof data.calleeId !== 'string' ||
      !data.calleeId ||
      data.calleeId === callerId ||
      !['audio', 'video'].includes(data.callType)
    ) {
      this.logger.warn(`call.initiated rejected: invalid data for callId=${data.callId}`);
      acknowledge?.({ ok: false, callId: data.callId });
      return;
    }

    let existing: CallSession | null;
    try {
      existing = await this.callRepository.findOne({ where: { id: data.callId } });
    } catch (error) {
      this.logger.error(
        `Failed to check persisted call ${data.callId}`,
        error instanceof Error ? error.stack : String(error),
      );
      acknowledge?.({ ok: false, callId: data.callId });
      return;
    }

    if (existing) {
      const sameCall =
        existing.callerId === callerId &&
        existing.calleeId === data.calleeId &&
        existing.callType === data.callType &&
        existing.status === 'ringing';
      const startedAt = new Date(existing.startedAt).getTime();
      if (!sameCall) {
        this.logger.warn(`call.initiated rejected: call ${data.callId} exists but doesn't match`);
        acknowledge?.({ ok: false, callId: data.callId });
        return;
      }
      if (!Number.isFinite(startedAt) || startedAt + CALL_RING_TIMEOUT_MS <= Date.now()) {
        try {
          const result = await this.callRepository.update(
            { id: data.callId, status: 'ringing' },
            { status: 'ended', endedAt: new Date(), endReason: 'timeout' },
          );
          if (result.affected !== 0) {
            const expiredRoom = this.callRooms.get(data.callId);
            if (expiredRoom) this.removeRoom(expiredRoom);
            this.sendToUser(data.calleeId, 'call.ended', {
              callId: data.callId,
              reason: 'timeout',
            });
          }
        } catch (error) {
          this.logger.error(
            `Failed to expire persisted call ${data.callId}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
        acknowledge?.({ ok: false, callId: data.callId });
        return;
      }

      const alreadyKnown = this.callRooms.has(data.callId);
      const room = this.getOrCreateRoom(existing, startedAt);
      room.callerSocketId = client.id;
      client.join(data.callId);
      acknowledge?.({ ok: true, callId: data.callId });
      this.logger.debug(`call.initiated ack (existing): callId=${data.callId} ok=true`);
      if (!alreadyKnown) {
        this.sendToUser(room.calleeId, 'call.ringing', {
          callId: room.callId,
          callerId: room.callerId,
          callType: room.callType,
          conversationId: room.conversationId,
        });
      }
      return;
    }

    const startedAt = new Date();
    const session = this.callRepository.create({
      id: data.callId,
      callerId,
      calleeId: data.calleeId,
      callType: data.callType,
      status: 'ringing',
      conversationId: data.conversationId,
      startedAt,
    });
    try {
      await this.callRepository.insert(session);
    } catch (error) {
      this.logger.error(
        `Failed to persist call ${data.callId} before ringing`,
        error instanceof Error ? error.stack : String(error),
      );
      acknowledge?.({ ok: false, callId: data.callId });
      return;
    }

    const room = this.getOrCreateRoom(session, startedAt.getTime());
    room.callerSocketId = client.id;
    client.join(data.callId);
    acknowledge?.({ ok: true, callId: data.callId });
    this.logger.debug(`call.initiated ack (new): callId=${data.callId} ok=true`);
    this.sendToUser(data.calleeId, 'call.ringing', {
      callId: data.callId,
      callerId,
      callType: data.callType,
      conversationId: data.conversationId,
    });

    try {
      this.eventEmitter?.emit('notification.send', {
        userId: data.calleeId,
        type: 'incoming_call',
        title: 'Incoming Call',
        body: data.callType === 'video' ? 'Incoming video call' : 'Incoming voice call',
        data: {
          callId: data.callId,
          callerId,
          callType: data.callType,
          conversationId: data.conversationId,
        },
      });
    } catch (error) {
      this.logger.error(
        `Failed to dispatch incoming-call notification for ${data.callId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    this.logger.log(`Call initiated: ${data.callId} from ${callerId} to ${data.calleeId}`);
  }

  @SubscribeMessage('call.answered')
  async handleCallAnswered(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { callId: string },
  ) {
    // Only the callee may answer, and only for a call they are actually part
    // of — a guessed callId alone is not authorization.
    const room = this.getRoomAsCallee(client, data.callId);
    if (room) {
      const connectedAt = new Date();
      let result: { affected?: number };
      try {
        result = await this.callRepository.update(
          { id: data.callId, status: 'ringing' },
          { status: 'active', connectedAt },
        );
      } catch (error) {
        this.logger.error(
          `Failed to persist answer for call ${data.callId}`,
          error instanceof Error ? error.stack : String(error),
        );
        return;
      }
      if (result.affected === 0) {
        const existing = await this.callRepository.findOne({ where: { id: data.callId } });
        if (existing?.status !== 'active') {
          this.removeRoom(room);
          return;
        }
      }
      if (room.timeout) clearTimeout(room.timeout);
      room.timeout = undefined;
      room.connectedAt = connectedAt;
      room.calleeSocketId = client.id;
      client.join(data.callId);

      if (room.callerSocketId) {
        this.server.to(room.callerSocketId).emit('call.answered', { callId: data.callId });
      }
    }
  }

  @SubscribeMessage('call.rejected')
  async handleCallRejected(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { callId: string; reason?: string },
  ) {
    const room = this.getRoomAsCallee(client, data.callId);
    if (room) {
      let result: { affected?: number };
      try {
        result = await this.callRepository.update(
          { id: data.callId, status: 'ringing' },
          {
            status: 'rejected',
            endedAt: new Date(),
            endReason: data.reason || 'rejected',
          },
        );
      } catch (error) {
        this.logger.error(
          `Failed to persist rejection for call ${data.callId}`,
          error instanceof Error ? error.stack : String(error),
        );
        return;
      }
      if (result.affected === 0) {
        this.removeRoom(room);
        return;
      }
      if (room.callerSocketId) {
        this.server.to(room.callerSocketId).emit('call.rejected', {
          callId: data.callId,
          reason: data.reason,
        });
      }
      this.removeRoom(room);
    }
  }

  @SubscribeMessage('call.ended')
  async handleCallEnded(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { callId: string },
  ) {
    // Either participant may hang up, but nobody else can end a call by
    // guessing its id.
    const room = this.getRoomAsParticipant(client, data.callId);
    if (room) {
      const endedAt = new Date();
      const duration = room.connectedAt
        ? Math.floor((endedAt.getTime() - room.connectedAt.getTime()) / 1000)
        : 0;
      let result: { affected?: number };
      try {
        result = await this.callRepository.update(
          { id: data.callId, status: In(['ringing', 'active']) },
          { status: 'ended', endedAt, duration, endReason: 'ended' },
        );
      } catch (error) {
        this.logger.error(
          `Failed to persist end of call ${data.callId}`,
          error instanceof Error ? error.stack : String(error),
        );
        return;
      }
      if (result.affected === 0) {
        this.removeRoom(room);
        return;
      }
      if (room.callerSocketId && room.callerSocketId !== client.id) {
        this.server.to(room.callerSocketId).emit('call.ended', { callId: data.callId });
      }
      if (room.calleeSocketId && room.calleeSocketId !== client.id) {
        this.server.to(room.calleeSocketId).emit('call.ended', { callId: data.callId });
      }
      this.removeRoom(room);
    }
  }

  @SubscribeMessage('sdp.offer')
  handleSdpOffer(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { callId: string; sdp: any; targetUserId: string },
  ) {
    if (!this.getRelayRoom(client, data.callId, data.targetUserId)) return;

    this.sendToUser(data.targetUserId, 'sdp.offer', {
      callId: data.callId,
      sdp: data.sdp,
      fromUserId: client.data.userId,
    });
  }

  @SubscribeMessage('sdp.answer')
  handleSdpAnswer(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { callId: string; sdp: any; targetUserId: string },
  ) {
    if (!this.getRelayRoom(client, data.callId, data.targetUserId)) return;

    this.sendToUser(data.targetUserId, 'sdp.answer', {
      callId: data.callId,
      sdp: data.sdp,
      fromUserId: client.data.userId,
    });
  }

  @SubscribeMessage('ice.candidate')
  handleIceCandidate(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { callId: string; candidate: any; targetUserId: string },
  ) {
    if (!this.getRelayRoom(client, data.callId, data.targetUserId)) return;

    this.sendToUser(data.targetUserId, 'ice.candidate', {
      callId: data.callId,
      candidate: data.candidate,
      fromUserId: client.data.userId,
    });
  }

  sendToUser(userId: string, event: string, data: any) {
    if (!this.server) return;
    const sockets = this.userSockets.get(userId);
    if (!sockets) return;

    for (const socketId of sockets) {
      this.server.to(socketId).emit(event, data);
    }
  }
}
