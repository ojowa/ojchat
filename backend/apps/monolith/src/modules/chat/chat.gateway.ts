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
import { OnEvent } from '@nestjs/event-emitter';
import { Server, Socket } from 'socket.io';
import { authenticateSocket } from '../../gateway/socket-auth';

@WebSocketGateway({ cors: { origin: '*' }, namespace: '/chat' })
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Server;
  private readonly logger = new Logger(ChatGateway.name);
  private userSockets = new Map<string, Set<string>>(); // userId -> Set<socketId>
  private conversationRooms = new Map<string, Set<string>>(); // conversationId -> Set<socketId>

  handleConnection(client: Socket) {
    // Identity comes from a verified JWT only. The old `handshake.query.userId`
    // fallback let any anonymous client register as any user — the websocket
    // equivalent of the x-user-id spoofing hole on the HTTP path.
    const auth = authenticateSocket(client);
    if (!auth.ok) {
      this.logger.warn(`Rejecting chat connection ${client.id}: ${auth.reason}`);
      client.disconnect();
      return;
    }

    const userId = auth.userId;
    const sockets = this.userSockets.get(userId) ?? new Set<string>();
    sockets.add(client.id);
    this.userSockets.set(userId, sockets);
    client.data.userId = userId;
    this.logger.log(`Chat client connected: ${client.id} (user: ${userId})`);
  }

  handleDisconnect(client: Socket) {
    const userId = client.data.userId as string;
    if (userId) {
      const sockets = this.userSockets.get(userId);
      if (sockets) {
        sockets.delete(client.id);
        if (sockets.size === 0) {
          this.userSockets.delete(userId);
        }
      }
      // Leave all conversation rooms
      for (const [convId, socketIds] of this.conversationRooms.entries()) {
        socketIds.delete(client.id);
        if (socketIds.size === 0) {
          this.conversationRooms.delete(convId);
        }
      }
      this.logger.log(`Chat client disconnected: ${client.id} (user: ${userId})`);
    }
  }

  @SubscribeMessage('message.sent')
  handleMessageSent(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: {
      conversationId: string;
      messageId: string;
      senderId: string;
      recipientId: string;
      content: string;
      type: string;
    },
  ) {
    const userId = client.data.userId as string;
    if (!userId || userId !== data.senderId) return;

    const payload = {
      conversationId: data.conversationId,
      messageId: data.messageId,
      senderId: data.senderId,
      content: data.content,
      type: data.type,
      createdAt: new Date().toISOString(),
    };
    const emittedSocketIds = new Set<string>();

    const room = this.conversationRooms.get(data.conversationId);
    if (room) {
      for (const socketId of room) {
        if (socketId !== client.id) {
          emittedSocketIds.add(socketId);
          this.server.to(socketId).emit('message.received', payload);
        }
      }
    }

    // Notify every socket belonging to the recipient if online.
    const recipientSockets = this.userSockets.get(data.recipientId);
    if (recipientSockets) {
      for (const socketId of recipientSockets) {
        if (!emittedSocketIds.has(socketId)) {
          this.server.to(socketId).emit('message.received', payload);
        }
      }
    }

    this.logger.log(`Message sent: ${data.messageId} in ${data.conversationId}`);
  }

  @SubscribeMessage('typing.start')
  handleTypingStart(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { conversationId: string; userId: string },
  ) {
    const userId = client.data.userId as string;
    if (!userId || userId !== data.userId) return;

    const room = this.conversationRooms.get(data.conversationId);
    if (room) {
      for (const socketId of room) {
        if (socketId !== client.id) {
          this.server.to(socketId).emit('user.typing', {
            conversationId: data.conversationId,
            userId: data.userId,
          });
        }
      }
    }
  }

  @SubscribeMessage('typing.stop')
  handleTypingStop(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { conversationId: string; userId: string },
  ) {
    const userId = client.data.userId as string;
    if (!userId || userId !== data.userId) return;

    const room = this.conversationRooms.get(data.conversationId);
    if (room) {
      for (const socketId of room) {
        if (socketId !== client.id) {
          this.server.to(socketId).emit('user.typing.stop', {
            conversationId: data.conversationId,
            userId: data.userId,
          });
        }
      }
    }
  }

  @SubscribeMessage('message.read')
  handleMessageRead(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { conversationId: string; messageId: string; userId: string },
  ) {
    const userId = client.data.userId as string;
    if (!userId || userId !== data.userId) return;

    const room = this.conversationRooms.get(data.conversationId);
    if (room) {
      for (const socketId of room) {
        this.server.to(socketId).emit('message.read', {
          conversationId: data.conversationId,
          messageId: data.messageId,
          userId: data.userId,
          readAt: new Date().toISOString(),
        });
      }
    }
  }

  @SubscribeMessage('conversation.join')
  handleConversationJoin(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { conversationId: string },
  ) {
    const userId = client.data.userId as string;
    if (!userId) return;

    let sockets = this.conversationRooms.get(data.conversationId);
    if (!sockets) {
      sockets = new Set();
      this.conversationRooms.set(data.conversationId, sockets);
    }
    sockets.add(client.id);
    client.join(data.conversationId);

    // Notify others in conversation that user is online
    for (const socketId of sockets) {
      if (socketId !== client.id) {
        this.server.to(socketId).emit('user.online', {
          conversationId: data.conversationId,
          userId,
        });
      }
    }

    this.logger.log(`User ${userId} joined conversation ${data.conversationId}`);
  }

  @SubscribeMessage('conversation.leave')
  handleConversationLeave(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { conversationId: string },
  ) {
    const userId = client.data.userId as string;
    const sockets = this.conversationRooms.get(data.conversationId);
    if (sockets) {
      sockets.delete(client.id);
      if (sockets.size === 0) {
        this.conversationRooms.delete(data.conversationId);
      }
    }
    client.leave(data.conversationId);

    this.logger.log(`User ${userId} left conversation ${data.conversationId}`);
  }

  sendToUser(userId: string, event: string, data: any) {
    if (!this.server) return;
    const sockets = this.userSockets.get(userId);
    if (!sockets) return;

    for (const socketId of sockets) {
      this.server.to(socketId).emit(event, data);
    }
  }

  @OnEvent('profile.viewed')
  handleProfileViewed(data: { viewerId: string; viewerName?: string; viewerAvatar?: string; profileId: string; viewedAt: string }) {
    this.logger.log(`Profile viewed: ${data.viewerId} viewed ${data.profileId}`);
    this.sendToUser(data.profileId, 'profile.viewed', {
      viewerId: data.viewerId,
      viewerName: data.viewerName,
      viewerAvatar: data.viewerAvatar,
      viewedAt: data.viewedAt,
    });
  }

  sendToConversation(conversationId: string, event: string, data: any) {
    const sockets = this.conversationRooms.get(conversationId);
    if (sockets) {
      for (const socketId of sockets) {
        this.server.to(socketId).emit(event, data);
      }
    }
  }
}
