import { CallData } from '../../types/webrtc';
import { CALL_TIMEOUT_MS } from '../../constants/webrtc';

type IncomingCallCallback = (data: CallData) => void;
type CallStateCallback = (callId: string, status: string) => void;

interface PendingIncomingCall {
  callerId: string;
  callType: 'audio' | 'video';
}

interface PendingOffer {
  sdp: RTCSessionDescriptionInit;
  fromUserId: string;
}

interface PendingOfferWaiter {
  resolve: (offer: PendingOffer) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface WebRTCManager {
  acceptCall(
    callId: string,
    offer: RTCSessionDescriptionInit,
    callType: 'audio' | 'video',
    callerId: string,
    isCallPending: () => boolean,
  ): Promise<void>;
  handleAnswer(sdp: RTCSessionDescriptionInit): Promise<void>;
  handleIceCandidate(candidate: RTCIceCandidateInit): Promise<void>;
  endCall(): Promise<void>;
}

export class CallHandler {
  private onIncomingCallCallback: IncomingCallCallback | null = null;
  private onCallStateCallback: CallStateCallback | null = null;
  private callStateListeners = new Set<CallStateCallback>();
  private pendingIncomingCalls = new Map<string, PendingIncomingCall>();
  private pendingOffers = new Map<string, PendingOffer>();
  private pendingIceCandidates = new Map<string, RTCIceCandidateInit[]>();
  private pendingOfferWaiters = new Map<string, PendingOfferWaiter>();

  constructor(
    private readonly rejectCall: (callId: string, reason: string) => void,
    private readonly loadWebRTCManager: () => Promise<WebRTCManager> = async () => {
      const { default: WebRTCManager } = await import('../../webrtc/WebRTCManager');
      return WebRTCManager.getInstance();
    },
  ) {}

  setOnIncomingCall(callback: IncomingCallCallback): void {
    this.onIncomingCallCallback = callback;
  }

  setOnCallStateChange(callback: CallStateCallback): void {
    this.onCallStateCallback = callback;
  }

  prepareIncomingCall(data: {
    callId: string;
    callerId: string;
    conversationId?: string;
    callType: 'audio' | 'video';
  }): void {
    if (this.pendingIncomingCalls.has(data.callId)) return;
    this.pendingIncomingCalls.set(data.callId, {
      callerId: data.callerId,
      callType: data.callType,
    });
    this.onIncomingCallCallback?.({
      callId: data.callId,
      callerId: data.callerId,
      conversationId: data.conversationId,
      callerName: '',
      callType: data.callType,
      status: 'ringing',
    });
  }

  subscribeCallStateChange(callback: CallStateCallback): () => void {
    this.callStateListeners.add(callback);
    return () => this.callStateListeners.delete(callback);
  }

  onIncomingCall = (data: {
    callId: string;
    callerId: string;
    conversationId?: string;
    callType: 'audio' | 'video';
  }): void => {
    this.pendingIncomingCalls.set(data.callId, {
      callerId: data.callerId,
      callType: data.callType,
    });

    if (this.onIncomingCallCallback) {
      this.onIncomingCallCallback({
        callId: data.callId,
        callerId: data.callerId,
        conversationId: data.conversationId,
        callerName: '',
        callType: data.callType,
        status: 'ringing',
      });
    }
  };

  onCallAccepted = (data: { callId: string; answeredBy: string }): void => {
    this.clearPendingCall(data.callId, 'connected');
  };

  onCallRejected = async (data: { callId: string; rejectedBy: string }): Promise<void> => {
    this.clearPendingCall(data.callId, 'rejected');
    const manager = await this.loadWebRTCManager();
    await manager.endCall();
  };

  onCallEnded = async (data: {
    callId: string;
    endedBy: string;
    reason?: string;
  }): Promise<void> => {
    this.clearPendingCall(data.callId, 'ended');
    const manager = await this.loadWebRTCManager();
    await manager.endCall();
  };

  onOffer = async (data: {
    callId: string;
    sdp: RTCSessionDescriptionInit;
    fromUserId: string;
  }): Promise<void> => {
    const incomingCall = this.pendingIncomingCalls.get(data.callId);
    if (!incomingCall || incomingCall.callerId !== data.fromUserId) return;

    const offer = { sdp: data.sdp, fromUserId: data.fromUserId };
    this.pendingOffers.set(data.callId, offer);
    const waiter = this.pendingOfferWaiters.get(data.callId);
    if (waiter) {
      clearTimeout(waiter.timeout);
      this.pendingOfferWaiters.delete(data.callId);
      waiter.resolve(offer);
    }
  };

  async acceptIncomingCall(callId: string): Promise<void> {
    const incomingCall = this.pendingIncomingCalls.get(callId);
    if (!incomingCall) {
      throw new Error('This incoming call is no longer available.');
    }

    const offer = await this.waitForOffer(callId);
    if (!this.pendingIncomingCalls.has(callId)) {
      throw new Error('This incoming call is no longer available.');
    }

    try {
      const manager = await this.loadWebRTCManager();
      await manager.acceptCall(
        callId,
        offer.sdp,
        incomingCall.callType,
        offer.fromUserId,
        () => this.pendingIncomingCalls.has(callId),
      );

      const candidates = this.pendingIceCandidates.get(callId) ?? [];
      while (candidates.length > 0) {
        const candidate = candidates.shift();
        if (candidate) await manager.handleIceCandidate(candidate);
      }
      if (!this.pendingIncomingCalls.has(callId)) {
        await manager.endCall();
        throw new Error('This incoming call is no longer available.');
      }
      this.clearPendingCall(callId, 'accepted');
    } catch (error) {
      this.rejectCall(callId, 'accept_failed');
      this.clearPendingCall(callId, 'failed');
      throw error;
    }
  }

  clearPendingCall(callId: string, status = 'ended'): void {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const notifee = require('@notifee/react-native').default;
      void notifee.cancelNotification(callId);
    } catch {
      // Native notification cancellation is unavailable in non-native/test runtimes.
    }
    this.pendingIncomingCalls.delete(callId);
    this.pendingOffers.delete(callId);
    this.pendingIceCandidates.delete(callId);

    const waiter = this.pendingOfferWaiters.get(callId);
    if (waiter) {
      clearTimeout(waiter.timeout);
      this.pendingOfferWaiters.delete(callId);
      waiter.reject(new Error('This incoming call is no longer available.'));
    }

    this.onCallStateCallback?.(callId, status);
    this.callStateListeners.forEach((callback) => callback(callId, status));
  }

  onAnswer = async (data: {
    callId: string;
    sdp: RTCSessionDescriptionInit;
    fromUserId: string;
  }): Promise<void> => {
    const manager = await this.loadWebRTCManager();
    await manager.handleAnswer(data.sdp);
  };

  onIceCandidate = async (data: {
    callId: string;
    candidate: RTCIceCandidateInit;
    fromUserId: string;
  }): Promise<void> => {
    const incomingCall = this.pendingIncomingCalls.get(data.callId);
    if (incomingCall) {
      if (incomingCall.callerId !== data.fromUserId) return;
      const candidates = this.pendingIceCandidates.get(data.callId) ?? [];
      candidates.push(data.candidate);
      this.pendingIceCandidates.set(data.callId, candidates);
      return;
    }

    const manager = await this.loadWebRTCManager();
    await manager.handleIceCandidate(data.candidate);
  };

  private waitForOffer(callId: string): Promise<PendingOffer> {
    const offer = this.pendingOffers.get(callId);
    if (offer) return Promise.resolve(offer);

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.rejectCall(callId, 'timeout');
        this.clearPendingCall(callId, 'timeout');
      }, CALL_TIMEOUT_MS);
      this.pendingOfferWaiters.set(callId, { resolve, reject, timeout });
    });
  }
}
