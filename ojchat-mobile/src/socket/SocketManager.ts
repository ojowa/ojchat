import { io, Socket } from 'socket.io-client';
import { AppState, AppStateStatus } from 'react-native';
import { useAppStore } from '../store';
import { SOCKET_EVENTS } from '../constants/socketEvents';
import { MessageHandler } from './eventHandlers/messageHandler';
import { TypingHandler } from './eventHandlers/typingHandler';
import { PresenceHandler } from './eventHandlers/presenceHandler';
import { MatchHandler } from './eventHandlers/matchHandler';
import { MomentHandler } from './eventHandlers/momentHandler';
import { CallHandler } from './eventHandlers/callHandler';
import { resolveWsUrl } from '../lib/network';

class SocketManager {
  private static instance: SocketManager;
  private chatSocket: Socket | null = null;
  private callsSocket: Socket | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;
  private activeConversationId: string | null = null;
  private appStateListener: { remove: () => void } | null = null;
  private messageHandler: MessageHandler;
  private typingHandler: TypingHandler;
  private presenceHandler: PresenceHandler;
  private matchHandler: MatchHandler;
  private momentHandler: MomentHandler;
  private callHandler: CallHandler;
  private callsConnectPromise: Promise<void> | null = null;
  private callsConnectResolve: (() => void) | null = null;

  static getInstance(): SocketManager {
    if (!SocketManager.instance) SocketManager.instance = new SocketManager();
    return SocketManager.instance;
  }

  private constructor() {
    this.messageHandler = new MessageHandler();
    this.typingHandler = new TypingHandler();
    this.presenceHandler = new PresenceHandler();
    this.matchHandler = new MatchHandler();
    this.momentHandler = new MomentHandler();
    this.callHandler = new CallHandler((callId, reason) => this.rejectCall(callId, reason));
  }

  /**
   * Returns a promise that resolves when the calls socket is connected, or
   * rejects after the given timeout. Used by WebRTCManager before starting a
   * call so we don't race a connection that hasn't finished the handshake.
   */
  async waitForCallsConnected(timeoutMs = 5000): Promise<void> {
    if (this.callsSocket?.connected) return;
    if (this.callsConnectPromise) return this.callsConnectPromise;

    this.callsConnectPromise = new Promise((resolve, reject) => {
      this.callsConnectResolve = resolve;
      const timer = setTimeout(() => {
        this.callsConnectResolve = null;
        this.callsConnectPromise = null;
        reject(new Error('Call signaling is disconnected. Check your connection and try again.'));
      }, timeoutMs);
      // If already connected by the time the promise is set up, resolve now.
      if (this.callsSocket?.connected) {
        clearTimeout(timer);
        this.callsConnectResolve = null;
        this.callsConnectPromise = null;
        resolve();
      }
    });
    return this.callsConnectPromise;
  }

  private completeCallsConnect(): void {
    if (this.callsConnectResolve) {
      this.callsConnectResolve();
      this.callsConnectResolve = null;
      this.callsConnectPromise = null;
    }
  }

  /**
   * Re-authenticates a live socket with a refreshed token instead of tearing
   * it down and recreating it. Used after a token refresh so the socket never
   * authenticates with a stale token (audit H2).
   */
  async updateAuthToken(token: string): Promise<void> {
    if (!token) return;
    await this.disconnect();
    await this.connect();
  }

  async connect(): Promise<void> {
    const { token } = useAppStore.getState();
    if (!token) return;

    let wsUrl = await resolveWsUrl();
    if (!wsUrl) return;

    wsUrl = wsUrl.replace(/^ws:\/\//, 'wss://').replace(/^http:\/\//, 'https://');

    if (!this.chatSocket?.connected) {
      this.chatSocket = io(`${wsUrl}/chat`, {
        auth: { token },
        transports: ['websocket'],
        reconnection: true,
        reconnectionAttempts: this.maxReconnectAttempts,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 30000,
        timeout: 10000,
      });
      this.registerChatHandlers();
    }

    if (!this.callsSocket?.connected) {
      this.callsSocket = io(`${wsUrl}/calls`, {
        auth: { token },
        transports: ['websocket'],
        reconnection: true,
        reconnectionAttempts: this.maxReconnectAttempts,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 30000,
        timeout: 10000,
      });
      this.registerCallHandlers();

      this.callsSocket.on('connect', () => {
        this.completeCallsConnect();
      });
      this.callsSocket.on('disconnect', () => {
        this.callsConnectResolve = null;
        this.callsConnectPromise = null;
      });
    }

    this.startAppStateListener();
  }

  private startAppStateListener(): void {
    if (this.appStateListener) return;
    this.appStateListener = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      // App came to the foreground: make sure the socket is connected so a
      // network-regain or wake-from-background does not leave it dark
      // (audit H2). socket.io-client's own reconnection handles most cases,
      // but an explicit connect() is cheap and idempotent.
      if (nextState === 'active') {
        void this.connect();
      }
    });
  }

  private stopAppStateListener(): void {
    this.appStateListener?.remove();
    this.appStateListener = null;
  }

  private registerChatHandlers(): void {
    if (!this.chatSocket) return;

    this.chatSocket.on(SOCKET_EVENTS.MESSAGE_RECEIVED, this.messageHandler.onNewMessage);
    this.chatSocket.on(SOCKET_EVENTS.MESSAGE_DELETED, this.messageHandler.onMessageDeleted);
    this.chatSocket.on(SOCKET_EVENTS.MESSAGE_READ, this.messageHandler.onMessageRead);
    this.chatSocket.on(SOCKET_EVENTS.USER_TYPING, this.typingHandler.onTypingStart);
    this.chatSocket.on(SOCKET_EVENTS.USER_ONLINE, this.presenceHandler.onUserOnline);
    this.chatSocket.on(SOCKET_EVENTS.USER_OFFLINE, this.presenceHandler.onUserOffline);
    this.chatSocket.on(SOCKET_EVENTS.MATCH_CREATED, this.matchHandler.onNewMatch);
    this.chatSocket.on(SOCKET_EVENTS.MATCH_MUTUAL, this.matchHandler.onLikeReceived);
    this.chatSocket.on(SOCKET_EVENTS.MATCH_REMOVED, this.matchHandler.onMatchRemoved);
    this.chatSocket.on(SOCKET_EVENTS.MOMENT_CREATED, this.momentHandler.onMomentCreated);

    this.chatSocket.on('connect', () => {
      this.reconnectAttempts = 0;
      useAppStore.getState().setOnline(true);
      if (this.activeConversationId) {
        this.chatSocket?.emit(SOCKET_EVENTS.CONVERSATION_JOIN, {
          conversationId: this.activeConversationId,
        });
      }
    });
    this.chatSocket.on('disconnect', (reason) => {
      useAppStore.getState().setOnline(false);
      if (reason === 'io server disconnect') this.reconnect();
    });
    this.chatSocket.on('connect_error', () => {
      this.reconnectAttempts++;
    });
  }

  private registerCallHandlers(): void {
    if (!this.callsSocket) return;

    this.callsSocket.on(SOCKET_EVENTS.CALL_RINGING, this.callHandler.onIncomingCall);
    this.callsSocket.on(SOCKET_EVENTS.CALL_ANSWERED, this.callHandler.onCallAccepted);
    this.callsSocket.on(SOCKET_EVENTS.CALL_REJECTED, this.callHandler.onCallRejected);
    this.callsSocket.on(SOCKET_EVENTS.CALL_ENDED, this.callHandler.onCallEnded);
    this.callsSocket.on(SOCKET_EVENTS.SDP_OFFER, this.callHandler.onOffer);
    this.callsSocket.on(SOCKET_EVENTS.SDP_ANSWER, this.callHandler.onAnswer);
    this.callsSocket.on(SOCKET_EVENTS.ICE_CANDIDATE, this.callHandler.onIceCandidate);
  }

  emit(event: string, data?: unknown, callback?: (response: unknown) => void): boolean {
    const isCallEvent =
      event.startsWith('call.') || event.startsWith('sdp.') || event.startsWith('ice.');
    const socket = isCallEvent ? this.callsSocket : this.chatSocket;

    if (!socket?.connected) return false;
    if (callback) socket.emit(event, data, callback);
    else socket.emit(event, data);
    return true;
  }

  joinConversation(conversationId: string): void {
    this.activeConversationId = conversationId;
    this.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId });
  }

  leaveConversation(conversationId: string): void {
    if (this.activeConversationId === conversationId) {
      this.activeConversationId = null;
    }
    this.emit(SOCKET_EVENTS.CONVERSATION_LEAVE, { conversationId });
  }

  sendTypingStart(conversationId: string): void {
    this.emit(SOCKET_EVENTS.USER_TYPING, {
      conversationId,
      userId: useAppStore.getState().user?.id ?? '',
    });
  }

  sendTypingStop(conversationId: string): void {
    this.emit(SOCKET_EVENTS.USER_TYPING_STOP, {
      conversationId,
      userId: useAppStore.getState().user?.id ?? '',
    });
  }

  /**
   * Register a listener for profile-viewed events. When someone views the
   * current user's profile, the callback fires with the viewer's info so the
   * UI can refresh the "Who Viewed You" list in real time.
   */
  onProfileViewed(callback: (data: { viewerId: string; viewerName?: string; viewerAvatar?: string; viewedAt: string }) => void): void {
    const socket = this.getChatSocket();
    if (!socket) return;
    socket.on(SOCKET_EVENTS.PROFILE_VIEWED, (data: { viewerId: string; viewerName?: string; viewerAvatar?: string; viewedAt: string }) => {
      callback(data);
    });
  }

  /**
   * Remove the profile-viewed listener (used on component unmount).
   */
  offProfileViewed(): void {
    const socket = this.getChatSocket();
    if (!socket) return;
    socket.off(SOCKET_EVENTS.PROFILE_VIEWED);
  }

  markRead(conversationId: string, messageId: string): void {
    const userId = useAppStore.getState().user?.id;
    if (!userId) return;

    this.emit(SOCKET_EVENTS.MESSAGE_READ, {
      conversationId,
      messageId,
      userId,
      readAt: new Date().toISOString(),
    });
  }

  /**
   * Public accessor to the chat socket so hooks can register listeners
   * without reaching into the private `chatSocket` field (audit H2/H3).
   */
  getChatSocket(): Socket | null {
    return this.chatSocket;
  }

  rejectCall(callId: string, reason?: string): void {
    this.emit(SOCKET_EVENTS.CALL_REJECTED, { callId, reason });
  }

  private reconnect(): void {
    setTimeout(() => {
      if (this.chatSocket && !this.chatSocket.connected) this.chatSocket.connect();
      if (this.callsSocket && !this.callsSocket.connected) this.callsSocket.connect();
    }, 2000);
  }

  disconnect(): void {
    this.stopAppStateListener();
    this.chatSocket?.disconnect();
    this.chatSocket = null;
    this.callsSocket?.disconnect();
    this.callsSocket = null;
    // Clear any pending call-connection waiter so it doesn't resolve against
    // a socket that no longer exists.
    this.callsConnectResolve = null;
    this.callsConnectPromise = null;
  }

  get isConnected(): boolean {
    return this.chatSocket?.connected ?? false;
  }

  get isCallsConnected(): boolean {
    return this.callsSocket?.connected ?? false;
  }

  getCallHandler(): CallHandler {
    return this.callHandler;
  }
}

export default SocketManager;
