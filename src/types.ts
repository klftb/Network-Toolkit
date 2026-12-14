export type ToolId = 
  | 'dashboard'
  | 'history'
  | 'ping'
  | 'portscan'
  | 'subnet'
  | 'myip'
  | 'whois'
  | 'speedtest'
  | 'tracert'
  | 'batchgen'
  | 'templates'
  | 'excalidraw'
  | 'dns'
  | 'tftp'
  | 'ftp'
  | 'textdiff'
  | 'wifi'
  | 'password'
  | 'translator'
  | 'settings';

export interface ToolComponentProps {
  onExportReady?: (title: string, content: string) => void;
}

export interface SavedFtpProfile {
  id: string;
  label: string;
  siteName?: string;
  protocol: 'FTP' | 'SFTP';
  host: string;
  port: string;
  username: string;
  password: string;
  privateKey?: string;
  passphrase?: string;
  timeoutSec?: number;
  lastLocalPath?: string;
  lastRemotePath?: string;
  updatedAt: number;
}

export interface ElectronBridgeAPI {
  isElectron: boolean;
  saveKdbxFile: (payload: {
    defaultName: string;
    arrayBufferBase64: string;
  }) => Promise<{ success: boolean; canceled?: boolean; filePath?: string; error?: string }>;
  focusWindow: () => void;
  selectDirectory: () => Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
  getAlwaysOnTop?: () => Promise<boolean>;
  toggleAlwaysOnTop?: () => Promise<boolean>;
  loadFtpProfiles?: () => Promise<SavedFtpProfile[]>;
  saveFtpProfiles?: (profiles: SavedFtpProfile[]) => Promise<{ success: boolean; error?: string }>;
  onAlwaysOnTopChanged?: (callback: (isOnTop: boolean) => void) => () => void;
}

declare global {
  interface Window {
    electronAPI?: ElectronBridgeAPI;
  }
}
