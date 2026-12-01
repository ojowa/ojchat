import NetInfo, { NetInfoState } from '@react-native-community/netinfo';

type ConnectivityListener = (connected: boolean) => void;

export class NetworkManager {
  private static connected = false;
  private static connectionType = 'unknown';
  private static details: NetInfoState['details'] = null;
  private static listeners: ConnectivityListener[] = [];
  private static initialized = false;
  private static netInfoUnsubscribe: (() => void) | null = null;

  static init(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.netInfoUnsubscribe = NetInfo.addEventListener((state: NetInfoState) => {
      const wasConnected = this.connected;
      this.connected = !!(state.isConnected && state.isInternetReachable);
      this.connectionType = state.type;
      this.details = state.details;

      if (!wasConnected && this.connected) {
        import('./SyncEngine').then(({ SyncEngine }) => {
          SyncEngine.getInstance().triggerSync();
        });
      }

      this.listeners.forEach((l) => l(this.connected));
    });
  }

  /**
   * Remove the NetInfo listener and clear listeners. Called on logout so a
   * new login cycle doesn't stack another triggerSync per login (audit M2).
   */
  static teardown(): void {
    this.netInfoUnsubscribe?.();
    this.netInfoUnsubscribe = null;
    this.listeners = [];
    this.initialized = false;
    this.connected = false;
    this.connectionType = 'unknown';
    this.details = null;
  }

  static isConnected(): boolean {
    return this.connected;
  }

  static getConnectionType(): string {
    return this.connectionType;
  }

  static getDetails(): NetInfoState['details'] {
    return this.details;
  }

  static onConnectivityChange(listener: ConnectivityListener): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  static isOnWifi(): boolean {
    return this.connectionType === 'wifi';
  }

  static isOnCellular(): boolean {
    return this.connectionType === 'cellular';
  }

  static canUploadLargeFiles(): boolean {
    return this.connectionType === 'wifi' || this.connectionType === 'ethernet';
  }

  static canUploadSmallFiles(): boolean {
    return this.connected && this.connectionType !== 'none';
  }
}
