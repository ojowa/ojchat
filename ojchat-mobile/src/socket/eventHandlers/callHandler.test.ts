import { CallHandler } from './callHandler';

const mockAcceptCall = jest.fn();
const mockEndCall = jest.fn();
const mockHandleAnswer = jest.fn();
const mockHandleIceCandidate = jest.fn();
const mockRejectCall = jest.fn();

function createCallHandler() {
  return new CallHandler(mockRejectCall, async () => ({
    acceptCall: mockAcceptCall,
    endCall: mockEndCall,
    handleAnswer: mockHandleAnswer,
    handleIceCandidate: mockHandleIceCandidate,
  }));
}

describe('CallHandler incoming calls', () => {
  beforeEach(() => {
    mockAcceptCall.mockReset().mockResolvedValue(undefined);
    mockEndCall.mockReset().mockResolvedValue(undefined);
    mockHandleAnswer.mockReset().mockResolvedValue(undefined);
    mockHandleIceCandidate.mockReset().mockResolvedValue(undefined);
    mockRejectCall.mockReset();
  });

  it('stores the offer without answering until the recipient accepts', async () => {
    const handler = createCallHandler();
    const offer = { type: 'offer', sdp: 'voice-offer' } as RTCSessionDescriptionInit;
    let callPendingDuringAcceptance = false;
    mockAcceptCall.mockImplementationOnce(async (_callId, _offer, _type, _callerId, isPending) => {
      callPendingDuringAcceptance = isPending();
    });

    handler.onIncomingCall({
      callId: 'call-1',
      callerId: 'caller-1',
      callType: 'audio',
    });
    await handler.onOffer({ callId: 'call-1', sdp: offer, fromUserId: 'caller-1' });

    expect(mockAcceptCall).not.toHaveBeenCalled();

    await handler.acceptIncomingCall('call-1');

    expect(mockAcceptCall).toHaveBeenCalledWith(
      'call-1',
      offer,
      'audio',
      'caller-1',
      expect.any(Function),
    );
    expect(callPendingDuringAcceptance).toBe(true);
  });

  it('waits for the offer and buffers ICE candidates until acceptance', async () => {
    const handler = createCallHandler();
    const offer = { type: 'offer', sdp: 'video-offer' } as RTCSessionDescriptionInit;
    const candidate = { candidate: 'candidate-1' } as RTCIceCandidateInit;

    handler.onIncomingCall({
      callId: 'call-2',
      callerId: 'caller-2',
      callType: 'video',
    });
    const acceptance = handler.acceptIncomingCall('call-2');
    await handler.onIceCandidate({
      callId: 'call-2',
      candidate,
      fromUserId: 'caller-2',
    });
    await handler.onOffer({ callId: 'call-2', sdp: offer, fromUserId: 'caller-2' });
    await acceptance;

    expect(mockAcceptCall).toHaveBeenCalledWith(
      'call-2',
      offer,
      'video',
      'caller-2',
      expect.any(Function),
    );
    expect(mockHandleIceCandidate).toHaveBeenCalledWith(candidate);
  });

  it('ignores offers from a different caller and clears offers on terminal state', async () => {
    const handler = createCallHandler();
    const offer = { type: 'offer', sdp: 'offer' } as RTCSessionDescriptionInit;

    handler.onIncomingCall({
      callId: 'call-3',
      callerId: 'caller-3',
      callType: 'audio',
    });
    await handler.onOffer({ callId: 'call-3', sdp: offer, fromUserId: 'other-user' });
    const acceptance = handler.acceptIncomingCall('call-3');
    handler.clearPendingCall('call-3', 'ended');

    await expect(acceptance).rejects.toThrow('no longer available');
    await handler.onOffer({ callId: 'call-3', sdp: offer, fromUserId: 'caller-3' });
    expect(mockAcceptCall).not.toHaveBeenCalled();
  });

  it('notifies the caller and clears pending state when acceptance setup fails', async () => {
    const handler = createCallHandler();
    const offer = { type: 'offer', sdp: 'offer' } as RTCSessionDescriptionInit;
    mockAcceptCall.mockRejectedValueOnce(new Error('Microphone permission denied'));

    handler.onIncomingCall({
      callId: 'call-4',
      callerId: 'caller-4',
      callType: 'audio',
    });
    await handler.onOffer({ callId: 'call-4', sdp: offer, fromUserId: 'caller-4' });

    await expect(handler.acceptIncomingCall('call-4')).rejects.toThrow(
      'Microphone permission denied',
    );
    expect(mockRejectCall).toHaveBeenCalledWith('call-4', 'accept_failed');
    await expect(handler.acceptIncomingCall('call-4')).rejects.toThrow('no longer available');
  });

  it('clears pending offers when the call ends', async () => {
    const handler = createCallHandler();
    const offer = { type: 'offer', sdp: 'offer' } as RTCSessionDescriptionInit;

    handler.onIncomingCall({
      callId: 'call-5',
      callerId: 'caller-5',
      callType: 'video',
    });
    await handler.onOffer({ callId: 'call-5', sdp: offer, fromUserId: 'caller-5' });
    await handler.onCallEnded({ callId: 'call-5', endedBy: 'caller-5' });

    await expect(handler.acceptIncomingCall('call-5')).rejects.toThrow('no longer available');
    expect(mockEndCall).toHaveBeenCalledTimes(1);
    await handler.onOffer({ callId: 'call-5', sdp: offer, fromUserId: 'caller-5' });
    expect(mockAcceptCall).not.toHaveBeenCalled();
  });

  it('does not complete acceptance if the call ends during media setup', async () => {
    const handler = createCallHandler();
    const offer = { type: 'offer', sdp: 'offer' } as RTCSessionDescriptionInit;
    mockAcceptCall.mockImplementationOnce(
      async (_callId, _offer, _type, _callerId, isCallPending) => {
        expect(isCallPending()).toBe(true);
        handler.clearPendingCall('call-6', 'ended');
      },
    );

    handler.onIncomingCall({
      callId: 'call-6',
      callerId: 'caller-6',
      callType: 'audio',
    });
    await handler.onOffer({ callId: 'call-6', sdp: offer, fromUserId: 'caller-6' });

    await expect(handler.acceptIncomingCall('call-6')).rejects.toThrow('no longer available');
    expect(mockEndCall).toHaveBeenCalledTimes(1);
    expect(mockRejectCall).toHaveBeenCalledWith('call-6', 'accept_failed');
  });
});
