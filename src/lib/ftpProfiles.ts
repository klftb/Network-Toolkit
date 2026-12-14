import { SavedFtpProfile } from '../types';

export interface FtpConnectionConfig {
  siteName?: string;
  protocol: 'FTP' | 'SFTP';
  host: string;
  port: string;
  username: string;
  password: string;
  privateKey?: string;
  passphrase?: string;
  timeoutSec?: number;
}

export function clampTimeoutSec(raw: unknown, fallback = 45): number {
  const parsed = typeof raw === 'number' ? raw : parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(300, Math.max(5, Math.round(parsed)));
}

export function getEffectivePort(port: string, protocol: 'FTP' | 'SFTP'): string {
  const trimmed = String(port || '').trim();
  if (trimmed) return trimmed;
  return protocol === 'SFTP' ? '22' : '21';
}

export function buildFtpProfileId(cfg: {
  protocol: 'FTP' | 'SFTP';
  host: string;
  port?: string;
  username?: string;
}): string {
  const protocol = cfg.protocol === 'FTP' ? 'ftp' : 'sftp';
  const host = cfg.host.trim().toLowerCase();
  const port = getEffectivePort(cfg.port || '', cfg.protocol);
  const user = (cfg.username || '').trim() || 'anonymous';
  return `${protocol}://${user}@${host}:${port}`;
}

export function getSiteDisplayName(site: { siteName?: string; host: string }): string {
  const name = (site.siteName || '').trim();
  return name || site.host.trim();
}

export function buildAuthPayload(cfg: FtpConnectionConfig) {
  const port = getEffectivePort(cfg.port, cfg.protocol);
  const hasKey = cfg.protocol === 'SFTP' && Boolean(cfg.privateKey?.trim());
  return {
    protocol: cfg.protocol,
    host: cfg.host.trim(),
    port,
    user: cfg.username,
    password: cfg.password,
    timeoutSec: clampTimeoutSec(cfg.timeoutSec, 45),
    ...(hasKey
      ? { privateKey: cfg.privateKey!.trim(), passphrase: cfg.passphrase || '' }
      : {}),
  };
}

export function upsertFtpProfile(
  existing: SavedFtpProfile[],
  record: SavedFtpProfile,
  maxItems = 30
): SavedFtpProfile[] {
  return [record, ...existing.filter((item) => item.id !== record.id)].slice(0, maxItems);
}
