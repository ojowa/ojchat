import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CallSession } from '@app/common/entities';
import { CallsGateway, CALL_RING_TIMEOUT_MS } from './calls.gateway';

@Injectable()
export class CallsService {
  constructor(
    @InjectRepository(CallSession) private callRepo: Repository<CallSession>,
    private readonly eventEmitter: EventEmitter2,
    private readonly gateway: CallsGateway,
  ) {}

  async startCall(callerId: string, data: any) {
    // P1-4: a call that is already ringing or active between the same pair
    // has already pushed an `incoming_call` — the socket gateway's
    // `call.initiated` path (the mobile app's only start flow) emits the
    // push itself and dedupes by callId, and an earlier REST start for the
    // same pair pushed too. Suppress the second push; mirroring the
    // gateway's dedupe, a stale ringing row (outside the ring window) no
    // longer counts. The check runs before the insert so the row we are
    // about to create can never match itself.
    const inFlight = await this.callRepo.findOne({
      where: [
        { callerId, calleeId: data.recipientId, status: In(['ringing', 'active']) },
        { callerId: data.recipientId, calleeId: callerId, status: In(['ringing', 'active']) },
      ],
      order: { startedAt: 'DESC' },
    });
    const suppressPush =
      !!inFlight &&
      (inFlight.status === 'active' ||
        new Date(inFlight.startedAt).getTime() + CALL_RING_TIMEOUT_MS > Date.now());

    const call = this.callRepo.create({
      callerId,
      calleeId: data.recipientId,
      callType: data.callType || 'voice',
      status: 'ringing',
      conversationId: data.conversationId,
    });
    const saved = await this.callRepo.save(call);
    this.eventEmitter.emit('call.started', {
      callId: saved.id,
      callerId,
      recipientId: data.recipientId,
      callType: data.callType,
      conversationId: data.conversationId,
    });
    if (!suppressPush) {
      this.eventEmitter.emit('notification.send', {
        userId: data.recipientId,
        type: 'incoming_call',
        title: 'Incoming Call',
        body: `${data.callType === 'video' ? 'Video' : 'Voice'} call`,
        data: {
          callId: saved.id,
          callerId,
          callType: data.callType,
          conversationId: data.conversationId,
        },
      });
    }
    return saved;
  }

  async answerCall(callId: string, userId: string) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');
    if (call.calleeId !== userId) throw new BadRequestException('Not the recipient');
    await this.callRepo.update(callId, { status: 'active', connectedAt: new Date() });
    this.eventEmitter.emit('call.answered', { callId, userId });
    return { callId, status: 'active' };
  }

  async rejectCall(callId: string, userId: string, reason?: string) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');
    await this.callRepo.update(callId, {
      status: 'rejected',
      endedAt: new Date(),
      endReason: reason || 'rejected',
    });
    this.eventEmitter.emit('call.rejected', { callId, userId, reason });
    return { callId, status: 'rejected' };
  }

  async endCall(callId: string, userId: string, reason?: string) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');
    const duration = call.connectedAt
      ? Math.floor((Date.now() - call.connectedAt.getTime()) / 1000)
      : 0;
    await this.callRepo.update(callId, {
      status: 'ended',
      endedAt: new Date(),
      duration,
      endReason: reason || 'ended',
    });
    this.eventEmitter.emit('call.ended', { callId, userId, duration, reason });
    return { callId, status: 'ended', duration };
  }

  async getPairHistory(userId: string, otherUserId: string) {
    const calls = await this.callRepo
      .createQueryBuilder('c')
      .where(
        '(c.callerId = :userId AND c.calleeId = :otherUserId) OR (c.callerId = :otherUserId AND c.calleeId = :userId)',
        { userId, otherUserId },
      )
      .orderBy('c.startedAt', 'ASC')
      .getMany();
    return calls;
  }

  async getHistory(userId: string, page = 1, limit = 20, callType?: string, direction?: string) {
    const qb = this.callRepo
      .createQueryBuilder('c')
      .where('(c.callerId = :userId OR c.calleeId = :userId)', { userId });
    if (callType) qb.andWhere('c.callType = :callType', { callType });
    if (direction === 'outgoing') qb.andWhere('c.callerId = :userId', { userId });
    if (direction === 'incoming') qb.andWhere('c.calleeId = :userId', { userId });
    const calls = await qb
      .orderBy('c.startedAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getMany();
    return { calls, meta: { page, limit, hasMore: calls.length === limit } };
  }
}
