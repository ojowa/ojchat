import { RTCPeerConnection, mediaDevices, MediaStream } from './bindings';
import * as Crypto from '../services/crypto/aesCrypto';
import { SOCKET_EVENTS } from '../constants/socketEvents';
import SocketManager from '../socket/SocketManager';
import { requestCameraPermission, requestMicrophonePermission } from '../utils/permissions';
import {
  WEBRTC_CONFIG,
  CALL_QUALITY,
  CALL_TIMEOUT_MS,
  CALL_QUALITY_CHECK_INTERVAL_MS,
} from '../constants/webrtc';
import { CallState, CallQualityStats } from '../types/webrtc';

class WebRTCManager {
  private static instance: WebRTCManager;
  private state: CallState | null = null;
  private qualityInterval: ReturnType<typeof setInterval> | null = null;
  private onQualityUpdate: ((stats: CallQualityStats) => void) | null = null;
  private onStateChange: ((state: CallState | null) => void) | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;
  private callTimeout: ReturnType<typeof setTimeout> | null = null;

  static getInstance(): WebRTCManager {
    if (!WebRTCManager.instance) WebRTCManager.instance = new WebRTCManager();
    return WebRTCManager.instance;
  }

  /**
   * Wait for the calls signaling socket to be connected before starting a call.
   * socket.io-client can report `connected: true` briefly during handshake, so
   * we wait for the actual `connect` event to avoid racing a connection whose
   * ack the server would never see.
   */
  private async waitForCallsConnected(timeoutMs = 5000): Promise<void> {
    await SocketManager.getInstance().waitForCallsConnected(timeoutMs);
  }

  async startCall(
    peerId: string,
    type: 'audio' | 'video',
    conversationId?: string,
  ): Promise<void> {
    try {
      await this.waitForCallsConnected();

      const socketManager = SocketManager.getInstance();
      console.debug('[WebRTCManager] startCall', { peerId, type, conversationId, isCallsConnected: socketManager.isCallsConnected });

      const callId = await this.generateCallId();

      // Open the camera/microphone FIRST so the user sees their own video
      // immediately while the call invitation is being sent.
      const localStream = await this.fetchLocalStream(type);
      const peerConnection = this.createPeerConnection();

      localStream.getTracks().forEach((track) => peerConnection.addTrack(track, localStream));

      // Publish the local stream to the UI before the server ack so the
      // camera preview appears right away (not after a 30 s timeout).
      this.state = {
        callId,
        peerId,
        isInitiator: true,
        localStream,
        remoteStream: null,
        peerConnection,
        state: 'connecting',
        type,
        startedAt: Date.now(),
        isMuted: false,
        isVideoEnabled: type === 'video',
        isSpeakerEnabled: true,
      };
      this.notifyStateChange();

      // Now wait for the server to acknowledge the invitation.
      await this.initiateCall(callId, peerId, type, conversationId);

      const offer = await peerConnection.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: type === 'video',
      });
      await peerConnection.setLocalDescription(offer);

      socketManager.emit(SOCKET_EVENTS.CALL_INITIATED, {
        callId,
        calleeId: peerId,
        callType: type,
        conversationId,
      });

      socketManager.emit(SOCKET_EVENTS.SDP_OFFER, {
        callId,
        sdp: offer,
        targetUserId: peerId,
      });

      this.startQualityMonitoring();
      this.startCallTimeout(callId);
    } catch (error: any) {
      console.error('Failed to start call:', error.message);
      this.notifyStateChange();
      throw error;
    }
  }

  async acceptCall(
    callId: string,
    offer: any,
    callType: 'audio' | 'video' = 'video',
    callerId: string = '',
    isCallPending?: () => boolean,
  ): Promise<void> {
    let localStream: MediaStream | null = null;
    let peerConnection: RTCPeerConnection | null = null;

    try {
      const stream = await this.fetchLocalStream(callType);
      localStream = stream;
      const connection = this.createPeerConnection();
      peerConnection = connection;

      stream.getTracks().forEach((track) => connection.addTrack(track, stream));
      await connection.setRemoteDescription(new RTCSessionDescription(offer));
      const answer = await connection.createAnswer();
      await connection.setLocalDescription(answer);
      if (isCallPending && !isCallPending()) {
        throw new Error('This incoming call is no longer available.');
      }

      this.state = {
        callId,
        peerId: callerId,
        isInitiator: false,
        localStream,
        remoteStream: null,
        peerConnection: connection,
        state: 'connected',
        type: callType,
        startedAt: Date.now(),
        connectedAt: Date.now(),
        isMuted: false,
        isVideoEnabled: callType === 'video',
        isSpeakerEnabled: true,
      };

      this.notifyStateChange();
      this.reconnectAttempts = 0;
      this.stopCallTimeout();

      SocketManager.getInstance().emit(SOCKET_EVENTS.SDP_ANSWER, {
        callId,
        sdp: answer,
        targetUserId: callerId,
      });

      SocketManager.getInstance().emit(SOCKET_EVENTS.CALL_ANSWERED, { callId });
      this.startQualityMonitoring();
    } catch (error) {
      peerConnection?.close();
      localStream?.getTracks().forEach((track) => track.stop());
      if (this.state?.callId === callId) {
        this.state = null;
        this.notifyStateChange();
      }
      throw error;
    }
  }

  async handleAnswer(sdp: RTCSessionDescriptionInit): Promise<void> {
    if (!this.state?.peerConnection) return;
    await this.state.peerConnection.setRemoteDescription(new RTCSessionDescription(sdp));
    if (this.state) {
      this.state.state = 'connected';
      this.state.connectedAt = Date.now();
      this.stopCallTimeout();
      this.notifyStateChange();
    }
  }

  async handleIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!this.state?.peerConnection) return;
    try {
      await this.state.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (e) {
      console.error('Failed to add ICE candidate:', e);
    }
  }

  private createPeerConnection(): RTCPeerConnection {
    try {
      const pc = new RTCPeerConnection(WEBRTC_CONFIG as any);

      (pc as any).onicecandidate = (event: any) => {
        if (event.candidate && this.state?.peerId) {
          SocketManager.getInstance().emit(SOCKET_EVENTS.ICE_CANDIDATE, {
            callId: this.state?.callId,
            candidate: event.candidate,
            targetUserId: this.state.peerId,
          });
        }
      };

      (pc as any).ontrack = (event: any) => {
        if (this.state && event.streams?.[0]) {
          this.state.remoteStream = event.streams[0];
          this.notifyStateChange();
        }
      };

      (pc as any).oniceconnectionstatechange = () => {
        const iceState = pc.iceConnectionState;
        if (iceState === 'connected' || iceState === 'completed') {
          this.reconnectAttempts = 0;
          this.stopCallTimeout();
          if (this.state && this.state.state !== 'connected') {
            this.state.state = 'connected';
            this.state.connectedAt = Date.now();
            this.notifyStateChange();
          }
        } else if (iceState === 'failed') {
          this.handleConnectionFailure();
        } else if (iceState === 'disconnected') {
          if (this.state) {
            this.state.state = 'reconnecting';
            this.notifyStateChange();
          }
          this.attemptReconnect();
        }
      };

      return pc;
    } catch (error: any) {
      console.error('Failed to create PeerConnection:', error.message);
      throw new Error(`Failed to initialize PeerConnection: ${error.message}`);
    }
  }

  private initiateCall(
    callId: string,
    peerId: string,
    type: 'audio' | 'video',
    conversationId?: string,
  ): Promise<void> {
    const MAX_RETRIES = 2;
    const RETRY_DELAY_MS = 1000;

    const attempt = (retryCount: number): Promise<void> =>
      new Promise((resolve, reject) => {
        let settled = false;
        const timeout = setTimeout(() => {
          if (settled) return;
          settled = true;
          console.debug('[WebRTCManager] initiateCall timeout', { callId, retryCount });
          if (retryCount < MAX_RETRIES) {
            // Retry: the server may have missed the first attempt.
            setTimeout(() => {
              attempt(retryCount + 1).then(resolve).catch(reject);
            }, RETRY_DELAY_MS);
            return;
          }
          reject(new Error('The call server did not acknowledge the invitation.'));
        }, CALL_TIMEOUT_MS);

        const socketManager = SocketManager.getInstance();
        console.debug('[WebRTCManager] initiateCall emit', {
          callId,
          retryCount,
          isCallsConnected: socketManager.isCallsConnected,
        });

        const sent = socketManager.emit(
          SOCKET_EVENTS.CALL_INITIATED,
          {
            callId,
            calleeId: peerId,
            callType: type,
            conversationId,
          },
          (response) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            const acknowledgement = response as { ok?: boolean; callId?: string } | undefined;
            if (!acknowledgement?.ok || acknowledgement.callId !== callId) {
              reject(new Error('The call server rejected the invitation.'));
              return;
            }
            console.debug('[WebRTCManager] initiateCall ack received', { callId });
            resolve();
          },
        );

        if (!sent) {
          settled = true;
          clearTimeout(timeout);
          if (retryCount < MAX_RETRIES) {
            setTimeout(() => {
              attempt(retryCount + 1).then(resolve).catch(reject);
            }, RETRY_DELAY_MS);
            return;
          }
          reject(new Error('Call signaling is disconnected. Check your connection and try again.'));
        }
      });

    return attempt(0);
  }

  private startCallTimeout(callId: string): void {
    this.stopCallTimeout();
    this.callTimeout = setTimeout(() => {
      if (this.state?.callId !== callId) return;
      if (this.state.state === 'connected') return;
      void this.endCall();
    }, CALL_TIMEOUT_MS);
  }

  private stopCallTimeout(): void {
    if (this.callTimeout) {
      clearTimeout(this.callTimeout);
      this.callTimeout = null;
    }
  }

  private async fetchLocalStream(type: 'audio' | 'video'): Promise<MediaStream> {
    // Request runtime permissions before opening the camera/microphone.
    // On Android 6+ getUserMedia fails silently without these.
    const micGranted = await requestMicrophonePermission();
    if (!micGranted) {
      throw new Error('Microphone permission is required for calls.');
    }
    if (type === 'video') {
      const camGranted = await requestCameraPermission();
      if (!camGranted) {
        throw new Error('Camera permission is required for video calls.');
      }
    }

    const constraints: any = {
      audio: CALL_QUALITY.AUDIO,
      video: type === 'video' ? { facingMode: 'user', ...CALL_QUALITY.VIDEO } : false,
    };
    return await mediaDevices.getUserMedia(constraints);
  }

  private async handleConnectionFailure(): Promise<void> {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      await this.endCall();
      return;
    }
    this.attemptReconnect();
  }

  private async attemptReconnect(): Promise<void> {
    if (!this.state?.peerConnection || this.reconnectAttempts >= this.maxReconnectAttempts) return;

    this.reconnectAttempts++;
    try {
      this.state.peerConnection.restartIce();
    } catch (e) {
      console.error('ICE restart failed:', e);
    }
  }

  private startQualityMonitoring(): void {
    this.stopQualityMonitoring();
    this.qualityInterval = setInterval(async () => {
      if (!this.state?.peerConnection) return;
      try {
        const stats = await this.state.peerConnection.getStats();
        const quality = this.parseStats(stats);
        if (quality && this.onQualityUpdate) {
          this.onQualityUpdate(quality);
        }
      } catch (e) {
        // Stats not available
      }
    }, CALL_QUALITY_CHECK_INTERVAL_MS);
  }

  private parseStats(stats: any): CallQualityStats | null {
    let bitrate = 0;
    let packetLoss = 0;
    let latency = 0;
    let jitter = 0;

    stats.forEach((report: any) => {
      if (report.type === 'inbound-rtp' && report.kind === 'video') {
        bitrate = report.bytesReceived ? (report.bytesReceived * 8) / 5 : 0;
        packetLoss =
          report.packetsLost && report.packetsReceived
            ? report.packetsLost / report.packetsReceived
            : 0;
        jitter = report.jitter || 0;
      }
      if (report.type === 'candidate-pair' && report.state === 'succeeded') {
        latency = report.currentRoundTripTime ? report.currentRoundTripTime * 1000 : 0;
      }
    });

    return { bitrate, packetLoss, latency, jitter };
  }

  private stopQualityMonitoring(): void {
    if (this.qualityInterval) {
      clearInterval(this.qualityInterval);
      this.qualityInterval = null;
    }
  }

  private notifyStateChange(): void {
    if (this.onStateChange) {
      this.onStateChange(this.state ? { ...this.state } : null);
    }
  }

  async toggleMute(): Promise<boolean> {
    if (!this.state?.localStream) return false;
    const audioTrack = this.state.localStream.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.enabled = !audioTrack.enabled;
      this.state.isMuted = !audioTrack.enabled;
      this.notifyStateChange();
      return this.state.isMuted;
    }
    return false;
  }

  async toggleVideo(): Promise<boolean> {
    if (!this.state?.localStream) return false;
    const videoTrack = this.state.localStream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.enabled = !videoTrack.enabled;
      this.state.isVideoEnabled = videoTrack.enabled;
      this.notifyStateChange();
      return !videoTrack.enabled;
    }
    return false;
  }

  async switchCamera(): Promise<void> {
    if (!this.state?.localStream) return;
    const videoTrack = this.state.localStream.getVideoTracks()[0];
    if (videoTrack) {
      try {
        await (videoTrack as any)._switchCamera();
      } catch {
        const settings = videoTrack.getSettings();
        const currentFacing = (settings as any).facingMode || 'user';
        const newFacing = currentFacing === 'user' ? 'environment' : 'user';
        try {
          const newStream = await mediaDevices.getUserMedia({
            audio: false,
            video: {
              facingMode: newFacing,
              width: CALL_QUALITY.VIDEO.width,
              height: CALL_QUALITY.VIDEO.height,
            },
          });
          const newVideoTrack = newStream.getVideoTracks()[0];
          if (this.state?.peerConnection && newVideoTrack) {
            const sender = this.state.peerConnection
              .getSenders()
              .find((s: any) => s.track?.kind === 'video');
            if (sender) await sender.replaceTrack(newVideoTrack);
            videoTrack.stop();
            this.state.localStream.removeTrack(videoTrack);
            this.state.localStream.addTrack(newVideoTrack);
            this.notifyStateChange();
          }
        } catch (fallbackErr) {
          console.error('Failed to switch camera:', fallbackErr);
        }
      }
    }
  }

  async toggleSpeaker(): Promise<boolean> {
    if (!this.state) return false;
    this.state.isSpeakerEnabled = !this.state.isSpeakerEnabled;
    this.notifyStateChange();
    return this.state.isSpeakerEnabled;
  }

  async endCall(): Promise<void> {
    this.stopCallTimeout();
    this.stopQualityMonitoring();
    if (this.state?.peerConnection) {
      this.state.peerConnection.close();
    }
    this.state?.localStream?.getTracks().forEach((track: any) => track.stop());

    if (this.state?.callId) {
      SocketManager.getInstance().emit(SOCKET_EVENTS.CALL_ENDED, { callId: this.state.callId });
    }

    this.state = null;
    this.reconnectAttempts = 0;
    this.notifyStateChange();
  }

  setActiveCallPeerId(peerId: string): void {
    if (this.state) {
      this.state.peerId = peerId;
    }
  }

  onStateChangeHandler(handler: (state: CallState | null) => void): () => void {
    this.onStateChange = handler;
    return () => {
      this.onStateChange = null;
    };
  }

  onQualityUpdateHandler(handler: (stats: CallQualityStats) => void): () => void {
    this.onQualityUpdate = handler;
    return () => {
      this.onQualityUpdate = null;
    };
  }

  getActiveLocalStream(): MediaStream | null {
    return this.state?.localStream ?? null;
  }
  getRemoteStream(): MediaStream | null {
    return this.state?.remoteStream ?? null;
  }
  getCallState(): CallState | null {
    return this.state ? { ...this.state } : null;
  }

  private async generateCallId(): Promise<string> {
    const array = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(array);
    } else {
      for (let i = 0; i < array.length; i += 1) {
        array[i] = Math.floor(Math.random() * 256);
      }
    }
    const randomHex = Array.from(array)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return `call_${Date.now()}_${randomHex}`;
  }
}

export default WebRTCManager;
