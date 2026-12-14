import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Check,
  Download,
  Eye,
  EyeOff,
  File as FileIcon,
  FolderOpen,
  HardDrive,
  Key,
  Laptop,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Server,
  Settings,
  Tag,
  Trash2,
  Upload,
  User,
  X,
  XCircle,
} from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import { cn } from '../lib/utils';
import { appConfirm, showAppToast } from '../lib/uiPrompt';
import {
  buildAuthPayload,
  buildFtpProfileId,
  clampTimeoutSec,
  FtpConnectionConfig,
  getEffectivePort,
  getSiteDisplayName,
  upsertFtpProfile,
} from '../lib/ftpProfiles';
import { SavedFtpProfile } from '../types';

const PROFILES_STORAGE_KEY = 'FTP_SAVED_PROFILES_V1';

interface RemoteEntry {
  name: string;
  type: 'd' | '-';
  size: number;
  mtime?: number;
}

interface LocalEntry {
  name: string;
  path: string;
  type: 'd' | '-';
  size: number;
  mtime?: number;
}

interface ActiveTransfer {
  id: string;
  file: string;
  type: 'download' | 'upload';
  loaded: number;
  total: number;
  paused: boolean;
  speed: number;
  canPause: boolean;
}

interface NodeSession extends FtpConnectionConfig {
  id: string;
  siteName: string;
  status: 'connecting' | 'connected' | 'error';
  currentPath: string;
  remotePathInput: string;
  fileList: RemoteEntry[];
  isRemoteLoading: boolean;
  latencyMs?: number | null;
  errorMessage?: string;
}

async function readSavedProfiles(): Promise<SavedFtpProfile[]> {
  if (typeof window !== 'undefined' && window.electronAPI?.loadFtpProfiles) {
    try {
      const list = await window.electronAPI.loadFtpProfiles();
      if (Array.isArray(list)) return list;
    } catch {
      // Fallback below
    }
  }
  try {
    const raw = localStorage.getItem(PROFILES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function persistSavedProfiles(profiles: SavedFtpProfile[]): Promise<void> {
  if (typeof window !== 'undefined' && window.electronAPI?.saveFtpProfiles) {
    try {
      await window.electronAPI.saveFtpProfiles(profiles);
      return;
    } catch {
      // Fallback below
    }
  }
  try {
    localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(profiles));
  } catch {
    // Ignore storage quota errors
  }
}

function sortEntries<T extends { name: string; type: 'd' | '-' }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'd' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

export function FtpTool() {
  // Connection form state
  const [siteName, setSiteName] = useState('');
  const [clientProtocol, setClientProtocol] = useState<'FTP' | 'SFTP'>('SFTP');
  const [clientHost, setClientHost] = useState('');
  const [clientPort, setClientPort] = useState('22');
  const [clientUsername, setClientUsername] = useState('');
  const [clientPassword, setClientPassword] = useState('');
  const [connectTimeoutSec, setConnectTimeoutSec] = useState('45');
  const [showPassword, setShowPassword] = useState(false);
  const [clientPrivateKey, setClientPrivateKey] = useState('');
  const [clientPassphrase, setClientPassphrase] = useState('');
  const [showKeyAuth, setShowKeyAuth] = useState(false);
  const [rememberAuth, setRememberAuth] = useState(true);
  const [showAddNodePanel, setShowAddNodePanel] = useState(false);

  const [savedProfiles, setSavedProfiles] = useState<SavedFtpProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState('');

  // Multi-node active sessions
  const [sessions, setSessions] = useState<Record<string, NodeSession>>({});
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [clientLogs, setClientLogs] = useState<string[]>([]);

  // Local pane state
  const [localAvailable, setLocalAvailable] = useState(true);
  const [localPath, setLocalPath] = useState('');
  const [localPathInput, setLocalPathInput] = useState('');
  const [localParentPath, setLocalParentPath] = useState<string | null>(null);
  const [localDrives, setLocalDrives] = useState<string[]>([]);
  const [localShortcuts, setLocalShortcuts] = useState<{
    homeDir?: string;
    desktopDir?: string;
    downloadsDir?: string;
  }>({});
  const [localFiles, setLocalFiles] = useState<LocalEntry[]>([]);
  const [isLocalLoading, setIsLocalLoading] = useState(false);

  const [activeTransfers, setActiveTransfers] = useState<Record<string, ActiveTransfer>>({});

  const connectedSessions = useMemo(
    () => Object.values(sessions).filter((s) => s.status === 'connected'),
    [sessions]
  );

  const activeSession = useMemo(() => {
    if (activeSessionId && sessions[activeSessionId]?.status === 'connected') {
      return sessions[activeSessionId];
    }
    return connectedSessions[0] || null;
  }, [activeSessionId, sessions, connectedSessions]);

  const isAnyConnected = connectedSessions.length > 0;
  const isFormConnecting = Object.values(sessions).some((s) => s.status === 'connecting');

  const appendLog = useCallback((msg: string) => {
    const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
    setClientLogs((prev) => [...prev.slice(-200), line]);
  }, []);

  const getFormConfig = useCallback(
    (): FtpConnectionConfig => ({
      siteName: siteName.trim(),
      protocol: clientProtocol,
      host: clientHost.trim(),
      port: getEffectivePort(clientPort, clientProtocol),
      username: clientUsername,
      password: clientPassword,
      privateKey: clientProtocol === 'SFTP' ? clientPrivateKey : '',
      passphrase: clientProtocol === 'SFTP' ? clientPassphrase : '',
      timeoutSec: clampTimeoutSec(connectTimeoutSec, 45),
    }),
    [
      siteName,
      clientProtocol,
      clientHost,
      clientPort,
      clientUsername,
      clientPassword,
      clientPrivateKey,
      clientPassphrase,
      connectTimeoutSec,
    ]
  );

  const applyProfileToForm = useCallback((p: SavedFtpProfile) => {
    setSelectedProfileId(p.id);
    setSiteName(p.siteName || '');
    setClientProtocol(p.protocol);
    setClientHost(p.host);
    setClientPort(p.port || (p.protocol === 'SFTP' ? '22' : '21'));
    setClientUsername(p.username);
    setClientPassword(p.password || '');
    setClientPrivateKey(p.privateKey || '');
    setClientPassphrase(p.passphrase || '');
    setConnectTimeoutSec(String(clampTimeoutSec(p.timeoutSec, 45)));
    if (p.lastLocalPath) {
      setLocalPath(p.lastLocalPath);
      setLocalPathInput(p.lastLocalPath);
    }
  }, []);

  useEffect(() => {
    let active = true;
    readSavedProfiles().then((list) => {
      if (!active || list.length === 0) return;
      const sorted = [...list].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      setSavedProfiles(sorted);
      applyProfileToForm(sorted[0]);
    });
    return () => {
      active = false;
    };
  }, [applyProfileToForm]);

  const saveProfileRecord = useCallback(
    async (
      cfg: FtpConnectionConfig,
      notify = true,
      overrideRemotePath?: string,
      overrideLocalPath?: string
    ) => {
      const host = cfg.host.trim();
      if (!host) {
        if (notify) showAppToast('请先填写服务器地址后再保存', 'error');
        return;
      }
      const port = getEffectivePort(cfg.port, cfg.protocol);
      const user = cfg.username.trim() || 'anonymous';
      const id = buildFtpProfileId({ protocol: cfg.protocol, host, port, username: user });
      const displayName = (cfg.siteName || '').trim();
      const record: SavedFtpProfile = {
        id,
        siteName: displayName,
        label: displayName
          ? `${displayName} (${cfg.protocol} · ${user}@${host}:${port})`
          : `${cfg.protocol} · ${user}@${host}:${port}`,
        protocol: cfg.protocol,
        host,
        port,
        username: cfg.username,
        password: cfg.password,
        privateKey: cfg.protocol === 'SFTP' ? cfg.privateKey || '' : '',
        passphrase: cfg.protocol === 'SFTP' ? cfg.passphrase || '' : '',
        timeoutSec: clampTimeoutSec(cfg.timeoutSec, 45),
        lastLocalPath: overrideLocalPath ?? localPath,
        lastRemotePath: overrideRemotePath ?? '/',
        updatedAt: Date.now(),
      };
      setSavedProfiles((prev) => {
        const updated = upsertFtpProfile(prev, record);
        persistSavedProfiles(updated);
        return updated;
      });
      setSelectedProfileId(id);
      if (notify) {
        showAppToast(`站点「${displayName || host}」已加密保存`, 'success');
      }
    },
    [localPath]
  );

  const handleDeleteProfile = async (id: string) => {
    if (!id) return;
    if (!(await appConfirm('确定要删除这条已保存的站点与账号记录吗？', '删除站点记录'))) return;
    const updated = savedProfiles.filter((item) => item.id !== id);
    setSavedProfiles(updated);
    if (selectedProfileId === id) setSelectedProfileId('');
    await persistSavedProfiles(updated);
    showAppToast('已删除站点记录', 'info');
  };

  const fetchLocalList = useCallback(
    async (dirPath?: string) => {
      setIsLocalLoading(true);
      try {
        const res = await fetch('/api/local/list', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dirPath: dirPath || localPath || undefined }),
        });
        if (res.status === 403) {
          setLocalAvailable(false);
          return;
        }
        const data = await res.json();
        if (data.success) {
          setLocalAvailable(true);
          setLocalPath(data.currentPath);
          setLocalPathInput(data.currentPath);
          setLocalParentPath(data.parentPath || null);
          setLocalDrives(Array.isArray(data.drives) ? data.drives : []);
          setLocalShortcuts({
            homeDir: data.homeDir,
            desktopDir: data.desktopDir,
            downloadsDir: data.downloadsDir,
          });
          setLocalFiles(sortEntries(data.files || []));
        } else {
          appendLog(`本地目录读取失败: ${data.error}`);
        }
      } catch (e: any) {
        appendLog(`本地目录请求异常: ${e.message}`);
      } finally {
        setIsLocalLoading(false);
      }
    },
    [appendLog, localPath]
  );

  const fetchRemoteListForSession = useCallback(
    async (session: NodeSession, targetPath: string) => {
      setSessions((prev) =>
        prev[session.id] ? { ...prev, [session.id]: { ...prev[session.id], isRemoteLoading: true } } : prev
      );
      try {
        const res = await fetch('/api/ftp/list', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...buildAuthPayload(session),
            currentPath: targetPath,
          }),
        });
        const data = await res.json();
        if (data.success) {
          const sorted = sortEntries<RemoteEntry>(data.files || []);
          setSessions((prev) =>
            prev[session.id]
              ? {
                  ...prev,
                  [session.id]: {
                    ...prev[session.id],
                    fileList: sorted,
                    currentPath: targetPath,
                    remotePathInput: targetPath,
                    isRemoteLoading: false,
                  },
                }
              : prev
          );
        } else {
          appendLog(`[${getSiteDisplayName(session)}] 远端列表获取失败: ${data.error}`);
          setSessions((prev) =>
            prev[session.id]
              ? { ...prev, [session.id]: { ...prev[session.id], isRemoteLoading: false } }
              : prev
          );
        }
      } catch (e: any) {
        appendLog(`[${getSiteDisplayName(session)}] 远端列表请求异常: ${e.message}`);
        setSessions((prev) =>
          prev[session.id]
            ? { ...prev, [session.id]: { ...prev[session.id], isRemoteLoading: false } }
            : prev
        );
      }
    },
    [appendLog]
  );

  const connectSiteConfig = async (
    cfg: FtpConnectionConfig,
    options: { switchToNode?: boolean; persistProfile?: boolean } = {}
  ) => {
    const { switchToNode = true, persistProfile = rememberAuth } = options;
    const host = cfg.host.trim();
    if (!host) {
      appendLog('错误: 请输入服务器地址');
      return;
    }

    const port = getEffectivePort(cfg.port, cfg.protocol);
    const timeoutSec = clampTimeoutSec(cfg.timeoutSec, 45);
    const sessionId = buildFtpProfileId({ protocol: cfg.protocol, host, port, username: cfg.username });
    const displayName = getSiteDisplayName({ siteName: cfg.siteName, host });

    appendLog(
      `[${displayName}] 正在通过 ${cfg.protocol} 连接到 ${host}:${port}（超时上限 ${timeoutSec}s）...`
    );

    const pendingSession: NodeSession = {
      ...cfg,
      id: sessionId,
      siteName: (cfg.siteName || '').trim(),
      port,
      timeoutSec,
      status: 'connecting',
      currentPath: '/',
      remotePathInput: '/',
      fileList: sessions[sessionId]?.fileList || [],
      isRemoteLoading: false,
      errorMessage: undefined,
    };

    setSessions((prev) => ({ ...prev, [sessionId]: pendingSession }));

    try {
      const res = await fetch('/api/ftp/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildAuthPayload({ ...cfg, port, timeoutSec })),
      });
      const data = await res.json();
      if (Array.isArray(data.debugLogs)) {
        data.debugLogs.forEach((line: string) => line && appendLog(`  [${displayName} 握手] ${line}`));
      }
      if (data.success) {
        const initialFiles: RemoteEntry[] = Array.isArray(data.initialFiles)
          ? sortEntries(data.initialFiles)
          : [];
        const readySession: NodeSession = {
          ...pendingSession,
          status: 'connected',
          currentPath: '/',
          remotePathInput: '/',
          fileList: initialFiles,
          latencyMs: typeof data.time === 'number' ? data.time : null,
          errorMessage: undefined,
        };
        setSessions((prev) => ({ ...prev, [sessionId]: readySession }));
        if (switchToNode || !activeSessionId) {
          setActiveSessionId(sessionId);
        }
        setShowAddNodePanel(false);
        appendLog(`[${displayName}] 连接成功（握手耗时 ${data.time} ms）`);

        if (!Array.isArray(data.initialFiles)) {
          fetchRemoteListForSession(readySession, '/');
        }
        if (!localPath) {
          fetchLocalList(undefined);
        } else {
          fetchLocalList(localPath);
        }
        if (persistProfile) {
          saveProfileRecord({ ...cfg, port, timeoutSec }, false, '/');
        }
      } else {
        const rawErr = String(data.output || '连接失败');
        rawErr
          .split('\n')
          .forEach((line) => line && appendLog(`[${displayName}] ${line}`));
        if (/Timed out/i.test(rawErr)) {
          appendLog(
            `[${displayName}] 提示：服务端认证耗时超过 ${timeoutSec} 秒，可调高该站点的「超时 (秒)」后再试。`
          );
        }
        setSessions((prev) => ({
          ...prev,
          [sessionId]: {
            ...pendingSession,
            status: 'error',
            errorMessage: rawErr.replace(/^连接失败:\s*/, '').split('\n')[0] || '连接失败',
          },
        }));
      }
    } catch (e: any) {
      appendLog(`[${displayName}] 请求异常: ${e.message}`);
      setSessions((prev) => ({
        ...prev,
        [sessionId]: {
          ...pendingSession,
          status: 'error',
          errorMessage: e.message || '请求异常',
        },
      }));
    }
  };

  const disconnectSession = async (sessionId: string) => {
    const target = sessions[sessionId];
    if (!target) return;
    const displayName = getSiteDisplayName(target);

    setSessions((prev) => {
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });

    if (activeSessionId === sessionId) {
      const remaining = connectedSessions.filter((s) => s.id !== sessionId);
      setActiveSessionId(remaining[0]?.id || null);
    }

    if (target.status === 'connected') {
      appendLog(`[${displayName}] 已断开连接`);
      fetch('/api/ftp/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildAuthPayload(target)),
      }).catch(() => {});
    }
  };

  const disconnectAllSessions = async () => {
    const all = Object.values(sessions);
    setSessions({});
    setActiveSessionId(null);
    setShowAddNodePanel(false);
    appendLog('已断开全部节点连接');
    await Promise.all(
      all
        .filter((s) => s.status === 'connected')
        .map((s) =>
          fetch('/api/ftp/disconnect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(buildAuthPayload(s)),
          }).catch(() => {})
        )
    );
  };

  const runTrackedTransfer = async <T,>(opts: {
    file: string;
    type: 'download' | 'upload';
    totalBytes: number;
    canPause: boolean;
    execute: (transferId: string) => Promise<T>;
  }): Promise<{ transferId: string; elapsedSec: number; result: T }> => {
    const transferId = uuidv4();
    const startTime = Date.now();
    setActiveTransfers((prev) => ({
      ...prev,
      [transferId]: {
        id: transferId,
        file: opts.file,
        type: opts.type,
        loaded: 0,
        total: opts.totalBytes || 1,
        paused: false,
        speed: 0,
        canPause: opts.canPause,
      },
    }));

    const timer = window.setInterval(async () => {
      try {
        const pRes = await fetch(`/api/ftp/progress?id=${transferId}`);
        const pData = await pRes.json();
        if (pData.success && pData.total > 0) {
          const elapsedSec = Math.max(0.1, (Date.now() - startTime) / 1000);
          setActiveTransfers((prev) => ({
            ...prev,
            [transferId]: {
              id: transferId,
              file: opts.file,
              type: opts.type,
              loaded: pData.loaded,
              total: pData.total,
              paused: Boolean(pData.paused),
              speed: pData.loaded / elapsedSec,
              canPause: opts.canPause,
            },
          }));
        }
      } catch {
        // Ignore transient polling errors
      }
    }, 300);

    try {
      const result = await opts.execute(transferId);
      const elapsedSec = Math.max(0.05, (Date.now() - startTime) / 1000);
      return { transferId, elapsedSec, result };
    } finally {
      window.clearInterval(timer);
      setActiveTransfers((prev) => {
        const next = { ...prev };
        delete next[transferId];
        return next;
      });
    }
  };

  const handleDirectUpload = async (entry: LocalEntry, targetSession: NodeSession) => {
    const displayName = getSiteDisplayName(targetSession);
    const targetRemote = targetSession.currentPath.endsWith('/')
      ? `${targetSession.currentPath}${entry.name}`
      : `${targetSession.currentPath}/${entry.name}`;
    appendLog(`[${displayName}] 高速直传上传 ${entry.name} → ${targetRemote} ...`);

    try {
      const { elapsedSec, result } = await runTrackedTransfer({
        file: entry.name,
        type: 'upload',
        totalBytes: entry.size || 1,
        canPause: false,
        execute: async (transferId) => {
          const res = await fetch('/api/ftp/local-transfer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...buildAuthPayload(targetSession),
              direction: 'upload',
              localPath: entry.path,
              remotePath: targetRemote,
              transferId,
            }),
          });
          return res.json();
        },
      });

      if (result.success) {
        const avgSpeed = formatBytes((entry.size || 0) / elapsedSec);
        appendLog(
          `[${displayName}] 上传完成: ${targetRemote}（耗时 ${elapsedSec.toFixed(1)}s，均速 ${avgSpeed}/s）`
        );
        fetchRemoteListForSession(targetSession, targetSession.currentPath);
      } else {
        appendLog(`[${displayName}] 上传失败: ${result.error}`);
      }
    } catch (e: any) {
      appendLog(`[${displayName}] 上传异常: ${e.message}`);
    }
  };

  const handleBrowserUpload = async (file: File, targetSession: NodeSession) => {
    const displayName = getSiteDisplayName(targetSession);
    const targetPath = targetSession.currentPath.endsWith('/')
      ? `${targetSession.currentPath}${file.name}`
      : `${targetSession.currentPath}/${file.name}`;
    appendLog(`[${displayName}] 正在上传 ${file.name} 到 ${targetPath} ...`);

    const auth = buildAuthPayload(targetSession);
    const formData = new FormData();
    formData.append('protocol', auth.protocol);
    formData.append('host', auth.host);
    formData.append('port', auth.port);
    formData.append('user', auth.user);
    formData.append('password', auth.password);
    formData.append('timeoutSec', String(auth.timeoutSec));
    if (auth.privateKey) {
      formData.append('privateKey', auth.privateKey);
      if (auth.passphrase) formData.append('passphrase', auth.passphrase);
    }
    formData.append('remotePath', targetPath);
    formData.append('file', file);

    try {
      const { elapsedSec, result } = await runTrackedTransfer({
        file: file.name,
        type: 'upload',
        totalBytes: file.size || 1,
        canPause: targetSession.protocol === 'FTP',
        execute: async (transferId) => {
          formData.append('transferId', transferId);
          const res = await fetch('/api/ftp/upload', { method: 'POST', body: formData });
          return res.json();
        },
      });

      if (result.success) {
        const avgSpeed = formatBytes(file.size / elapsedSec);
        appendLog(`[${displayName}] 上传完成: ${targetPath}（均速 ${avgSpeed}/s）`);
        fetchRemoteListForSession(targetSession, targetSession.currentPath);
      } else {
        appendLog(`[${displayName}] 上传失败: ${result.error}`);
      }
    } catch (e: any) {
      appendLog(`[${displayName}] 上传异常: ${e.message}`);
    }
  };

  const handleDownloadFile = async (f: RemoteEntry, targetSession: NodeSession) => {
    const displayName = getSiteDisplayName(targetSession);
    const remotePath = targetSession.currentPath.endsWith('/')
      ? `${targetSession.currentPath}${f.name}`
      : `${targetSession.currentPath}/${f.name}`;

    if (localAvailable && localPath) {
      appendLog(`[${displayName}] 高速直传下载 ${f.name} → ${localPath} ...`);
      try {
        const { elapsedSec, result } = await runTrackedTransfer({
          file: f.name,
          type: 'download',
          totalBytes: f.size || 1,
          canPause: false,
          execute: async (transferId) => {
            const res = await fetch('/api/ftp/local-transfer', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...buildAuthPayload(targetSession),
                direction: 'download',
                localDir: localPath,
                remotePath,
                transferId,
              }),
            });
            return res.json();
          },
        });

        if (result.success) {
          const avgSpeed = formatBytes((f.size || 0) / elapsedSec);
          appendLog(
            `[${displayName}] 下载完成: ${result.localFile}（耗时 ${elapsedSec.toFixed(1)}s，均速 ${avgSpeed}/s）`
          );
          fetchLocalList(localPath);
        } else {
          appendLog(`[${displayName}] 下载失败: ${result.error}`);
        }
      } catch (e: any) {
        appendLog(`[${displayName}] 下载异常: ${e.message}`);
      }
      return;
    }

    appendLog(`[${displayName}] 正在拉取 ${f.name} ...`);
    try {
      const { result } = await runTrackedTransfer({
        file: f.name,
        type: 'download',
        totalBytes: f.size || 1,
        canPause: targetSession.protocol === 'FTP',
        execute: async (transferId) => {
          const res = await fetch('/api/ftp/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...buildAuthPayload(targetSession),
              remotePath,
              transferId,
            }),
          });
          return res.json();
        },
      });

      if (result.success) {
        appendLog(`[${displayName}] 远端拉取完成，即将保存至本地...`);
        const url = `/api/ftp/serve?fileId=${encodeURIComponent(result.fileId)}&fileName=${encodeURIComponent(result.fileName)}`;
        const a = document.createElement('a');
        a.href = url;
        a.download = result.fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } else {
        appendLog(`[${displayName}] 下载失败: ${result.error}`);
      }
    } catch (e: any) {
      appendLog(`[${displayName}] 下载异常: ${e.message}`);
    }
  };

  const handleDeleteRemoteFile = async (f: RemoteEntry, targetSession: NodeSession) => {
    const displayName = getSiteDisplayName(targetSession);
    if (!(await appConfirm(`确定要删除 ${displayName} 上的远端文件 ${f.name} 吗？`, '确认删除远端文件'))) {
      return;
    }
    const remotePath = targetSession.currentPath.endsWith('/')
      ? `${targetSession.currentPath}${f.name}`
      : `${targetSession.currentPath}/${f.name}`;
    appendLog(`[${displayName}] 正在请求删除 ${f.name} ...`);
    try {
      const res = await fetch('/api/ftp/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...buildAuthPayload(targetSession), remotePath }),
      });
      const data = await res.json();
      if (data.success) {
        appendLog(`[${displayName}] 删除成功: ${f.name}`);
        fetchRemoteListForSession(targetSession, targetSession.currentPath);
      } else {
        appendLog(`[${displayName}] 删除失败: ${data.error}`);
      }
    } catch (e: any) {
      appendLog(`[${displayName}] 删除异常: ${e.message}`);
    }
  };

  const handleChooseLocalDirectory = async () => {
    if (window.electronAPI?.selectDirectory) {
      const res = await window.electronAPI.selectDirectory();
      if (res.success && res.path) {
        fetchLocalList(res.path);
      }
    }
  };

  const handleNavigateLocalParent = () => {
    if (localParentPath) fetchLocalList(localParentPath);
  };

  const handleNavigateRemoteParent = (session: NodeSession) => {
    if (session.currentPath === '/') return;
    const parts = session.currentPath.split('/').filter(Boolean);
    parts.pop();
    fetchRemoteListForSession(session, '/' + parts.join('/'));
  };

  // Saved profiles that do NOT yet have an active/pending/failed entry in `sessions`
  const standbyProfiles = useMemo(
    () => savedProfiles.filter((p) => !sessions[p.id]),
    [savedProfiles, sessions]
  );

  // Other node entries shown alongside active node when connected
  const otherSessionNodes = useMemo(
    () => Object.values(sessions).filter((s) => s.id !== activeSession?.id),
    [sessions, activeSession]
  );

  const renderConnectionForm = (isInlineDrawer = false) => (
    <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm shrink-0">
      <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
        <h2 className="text-sm font-semibold text-slate-800 flex items-center gap-2">
          <Settings className="w-4 h-4" />
          {isInlineDrawer ? '添加或连接其他 FTP / SFTP 节点' : '服务器与多站点连接配置'}
        </h2>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <Bookmark className="w-3.5 h-3.5 text-blue-500" />
            <span>快速填充:</span>
          </div>
          <select
            value={selectedProfileId}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedProfileId(id);
              const found = savedProfiles.find((p) => p.id === id);
              if (found) applyProfileToForm(found);
            }}
            className="h-[32px] min-w-[210px] bg-slate-50 border border-slate-200 rounded-[6px] px-2.5 text-xs text-slate-700 outline-none focus:border-slate-400"
          >
            <option value="">
              {savedProfiles.length === 0 ? '暂无保存站点' : '选择已保存站点填充...'}
            </option>
            {savedProfiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => saveProfileRecord(getFormConfig(), true)}
            className="h-[32px] px-2.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-[6px] text-xs font-medium inline-flex items-center gap-1"
            title="加密保存当前站点名称、地址、账号密码与超时配置"
          >
            <Save className="w-3.5 h-3.5" /> 保存站点
          </button>
          {isInlineDrawer && (
            <button
              type="button"
              onClick={() => setShowAddNodePanel(false)}
              className="h-[32px] px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-[6px] text-xs font-medium"
            >
              收起
            </button>
          )}
        </div>
      </div>

      <div className="flex gap-3 items-end mb-3 flex-wrap">
        <div className="w-full sm:w-[170px]">
          <label className="block text-[13px] font-medium text-slate-700 mb-1">
            站点名称 / 区域信息
          </label>
          <div className="flex gap-1.5">
            <Tag className="w-4 h-4 mt-2.5 text-slate-400 hidden sm:block shrink-0" />
            <input
              type="text"
              placeholder="如：台湾节点 (TW)"
              value={siteName}
              onChange={(e) => setSiteName(e.target.value)}
              className="w-full h-[36px] bg-[#F8F9FA] border border-[#E0E0E0] rounded-[6px] px-3 text-[13px] text-slate-800 focus:outline-none focus:border-slate-400 focus:bg-white transition-colors"
            />
          </div>
        </div>

        <div className="flex-1 min-w-[200px]">
          <label className="block text-[13px] font-medium text-slate-700 mb-1">
            服务器 IP / 域名
          </label>
          <div className="flex gap-2">
            <select
              value={clientProtocol}
              onChange={(e) => {
                const p = e.target.value as 'FTP' | 'SFTP';
                setClientProtocol(p);
                if (p === 'SFTP' && clientPort === '21') setClientPort('22');
                if (p === 'FTP' && clientPort === '22') setClientPort('21');
              }}
              className="h-[36px] bg-slate-100 border border-slate-200 rounded-[6px] px-2 text-[13px] font-medium text-slate-700 outline-none cursor-pointer"
            >
              <option value="SFTP">SFTP</option>
              <option value="FTP">FTP</option>
            </select>
            <Server className="w-5 h-5 mt-2 text-slate-400 hidden sm:block" />
            <input
              type="text"
              placeholder="例如 ftpcn.alchip.com"
              value={clientHost}
              onChange={(e) => setClientHost(e.target.value)}
              className="w-full h-[36px] bg-[#F8F9FA] border border-[#E0E0E0] rounded-[6px] px-3 text-[13px] text-slate-800 focus:outline-none focus:border-slate-400 focus:bg-white transition-colors"
            />
          </div>
        </div>

        <div className="w-[82px]">
          <label className="block text-[13px] font-medium text-slate-700 mb-1">端口</label>
          <input
            type="text"
            placeholder={clientProtocol === 'SFTP' ? '22' : '21'}
            value={clientPort}
            onChange={(e) => setClientPort(e.target.value)}
            className="w-full h-[36px] bg-[#F8F9FA] border border-[#E0E0E0] rounded-[6px] px-3 text-[13px] text-slate-800 focus:outline-none focus:border-slate-400 focus:bg-white transition-colors"
          />
        </div>

        <div className="w-[92px]">
          <label
            className="block text-[13px] font-medium text-slate-700 mb-1"
            title="连接与握手超时限制（5~300 秒）"
          >
            超时 (秒)
          </label>
          <input
            type="number"
            min={5}
            max={300}
            step={5}
            list="ftp-timeout-presets"
            value={connectTimeoutSec}
            onChange={(e) => setConnectTimeoutSec(e.target.value)}
            onBlur={() => setConnectTimeoutSec(String(clampTimeoutSec(connectTimeoutSec, 45)))}
            className="w-full h-[36px] bg-[#F8F9FA] border border-[#E0E0E0] rounded-[6px] px-2.5 text-[13px] text-slate-800 focus:outline-none focus:border-slate-400 focus:bg-white transition-colors"
          />
          <datalist id="ftp-timeout-presets">
            <option value="15" />
            <option value="30" />
            <option value="45" />
            <option value="60" />
            <option value="90" />
            <option value="120" />
            <option value="180" />
          </datalist>
        </div>

        <div className="flex-1 min-w-[130px]">
          <label className="block text-[13px] font-medium text-slate-700 mb-1">用户名</label>
          <div className="flex gap-2">
            <User className="w-5 h-5 mt-2 text-slate-400 hidden sm:block" />
            <input
              type="text"
              value={clientUsername}
              onChange={(e) => setClientUsername(e.target.value)}
              placeholder="用户名"
              className="w-full h-[36px] bg-[#F8F9FA] border border-[#E0E0E0] rounded-[6px] px-3 text-[13px] text-slate-800 focus:outline-none focus:border-slate-400 focus:bg-white transition-colors"
            />
          </div>
        </div>

        <div className="flex-1 min-w-[150px]">
          <label className="block text-[13px] font-medium text-slate-700 mb-1">密码</label>
          <div className="flex gap-2 relative">
            <Key className="w-5 h-5 mt-2 text-slate-400 hidden sm:block" />
            <div className="relative w-full">
              <input
                type={showPassword ? 'text' : 'password'}
                value={clientPassword}
                onChange={(e) => setClientPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isFormConnecting) {
                    connectSiteConfig(getFormConfig(), { switchToNode: true });
                  }
                }}
                className="w-full h-[36px] bg-[#F8F9FA] border border-[#E0E0E0] rounded-[6px] pl-3 pr-8 text-[13px] text-slate-800 focus:outline-none focus:border-slate-400 focus:bg-white transition-colors"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2 top-2 text-slate-400 hover:text-slate-600"
                title={showPassword ? '隐藏密码' : '显示密码'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => connectSiteConfig(getFormConfig(), { switchToNode: true })}
          className="h-[36px] px-5 rounded-[6px] text-[13px] font-medium transition-colors shadow-sm bg-slate-900 text-white hover:bg-slate-800"
        >
          {isInlineDrawer ? '连接并切换' : '连接服务器'}
        </button>
      </div>

      <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
        {clientProtocol === 'SFTP' ? (
          <button
            type="button"
            onClick={() => setShowKeyAuth((prev) => !prev)}
            className="text-[12px] text-slate-600 hover:text-slate-900 flex items-center gap-1.5 font-medium"
          >
            <Key className="w-3.5 h-3.5" />
            {showKeyAuth ? '收起 SSH 私钥配置' : '配置 SSH 私钥认证 (可选)'}
            {clientPrivateKey.trim() && (
              <span className="px-1.5 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded text-[11px] inline-flex items-center gap-1">
                <Check className="w-3 h-3" /> 已加载私钥
              </span>
            )}
          </button>
        ) : (
          <span />
        )}

        <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={rememberAuth}
            onChange={(e) => setRememberAuth(e.target.checked)}
            className="rounded border-slate-300 text-slate-900 focus:ring-0"
          />
          <span>连接成功后自动保存站点信息与账号密码（本机加密存储）</span>
        </label>
      </div>

      {clientProtocol === 'SFTP' && showKeyAuth && (
        <div className="mt-3 p-3 bg-[#F8F9FA] rounded-lg border border-slate-200 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-[12px] text-slate-600">
              粘贴私钥文本（PEM / OpenSSH）或从本地选择密钥文件（支持与密码组合双因素认证）
            </span>
            <div className="flex items-center gap-2">
              <label className="px-2.5 py-1 bg-white border border-slate-200 rounded text-[12px] text-slate-700 hover:bg-slate-50 cursor-pointer">
                选择私钥文件
                <input
                  type="file"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    const text = await file.text();
                    setClientPrivateKey(text);
                  }}
                />
              </label>
              {clientPrivateKey && (
                <button
                  type="button"
                  onClick={() => {
                    setClientPrivateKey('');
                    setClientPassphrase('');
                  }}
                  className="px-2 py-1 text-[12px] text-red-600 hover:bg-red-50 rounded"
                >
                  清除
                </button>
              )}
            </div>
          </div>
          <textarea
            value={clientPrivateKey}
            onChange={(e) => setClientPrivateKey(e.target.value)}
            placeholder="-----BEGIN OPENSSH PRIVATE KEY----- ..."
            rows={3}
            className="w-full bg-white border border-slate-200 rounded-[6px] p-2 text-[12px] font-mono text-slate-800 focus:outline-none focus:border-slate-400"
          />
          <input
            type="password"
            value={clientPassphrase}
            onChange={(e) => setClientPassphrase(e.target.value)}
            placeholder="私钥口令 Passphrase（无口令可留空）"
            className="w-full sm:w-64 h-[32px] bg-white border border-slate-200 rounded-[6px] px-2.5 text-[12px] text-slate-800 focus:outline-none focus:border-slate-400"
          />
        </div>
      )}

      {/* 已保存多站点信息卡片列表 */}
      {!isInlineDrawer && savedProfiles.length > 0 && (
        <div className="mt-4 pt-4 border-t border-slate-100">
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-xs font-semibold text-slate-600 flex items-center gap-1.5">
              <Bookmark className="w-3.5 h-3.5 text-blue-500" />
              已保存的多 FTP / SFTP 站点 ({savedProfiles.length})
            </span>
            <span className="text-[11px] text-slate-400">点击卡片可直接填充或一键连接目标站点</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {savedProfiles.map((p) => {
              const liveState = sessions[p.id];
              const isSelected = selectedProfileId === p.id;
              return (
                <div
                  key={p.id}
                  onClick={() => applyProfileToForm(p)}
                  className={cn(
                    'p-3 rounded-lg border transition-all cursor-pointer flex flex-col gap-2',
                    isSelected
                      ? 'border-blue-400 bg-blue-50/40'
                      : 'border-slate-200 bg-slate-50/60 hover:border-slate-300 hover:bg-white'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={cn(
                          'px-1.5 py-0.5 rounded text-[10px] font-bold uppercase shrink-0',
                          p.protocol === 'SFTP'
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-sky-100 text-sky-700'
                        )}
                      >
                        {p.protocol}
                      </span>
                      <span className="text-[13px] font-semibold text-slate-800 truncate">
                        {getSiteDisplayName(p)}
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-400 font-mono shrink-0">
                      超时 {clampTimeoutSec(p.timeoutSec, 45)}s
                    </span>
                  </div>

                  <div className="text-[11px] text-slate-600 font-mono space-y-0.5">
                    <div className="truncate" title={`${p.host}:${p.port}`}>
                      节点: {p.host}:{p.port}
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span>账号: {p.username || 'anonymous'}</span>
                      <span className="text-slate-400">·</span>
                      <span>{p.password ? '密码: 已保存' : '密码: 空'}</span>
                      {p.privateKey && (
                        <>
                          <span className="text-slate-400">·</span>
                          <span className="text-emerald-700">SSH私钥</span>
                        </>
                      )}
                    </div>
                  </div>

                  {liveState?.status === 'error' && liveState.errorMessage && (
                    <div className="text-[11px] text-red-600 truncate" title={liveState.errorMessage}>
                      上次失败: {liveState.errorMessage}
                    </div>
                  )}

                  <div
                    className="flex items-center justify-end gap-1.5 pt-1 border-t border-slate-200/70"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => applyProfileToForm(p)}
                      className="px-2 py-1 rounded text-[11px] bg-white border border-slate-200 text-slate-600 hover:bg-slate-100"
                    >
                      填入
                    </button>
                    <button
                      type="button"
                      disabled={liveState?.status === 'connecting'}
                      onClick={() =>
                        connectSiteConfig(
                          {
                            siteName: p.siteName,
                            protocol: p.protocol,
                            host: p.host,
                            port: p.port,
                            username: p.username,
                            password: p.password,
                            privateKey: p.privateKey,
                            passphrase: p.passphrase,
                            timeoutSec: p.timeoutSec,
                          },
                          { switchToNode: true, persistProfile: true }
                        )
                      }
                      className="px-2.5 py-1 rounded text-[11px] font-medium bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {liveState?.status === 'connecting' ? '连接中...' : '立即连接'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteProfile(p.id)}
                      className="p-1 rounded text-red-500 hover:bg-red-50"
                      title="删除此站点"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="p-4 md:p-6 max-w-[1440px] mx-auto h-full flex flex-col gap-3.5">
      <div className="flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-3">
          <Download className="w-6 h-6 text-slate-800" />
          <div>
            <h1 className="text-xl font-semibold text-slate-800 tracking-tight">FTP / SFTP 多站点传输</h1>
            <p className="text-[12px] text-slate-500">
              支持多站点站点信息保存、多节点并行连接切换、SFTP 64 并发通道与左右双栏直传
            </p>
          </div>
        </div>

        {isAnyConnected && activeSession && (
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setShowAddNodePanel((v) => !v)}
              className="h-[32px] px-3 rounded-[6px] text-xs font-medium bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 inline-flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> {showAddNodePanel ? '收起新节点' : '连接其他节点'}
            </button>
            <button
              type="button"
              onClick={() => saveProfileRecord(activeSession, true, activeSession.currentPath)}
              className="h-[32px] px-3 rounded-[6px] text-xs font-medium bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" /> 保存当前站点
            </button>
            <button
              type="button"
              onClick={() => disconnectSession(activeSession.id)}
              className="h-[32px] px-3 rounded-[6px] text-xs font-medium bg-red-50 text-red-600 hover:bg-red-100 border border-red-200"
            >
              断开当前
            </button>
            {connectedSessions.length > 1 && (
              <button
                type="button"
                onClick={disconnectAllSessions}
                className="h-[32px] px-3 rounded-[6px] text-xs font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200"
              >
                全部断开 ({connectedSessions.length})
              </button>
            )}
          </div>
        )}
      </div>

      {/* 连接中顶部多节点状态栏：展示当前活跃节点 + 其他节点连接信息 */}
      {isAnyConnected && activeSession && (
        <div className="bg-white px-4 py-3 rounded-xl border border-slate-200 shadow-sm shrink-0 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-xs font-medium flex-wrap">
              <span className="text-slate-500">当前浏览节点:</span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                {getSiteDisplayName(activeSession)}
                <span className="font-normal font-mono text-emerald-600">
                  ({activeSession.protocol.toLowerCase()}://{activeSession.username || 'anonymous'}@
                  {activeSession.host}:{activeSession.port})
                </span>
                {typeof activeSession.latencyMs === 'number' && (
                  <span className="text-[11px] bg-emerald-100 px-1.5 py-0.2 rounded">
                    {activeSession.latencyMs}ms
                  </span>
                )}
              </span>
              <span className="text-[11px] text-slate-400 font-mono">
                当前远端路径: {activeSession.currentPath} · 超时 {activeSession.timeoutSec}s
              </span>
            </div>
          </div>

          {(otherSessionNodes.length > 0 || standbyProfiles.length > 0) && (
            <div className="flex items-center gap-2 flex-wrap pt-2 border-t border-slate-100">
              <span className="text-[11px] font-semibold text-slate-500 shrink-0">
                其他节点连接状态:
              </span>

              {otherSessionNodes.map((node) => {
                const name = getSiteDisplayName(node);
                if (node.status === 'connected') {
                  return (
                    <div
                      key={node.id}
                      onClick={() => setActiveSessionId(node.id)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 text-xs cursor-pointer transition-colors"
                      title={`点击切换到节点 ${name} (${node.host}:${node.port})，远端目录: ${node.currentPath}`}
                    >
                      <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                      <span className="font-medium text-slate-800">{name}</span>
                      <span className="text-[11px] font-mono text-slate-500">
                        {node.host}:{node.port}
                      </span>
                      <span className="text-[10px] px-1 rounded bg-emerald-100 text-emerald-700">
                        已连接{typeof node.latencyMs === 'number' ? ` ${node.latencyMs}ms` : ''}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          disconnectSession(node.id);
                        }}
                        className="ml-0.5 text-slate-400 hover:text-red-500"
                        title={`断开 ${name}`}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                }

                if (node.status === 'connecting') {
                  return (
                    <div
                      key={node.id}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-700"
                    >
                      <RefreshCw className="w-3 h-3 animate-spin" />
                      <span className="font-medium">{name}</span>
                      <span className="text-[11px] font-mono">{node.host}:{node.port}</span>
                      <span className="text-[10px]">连接中...</span>
                    </div>
                  );
                }

                return (
                  <div
                    key={node.id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700"
                    title={node.errorMessage}
                  >
                    <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" />
                    <span className="font-medium">{name}</span>
                    <span className="text-[11px] font-mono">{node.host}:{node.port}</span>
                    <span className="text-[10px] max-w-[140px] truncate">失败: {node.errorMessage}</span>
                    <button
                      type="button"
                      onClick={() => connectSiteConfig(node, { switchToNode: false })}
                      className="px-1.5 py-0.5 rounded bg-red-100 hover:bg-red-200 text-[10px] font-medium"
                    >
                      重试
                    </button>
                    <button
                      type="button"
                      onClick={() => disconnectSession(node.id)}
                      className="text-red-400 hover:text-red-700"
                      title="移除提示"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}

              {standbyProfiles.map((p) => (
                <div
                  key={p.id}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-50 border border-dashed border-slate-300 text-xs text-slate-600"
                  title={`${p.protocol}://${p.username || 'anonymous'}@${p.host}:${p.port} · 超时 ${clampTimeoutSec(p.timeoutSec, 45)}s`}
                >
                  <span className="w-2 h-2 rounded-full bg-slate-300 shrink-0" />
                  <span className="font-medium text-slate-700">{getSiteDisplayName(p)}</span>
                  <span className="text-[11px] font-mono text-slate-400">
                    {p.host}:{p.port}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      connectSiteConfig(
                        {
                          siteName: p.siteName,
                          protocol: p.protocol,
                          host: p.host,
                          port: p.port,
                          username: p.username,
                          password: p.password,
                          privateKey: p.privateKey,
                          passphrase: p.passphrase,
                          timeoutSec: p.timeoutSec,
                        },
                        { switchToNode: false, persistProfile: true }
                      )
                    }
                    className="px-1.5 py-0.5 rounded bg-slate-200 hover:bg-slate-800 hover:text-white text-[10px] font-medium transition-colors"
                  >
                    连接
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 未连接时展示完整配置与多站点卡片；已连接时可通过「连接其他节点」展开 */}
      {(!isAnyConnected || showAddNodePanel) && renderConnectionForm(isAnyConnected)}

      {/* 活跃传输任务进度条 */}
      {Object.keys(activeTransfers).length > 0 && (
        <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm flex flex-col gap-2.5 shrink-0">
          <h2 className="text-xs font-semibold text-slate-700 flex items-center gap-2">
            <Activity className="w-4 h-4 text-blue-600" /> 活跃传输任务
          </h2>
          {Object.values(activeTransfers).map((t) => (
            <div key={t.id} className="flex flex-col gap-1.5 p-2.5 bg-[#F8F9FA] rounded-[8px] border border-slate-200">
              <div className="flex justify-between items-center text-[13px]">
                <div className="flex items-center gap-2 font-medium text-slate-800 min-w-0">
                  {t.type === 'download' ? (
                    <Download className="w-4 h-4 text-emerald-500 shrink-0" />
                  ) : (
                    <Upload className="w-4 h-4 text-blue-500 shrink-0" />
                  )}
                  <span className="font-mono truncate">{t.file}</span>
                  {t.paused && (
                    <span className="text-[11px] px-1.5 py-0.5 bg-yellow-100 text-yellow-700 rounded">
                      已暂停
                    </span>
                  )}
                </div>
                <span className="text-slate-700 font-mono text-[13px] font-semibold shrink-0 ml-3">
                  {t.paused ? '-- B/s' : `${formatBytes(t.speed)}/s`}
                </span>
              </div>
              <div className="w-full bg-slate-200 rounded-full h-1.5 overflow-hidden">
                <div
                  className={cn(
                    'h-1.5 rounded-full transition-all',
                    t.paused ? 'bg-yellow-400' : t.type === 'download' ? 'bg-emerald-500' : 'bg-blue-500'
                  )}
                  style={{ width: `${Math.min(100, (t.loaded / Math.max(1, t.total)) * 100)}%` }}
                />
              </div>
              <div className="flex justify-between items-center">
                <span className="text-[11px] text-slate-500 font-mono">
                  {formatBytes(t.loaded)} / {formatBytes(t.total)}
                </span>
                <div className="flex gap-2">
                  {t.canPause && (
                    <button
                      type="button"
                      onClick={() =>
                        fetch('/api/ftp/action', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ id: t.id, action: t.paused ? 'resume' : 'pause' }),
                        })
                      }
                      className={cn(
                        'px-2 py-0.5 rounded text-[11px] flex items-center gap-1',
                        t.paused
                          ? 'bg-emerald-50 text-emerald-600 hover:bg-emerald-100'
                          : 'bg-yellow-50 text-yellow-600 hover:bg-yellow-100'
                      )}
                    >
                      {t.paused ? (
                        <>
                          <Play className="w-3 h-3" /> 继续
                        </>
                      ) : (
                        <>
                          <Pause className="w-3 h-3" /> 暂停
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      fetch('/api/ftp/action', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ id: t.id, action: 'cancel' }),
                      })
                    }
                    className="px-2 py-0.5 rounded text-[11px] flex items-center gap-1 bg-red-50 text-red-600 hover:bg-red-100"
                  >
                    <XCircle className="w-3 h-3" /> 取消
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 连接后：左右分栏（左本地区域 + 右当前活跃 FTP/SFTP 服务区域） */}
      {isAnyConnected && activeSession && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 flex-1 min-h-[340px]">
          {/* 左侧：本地区域 */}
          <section className="bg-white rounded-xl border border-slate-200 overflow-hidden flex flex-col shadow-sm min-h-[320px]">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                <Laptop className="w-4 h-4 text-blue-600" />
                <span>本地区域</span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {localDrives.length > 0 && (
                  <select
                    value={localDrives.find((d) => localPath.toUpperCase().startsWith(d.toUpperCase())) || ''}
                    onChange={(e) => {
                      if (e.target.value) fetchLocalList(e.target.value);
                    }}
                    className="h-[28px] bg-white border border-slate-200 rounded px-1.5 text-xs text-slate-700 outline-none"
                    title="切换磁盘驱动器"
                  >
                    {localDrives.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                )}
                {localShortcuts.desktopDir && (
                  <button
                    type="button"
                    onClick={() => fetchLocalList(localShortcuts.desktopDir)}
                    className="h-[28px] px-2 bg-white border border-slate-200 hover:bg-slate-100 rounded text-xs text-slate-600"
                  >
                    桌面
                  </button>
                )}
                {localShortcuts.downloadsDir && (
                  <button
                    type="button"
                    onClick={() => fetchLocalList(localShortcuts.downloadsDir)}
                    className="h-[28px] px-2 bg-white border border-slate-200 hover:bg-slate-100 rounded text-xs text-slate-600"
                  >
                    下载
                  </button>
                )}
                {window.electronAPI?.selectDirectory && (
                  <button
                    type="button"
                    onClick={handleChooseLocalDirectory}
                    className="h-[28px] px-2 bg-white border border-slate-200 hover:bg-slate-100 rounded text-xs text-slate-700 inline-flex items-center gap-1"
                    title="通过系统窗口选择本地文件夹"
                  >
                    <HardDrive className="w-3.5 h-3.5" /> 目录
                  </button>
                )}
                <label className="h-[28px] px-2 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded text-xs text-blue-700 inline-flex items-center gap-1 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" /> 选文件上传
                  <input
                    type="file"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) handleBrowserUpload(file, activeSession);
                    }}
                  />
                </label>
              </div>
            </div>

            <div className="px-3 py-2 bg-white border-b border-slate-100 flex items-center gap-2">
              <button
                type="button"
                disabled={!localParentPath || !localAvailable}
                onClick={handleNavigateLocalParent}
                className="p-1 rounded text-slate-500 hover:bg-slate-100 disabled:opacity-30"
                title="返回上级目录"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <input
                type="text"
                value={localPathInput}
                onChange={(e) => setLocalPathInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && localPathInput.trim()) {
                    fetchLocalList(localPathInput.trim());
                  }
                }}
                disabled={!localAvailable}
                className="flex-1 h-[28px] px-2 bg-slate-50 border border-slate-200 rounded text-xs font-mono text-slate-700 focus:outline-none focus:border-slate-400"
                placeholder="输入本地目录路径后按 Enter..."
              />
              <button
                type="button"
                disabled={!localAvailable || isLocalLoading}
                onClick={() => fetchLocalList(localPath || undefined)}
                className="p-1 rounded text-slate-500 hover:bg-slate-100"
                title="刷新本地目录"
              >
                <RefreshCw className={cn('w-4 h-4', isLocalLoading && 'animate-spin')} />
              </button>
            </div>

            <div className="flex-1 overflow-auto p-2">
              {!localAvailable ? (
                <div className="flex flex-col items-center justify-center h-full text-slate-400 text-xs gap-2 p-4 text-center">
                  <span>当前为远程浏览器访问模式，不支持直接浏览服务端磁盘。</span>
                  <span>可使用上方「选文件上传」向远端服务器发送文件。</span>
                </div>
              ) : isLocalLoading ? (
                <div className="flex items-center justify-center h-full text-slate-400 text-sm">
                  <RefreshCw className="w-4 h-4 animate-spin mr-2" /> 加载本地目录...
                </div>
              ) : localFiles.length === 0 ? (
                <div className="flex items-center justify-center h-full text-slate-400 text-sm">
                  空目录
                </div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100">
                      <th className="py-1.5 px-2.5 text-[12px] font-medium text-slate-500">名称</th>
                      <th className="py-1.5 px-2 text-[12px] font-medium text-slate-500 w-[85px]">大小</th>
                      <th className="py-1.5 px-2 text-[12px] font-medium text-slate-500 w-[90px]">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {localFiles.map((f, i) => (
                      <tr key={i} className="border-b border-slate-50 hover:bg-slate-50/80 transition-colors">
                        <td className="py-1.5 px-2.5 max-w-[220px]">
                          <div
                            className={cn(
                              'flex items-center gap-2 text-[13px] font-mono',
                              f.type === 'd' ? 'text-blue-600 cursor-pointer hover:underline' : 'text-slate-700'
                            )}
                            onClick={() => {
                              if (f.type === 'd') fetchLocalList(f.path);
                            }}
                          >
                            {f.type === 'd' ? (
                              <FolderOpen className="w-4 h-4 shrink-0" />
                            ) : (
                              <FileIcon className="w-4 h-4 shrink-0 text-slate-400" />
                            )}
                            <span className="truncate" title={f.name}>
                              {f.name}
                            </span>
                          </div>
                        </td>
                        <td className="py-1.5 px-2 text-[12px] text-slate-500 font-mono whitespace-nowrap">
                          {f.type === 'd' ? '-' : formatBytes(f.size)}
                        </td>
                        <td className="py-1.5 px-2">
                          {f.type !== 'd' && (
                            <button
                              type="button"
                              onClick={() => handleDirectUpload(f, activeSession)}
                              className="px-2 py-1 bg-blue-50 text-blue-600 hover:bg-blue-100 rounded text-[12px] font-medium inline-flex items-center gap-1 whitespace-nowrap"
                              title={`高速直传到 ${getSiteDisplayName(activeSession)}:${activeSession.currentPath}`}
                            >
                              上传 <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>

          {/* 右侧：当前活跃节点服务区域 */}
          <section className="bg-white rounded-xl border border-slate-200 overflow-hidden flex flex-col shadow-sm min-h-[320px]">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 truncate">
                <Server className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="truncate">
                  {activeSession.protocol} 服务区域 · {getSiteDisplayName(activeSession)} ({activeSession.host})
                </span>
              </div>
              <span className="text-[11px] px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
                {activeSession.protocol === 'SFTP' ? '64路并发极速通道' : '直传模式'}
              </span>
            </div>

            <div className="px-3 py-2 bg-white border-b border-slate-100 flex items-center gap-2">
              <button
                type="button"
                disabled={activeSession.currentPath === '/'}
                onClick={() => handleNavigateRemoteParent(activeSession)}
                className="p-1 rounded text-slate-500 hover:bg-slate-100 disabled:opacity-30"
                title="返回上级目录"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <input
                type="text"
                value={activeSession.remotePathInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setSessions((prev) =>
                    prev[activeSession.id]
                      ? { ...prev, [activeSession.id]: { ...prev[activeSession.id], remotePathInput: val } }
                      : prev
                  );
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && activeSession.remotePathInput.trim()) {
                    fetchRemoteListForSession(activeSession, activeSession.remotePathInput.trim());
                  }
                }}
                className="flex-1 h-[28px] px-2 bg-slate-50 border border-slate-200 rounded text-xs font-mono text-slate-700 focus:outline-none focus:border-slate-400"
                placeholder="输入远端目录路径后按 Enter..."
              />
              <button
                type="button"
                disabled={activeSession.isRemoteLoading}
                onClick={() => fetchRemoteListForSession(activeSession, activeSession.currentPath)}
                className="p-1 rounded text-slate-500 hover:bg-slate-100"
                title="刷新远端目录"
              >
                <RefreshCw className={cn('w-4 h-4', activeSession.isRemoteLoading && 'animate-spin')} />
              </button>
            </div>

            <div className="flex-1 overflow-auto p-2">
              {activeSession.isRemoteLoading ? (
                <div className="flex items-center justify-center h-full text-slate-400 text-sm">
                  <RefreshCw className="w-4 h-4 animate-spin mr-2" /> 加载远端目录...
                </div>
              ) : activeSession.fileList.length === 0 ? (
                <div className="flex items-center justify-center h-full text-slate-400 text-sm">
                  空目录
                </div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100">
                      <th className="py-1.5 px-2.5 text-[12px] font-medium text-slate-500">名称</th>
                      <th className="py-1.5 px-2 text-[12px] font-medium text-slate-500 w-[85px]">大小</th>
                      <th className="py-1.5 px-2 text-[12px] font-medium text-slate-500 w-[135px]">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeSession.fileList.map((f, i) => (
                      <tr key={i} className="border-b border-slate-50 hover:bg-slate-50/80 transition-colors">
                        <td className="py-1.5 px-2.5 max-w-[200px]">
                          <div
                            className={cn(
                              'flex items-center gap-2 text-[13px] font-mono',
                              f.type === 'd' ? 'text-blue-600 cursor-pointer hover:underline' : 'text-slate-700'
                            )}
                            onClick={() => {
                              if (f.type === 'd') {
                                const nextPath = activeSession.currentPath.endsWith('/')
                                  ? `${activeSession.currentPath}${f.name}`
                                  : `${activeSession.currentPath}/${f.name}`;
                                fetchRemoteListForSession(activeSession, nextPath);
                              }
                            }}
                          >
                            {f.type === 'd' ? (
                              <FolderOpen className="w-4 h-4 shrink-0" />
                            ) : (
                              <FileIcon className="w-4 h-4 shrink-0 text-slate-400" />
                            )}
                            <span className="truncate" title={f.name}>
                              {f.name}
                            </span>
                          </div>
                        </td>
                        <td className="py-1.5 px-2 text-[12px] text-slate-500 font-mono whitespace-nowrap">
                          {f.type === 'd' ? '-' : formatBytes(f.size)}
                        </td>
                        <td className="py-1.5 px-2">
                          {f.type !== 'd' && (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleDownloadFile(f, activeSession)}
                                className="px-2 py-1 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded text-[12px] font-medium inline-flex items-center gap-1 whitespace-nowrap"
                                title={
                                  localAvailable && localPath
                                    ? `直接下载到左侧本地目录: ${localPath}`
                                    : '下载文件'
                                }
                              >
                                <ArrowLeft className="w-3.5 h-3.5" /> 下载
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteRemoteFile(f, activeSession)}
                                className="px-2 py-1 bg-red-50 text-red-600 hover:bg-red-100 rounded text-[12px] inline-flex items-center gap-1 whitespace-nowrap"
                              >
                                <Trash2 className="w-3.5 h-3.5" /> 删除
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        </div>
      )}

      {/* 客户端日志 */}
      <div
        className={cn(
          'bg-[#1E1E1E] rounded-xl border border-slate-800 overflow-hidden flex flex-col shrink-0',
          isAnyConnected ? 'h-32' : 'flex-1 min-h-[200px]'
        )}
      >
        <div className="px-4 py-1.5 bg-[#2D2D2D] border-b border-[#404040] flex justify-between items-center">
          <span className="text-[12px] font-mono text-gray-300">FTP / SFTP 多节点传输日志</span>
          <button
            type="button"
            onClick={() => setClientLogs([])}
            className="text-[12px] text-gray-400 hover:text-white transition-colors"
          >
            清空
          </button>
        </div>
        <div className="p-3 overflow-auto flex-1 font-mono text-[12px] text-[#A8C7FA] whitespace-pre-wrap leading-relaxed">
          {clientLogs.length === 0 ? (
            <span className="text-gray-500 opacity-50">等待操作...</span>
          ) : (
            clientLogs.map((log, i) => <div key={i}>{log}</div>)
          )}
        </div>
      </div>
    </div>
  );
}
