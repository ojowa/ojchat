import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { authenticateSocket } from '../../gateway/socket-auth';

interface CallRoom {
  callId: string;
  callerId: string;
  calleeId: string;
  callerSocketId: string;
  calleeSocketId?: string;
}

@WebSocketGateway({ cors: { origin: '*' }, namespace: '/calls' })
export class CallsGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Server;
  private readonly logger = new Logger(CallsGateway.name);
  private userSockets = new Map<string, Set<string>>(); // userId -> Set<socketId>
  private callRooms = new Map<string, CallRoom>();

  handleConnection(client: Socket) {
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
    this.logger.log(`Client connected: ${client.id} (user: ${auth.userId})`);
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

  @SubscribeMessage('call.initiated')
  handleCallInitiated(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { callId: string; calleeId: string; callType: string },
  ) {
    const callerId = client.data.userId as string | undefined;
    if (!callerId) return;

    const room: CallRoom = {
      callId: data.callId,
      callerId,
      calleeId: data.calleeId,
      callerSocketId: client.id,
    };
    this.callRooms.set(data.callId, room);

    this.sendToUser(data.calleeId, 'call.ringing', {
      callId: data.callId,
      callerId,
      callType: data.callType,
    });

    client.join(data.callId);
    this.logger.log(`Call initiated: ${data.callId} from ${callerId} to ${data.calleeId}`);
  }

  @SubscribeMessage('call.answered')
  handleCallAnswered(@ConnectedSocket() client: Socket, @MessageBody() data: { callId: string }) {
    const room = this.callRooms.get(data.callId);
    if (room) {
      room.calleeSocketId = client.id;
      client.join(data.callId);

      if (room.callerSocketId) {
        this.server.to(room.callerSocketId).emit('call.answered', { callId: data.callId });
      }
    }
  }

  @SubscribeMessage('call.rejected')
  handleCallRejected(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { callId: string; reason?: string },
  ) {
    const room = this.callRooms.get(data.callId);
    if (room) {
      if (room.callerSocketId) {
        this.server.to(room.callerSocketId).emit('call.rejected', {
          callId: data.callId,
          reason: data.reason,
        });
      }
      this.callRooms.delete(data.callId);
    }
  }

  @SubscribeMessage('call.ended')
  handleCallEnded(@ConnectedSocket() client: Socket, @MessageBody() data: { callId: string }) {
    const room = this.callRooms.get(data.callId);
    if (room) {
      if (room.callerSocketId && room.callerSocketId !== client.id) {
        this.server.to(room.callerSocketId).emit('call.ended', { callId: data.callId });
      }
      if (room.calleeSocketId && room.calleeSocketId !== client.id) {
        this.server.to(room.calleeSocketId).emit('call.ended', { callId: data.callId });
      }
      this.callRooms.delete(data.callId);
    }
  }

  @SubscribeMessage('sdp.offer')
  handleSdpOffer(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { callId: string; sdp: any; targetUserId: string },
  ) {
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
