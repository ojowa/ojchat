import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  Conversation,
  ConversationParticipant,
  Message,
  MessageReaction,
  ReadReceipt,
  User,
  Match,
  Subscription,
  Plan,
  Block,
} from '@app/common/entities';
import { CHAT_MESSAGE_SENT_EVENT, ChatMessageSentEvent } from './chat.events';

/**
 * Strict uuid shape. Ids the mobile app generated before client-side ids
 * existed (e.g. `local-…`) do not match, so they are ignored and the server
 * keeps generating ids exactly as before (audit C3).
 */
const CLIENT_MESSAGE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class ChatService {
  constructor(
    @InjectRepository(Conversation) private convRepo: Repository<Conversation>,
    @InjectRepository(ConversationParticipant)
    private partRepo: Repository<ConversationParticipant>,
    @InjectRepository(Message) private msgRepo: Repository<Message>,
    @InjectRepository(MessageReaction) private reactionRepo: Repository<MessageReaction>,
    @InjectRepository(ReadReceipt) private readRepo: Repository<ReadReceipt>,
    @InjectRepository(User) private userRepo: Repository<User>,
    @InjectRepository(Match) private matchRepo: Repository<Match>,
    @InjectRepository(Subscription) private subRepo: Repository<Subscription>,
    @InjectRepository(Plan) private planRepo: Repository<Plan>,
    @InjectRepository(Block) private blockRepo: Repository<Block>,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async createConversation(userId: string, otherUserId: string) {
    const allParts = await this.partRepo.find({ where: { userId } });
    for (const p of allParts) {
      const other = await this.partRepo.findOne({
        where: { conversationId: p.conversationId, userId: otherUserId },
      });
      if (other) {
        const conv = await this.convRepo.findOne({ where: { id: p.conversationId } });
        if (conv) return { id: conv.id, alreadyExisted: true };
      }
    }

    const sub = await this.subRepo.findOne({
      where: { userId, status: 'active' },
      relations: ['plan'],
    });
    const isPlatinum = sub?.plan?.name === 'platinum';

    if (!isPlatinum) {
      const match = await this.matchRepo.findOne({
        where: [
          { user1Id: userId, user2Id: otherUserId, isActive: true },
          { user1Id: otherUserId, user2Id: userId, isActive: true },
        ],
      });
      if (!match) {
        throw new BadRequestException(
          'You must match with this user before messaging. Upgrade to Platinum to message anyone!',
        );
      }
    }

    const conv = this.convRepo.create({ type: 'direct' });
    const saved = await this.convRepo.save(conv);
    const p1 = this.partRepo.create({ conversationId: saved.id, userId });
    const p2 = this.partRepo.create({ conversationId: saved.id, userId: otherUserId });
    await this.partRepo.save([p1, p2]);
    return { id: saved.id, alreadyExisted: false };
  }

  async getConversations(userId: string, page = 1, limit = 20) {
    const participations = await this.partRepo.find({
      where: { userId },
      order: { lastReadAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    const convIds = participations.map((p) => p.conversationId);
    if (convIds.length === 0) return { conversations: [], meta: { page, limit, hasMore: false } };

    const fetchedConversations = await this.convRepo.findByIds(convIds);

    // A conversation whose match was removed (unmatch/block) must not come
    // back on refetch — otherwise the thread resurrects after a purge (audit H4).
    const linkedMatches = await this.matchRepo.find({ where: { conversationId: In(convIds) } });
    const hiddenConversationIds = new Set(
      linkedMatches
        .filter((match) => !match.isActive && match.conversationId)
        .map((match) => match.conversationId as string),
    );
    const conversations = fetchedConversations.filter((c) => !hiddenConversationIds.has(c.id));

    const allParticipantIds = new Set<string>();
    const convParticipantMap = new Map<string, string[]>();
    for (const p of participations) {
      allParticipantIds.add(p.userId);
    }
    const allParts = await this.partRepo.find({ where: { conversationId: In(convIds) } });
    for (const p of allParts) {
      allParticipantIds.add(p.userId);
      const list = convParticipantMap.get(p.conversationId) || [];
      list.push(p.userId);
      convParticipantMap.set(p.conversationId, list);
    }

    const users =
      allParticipantIds.size > 0
        ? await this.userRepo.find({ where: { id: In([...allParticipantIds]) } })
        : [];
    const userMap = new Map(users.map((u) => [u.id, u]));

    const lastMessageIds = conversations
      .filter((c) => c.lastMessageId)
      .map((c) => c.lastMessageId!);
    const lastMessages =
      lastMessageIds.length > 0
        ? await this.msgRepo.find({ where: { id: In(lastMessageIds) } })
        : [];
    const lastMsgMap = new Map(lastMessages.map((m) => [m.id, m]));

    const partMap = new Map(participations.map((p) => [p.conversationId, p]));

    return {
      conversations: conversations.map((c) => {
        const participantIds = convParticipantMap.get(c.id) || [];
        const participantNames: Record<string, string> = {};
        const participantAvatars: Record<string, string> = {};
        for (const pid of participantIds) {
          const user = userMap.get(pid);
          participantNames[pid] = user?.fullName || 'Unknown';
        }
        const part = partMap.get(c.id);
        const lastMsg = c.lastMessageId ? lastMsgMap.get(c.lastMessageId) : null;
        return {
          id: c.id,
          type: c.type,
          participantIds,
          participantNames,
          participantAvatars,
          lastMessage: lastMsg
            ? {
                id: lastMsg.id,
                content: lastMsg.content,
                senderId: lastMsg.senderId,
                type: lastMsg.type,
                createdAt: lastMsg.createdAt,
              }
            : null,
          unreadCount: part?.unreadCount || 0,
          createdAt: c.createdAt,
          updatedAt: c.lastMessageAt || c.createdAt,
        };
      }),
      meta: { page, limit, hasMore: participations.length === limit },
    };
  }

  async getMessages(userId: string, conversationId: string, page = 1, limit = 50) {
    const participation = await this.partRepo.findOne({ where: { conversationId, userId } });
    if (!participation) throw new BadRequestException('Not a participant');
    const messages = await this.msgRepo.find({
      where: { conversationId },
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return { messages, meta: { page, limit, hasMore: messages.length === limit } };
  }

  async sendMessage(userId: string, conversationId: string, data: any) {
    const participation = await this.partRepo.findOne({ where: { conversationId, userId } });
    if (!participation) throw new BadRequestException('Not a participant');

    // Idempotency (audit C3): a client that never saw the HTTP response
    // replays the send keyed on its own uuid. The first attempt already
    // bumped unread counts and emitted the realtime/notification events, so
    // a replay returns the stored row without repeating any of that work.
    const clientId =
      typeof data.id === 'string' && CLIENT_MESSAGE_ID_RE.test(data.id) ? data.id : undefined;
    if (clientId) {
      const existing = await this.msgRepo.findOne({ where: { id: clientId } });
      if (existing) return existing;
    }

    const message = this.msgRepo.create({
      id: clientId,
      conversationId,
      senderId: userId,
      content: data.content,
      type: data.type || 'text',
      mediaUrl: ['voice', 'audio', 'video', 'gif'].includes(data.type)
        ? data.mediaUrl || data.content
        : undefined,
      duration: data.duration || null,
    });
    let saved: Message;
    try {
      saved = await this.msgRepo.save(message);
    } catch (error: any) {
      // Two replays raced past the findOne above; the primary key turns the
      // losing insert into a unique violation and the winner's row is what
      // the caller wants.
      const uniqueViolation = error?.code === '23505' || error?.driverError?.code === '23505';
      const winner =
        clientId && uniqueViolation
          ? await this.msgRepo.findOne({ where: { id: clientId } })
          : null;
      if (!winner) throw error;
      return winner;
    }
    await this.partRepo.update(
      { conversationId, userId: { not: userId } as any },
      { unreadCount: () => '"unreadCount" + 1' },
    );

    const otherParticipants = await this.partRepo.find({
      where: { conversationId },
    });
    const recipientIds = [
      ...new Set(
        otherParticipants.map((participant) => participant.userId).filter((id) => id !== userId),
      ),
    ];
    const messageSentEvent: ChatMessageSentEvent = {
      conversationId,
      message: saved,
      recipientIds,
    };
    this.eventEmitter.emit(CHAT_MESSAGE_SENT_EVENT, messageSentEvent);

    const sender = await this.userRepo.findOne({ where: { id: userId } });

    // P1-3: never push to a participant who blocked the sender (either
    // direction) or muted this conversation. Only the FCM emission is
    // skipped — message persistence, unread bumps and the socket relay above
    // are untouched.
    const blocks =
      recipientIds.length > 0
        ? await this.blockRepo.find({
            where: [
              { blockerId: userId, blockedId: In(recipientIds) },
              { blockerId: In(recipientIds), blockedId: userId },
            ],
          })
        : [];
    const blockedUserIds = new Set(
      blocks.map((block) => (block.blockerId === userId ? block.blockedId : block.blockerId)),
    );

    for (const p of otherParticipants) {
      if (p.userId === userId) continue;
      if (p.isMuted || blockedUserIds.has(p.userId)) continue;
      this.eventEmitter.emit('notification.send', {
        userId: p.userId,
        type: 'new_message',
        title: sender?.fullName || 'New Message',
        body:
          data.type === 'text'
            ? data.content?.length > 100
              ? data.content.substring(0, 100) + '...'
              : data.content
            : `Sent a ${data.type}`,
        data: { conversationId, senderId: userId, messageId: saved.id },
      });
    }

    return saved;
  }

  async deleteMessage(userId: string, conversationId: string, messageId: string) {
    const message = await this.msgRepo.findOne({ where: { id: messageId, conversationId } });
    if (!message) throw new NotFoundException('Message not found');
    if (message.senderId !== userId) throw new BadRequestException('Not your message');
    await this.msgRepo.remove(message);
    return { deleted: true };
  }

  async reactToMessage(userId: string, conversationId: string, messageId: string, data: any) {
    const message = await this.msgRepo.findOne({ where: { id: messageId, conversationId } });
    if (!message) throw new NotFoundException('Message not found');
    const existing = await this.reactionRepo.findOne({ where: { messageId, userId } });
    if (existing) {
      await this.reactionRepo.remove(existing);
      return { reacted: false };
    }
    const reaction = this.reactionRepo.create({ messageId, userId, emoji: data.emoji });
    await this.reactionRepo.save(reaction);
    return { reacted: true, emoji: data.emoji };
  }

  async markAsRead(userId: string, conversationId: string) {
    await this.partRepo.update(
      { conversationId, userId },
      { unreadCount: 0, lastReadAt: new Date() },
    );
    return { marked: true };
  }

  async sendTyping(userId: string, conversationId: string) {
    this.eventEmitter.emit('chat.typing', { conversationId, userId });
    return { typing: true };
  }

  async getTypingUsers(conversationId: string) {
    return { typingUserIds: [] };
  }

  async markMessageAsRead(userId: string, conversationId: string, messageId: string) {
    const message = await this.msgRepo.findOne({ where: { id: messageId, conversationId } });
    if (!message) throw new NotFoundException('Message not found');
    const existing = await this.readRepo.findOne({ where: { messageId, userId } });
    if (!existing) {
      const receipt = this.readRepo.create({ messageId, userId });
      await this.readRepo.save(receipt);
    }
    await this.msgRepo.update({ id: messageId }, { status: 'read' });
    return { read: true };
  }

  async searchMessages(userId: string, query: string, conversationId?: string) {
    const myConvIds = (await this.partRepo.find({ where: { userId } })).map(
      (p) => p.conversationId,
    );
    if (myConvIds.length === 0) return { messages: [] };

    const qb = this.msgRepo
      .createQueryBuilder('m')
      .where('m.content ILIKE :query', { query: `%${query}%` })
      .andWhere('m.conversationId IN (:...convIds)', { convIds: myConvIds });
    if (conversationId) qb.andWhere('m.conversationId = :conversationId', { conversationId });
    const messages = await qb.orderBy('m.createdAt', 'DESC').take(50).getMany();
    return { messages };
  }

  async getSync(userId: string, since: number) {
    return { messages: [], conversations: [] };
  }
}
