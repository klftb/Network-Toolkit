const { app, BrowserWindow, ipcMain, dialog, session, Menu, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');

let mainWindow;
let currentAlwaysOnTop = false;

function buildApplicationMenu(isAlwaysOnTop) {
  const template = [
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      label: isAlwaysOnTop ? 'Top ✓' : 'Top',
      submenu: [
        {
          label: '窗口置顶显示 (Always on Top)',
          type: 'checkbox',
          checked: isAlwaysOnTop,
          accelerator: 'CommandOrControl+Shift+T',
          click: () => setWindowAlwaysOnTop(!currentAlwaysOnTop),
        },
      ],
    },
    {
      role: 'help',
      submenu: [
        {
          label: `关于 Network Toolkit v${app.getVersion()}`,
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: '关于 Network Toolkit',
                message: `Network Toolkit v${app.getVersion()}`,
                detail: '网络运维工具箱桌面端\n快捷键 Ctrl+Shift+T 可快速切换窗口置顶显示。',
              });
            }
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function setWindowAlwaysOnTop(flag) {
  const target = Boolean(flag);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(target);
    currentAlwaysOnTop = mainWindow.isAlwaysOnTop();
  } else {
    currentAlwaysOnTop = target;
  }
  buildApplicationMenu(currentAlwaysOnTop);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('always-on-top-changed', currentAlwaysOnTop);
  }
  return currentAlwaysOnTop;
}

// 注册原生文件另存为处理，确保 KeePass 导出在桌面端能直接弹出标准保存对话框
ipcMain.handle('save-kdbx-file', async (event, { defaultName, arrayBufferBase64 }) => {
  try {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '导出 KeePass 数据库备份',
      defaultPath: defaultName || 'passwords_backup.kdbx',
      filters: [
        { name: 'KeePass 密码数据库 (*.kdbx)', extensions: ['kdbx'] },
        { name: '所有文件 (*.*)', extensions: ['*'] }
      ]
    });

    if (canceled || !filePath) {
      return { success: false, canceled: true };
    }

    const buffer = Buffer.from(arrayBufferBase64, 'base64');
    fs.writeFileSync(filePath, buffer);
    return { success: true, filePath };
  } catch (err) {
    console.error('Failed to save kdbx file via electron dialog:', err);
    return { success: false, error: err.message };
  }
});

// 选择本地目录（用于 TFTP 根目录等）
ipcMain.handle('select-directory', async () => {
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: '选择目录',
      properties: ['openDirectory', 'createDirectory']
    });
    if (canceled || !filePaths || filePaths.length === 0) {
      return { success: false, canceled: true };
    }
    return { success: true, path: filePaths[0] };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// 查询与切换窗口置顶显示
ipcMain.handle('get-always-on-top', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    currentAlwaysOnTop = mainWindow.isAlwaysOnTop();
  }
  return currentAlwaysOnTop;
});

ipcMain.handle('toggle-always-on-top', () => {
  const next = mainWindow && !mainWindow.isDestroyed() ? !mainWindow.isAlwaysOnTop() : !currentAlwaysOnTop;
  return setWindowAlwaysOnTop(next);
});

function getFtpProfilesFilePath() {
  return path.join(app.getPath('userData'), 'ftp-profiles.json');
}

function protectSecret(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      return `dpapi:${safeStorage.encryptString(value).toString('base64')}`;
    }
  } catch {
    // Fallback if OS credential encryption is unavailable
  }
  return `b64:${Buffer.from(value, 'utf8').toString('base64')}`;
}

function unprotectSecret(stored) {
  if (typeof stored !== 'string' || !stored) return '';
  try {
    if (stored.startsWith('dpapi:') && safeStorage && safeStorage.isEncryptionAvailable()) {
      const buf = Buffer.from(stored.slice(6), 'base64');
      return safeStorage.decryptString(buf);
    }
    if (stored.startsWith('b64:')) {
      return Buffer.from(stored.slice(4), 'base64').toString('utf8');
    }
  } catch {
    return '';
  }
  return stored;
}

ipcMain.handle('ftp-profiles-load', () => {
  try {
    const filePath = getFtpProfilesFilePath();
    if (!fs.existsSync(filePath)) return [];
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.map((item) => ({
      ...item,
      password: unprotectSecret(item.password),
      privateKey: unprotectSecret(item.privateKey),
      passphrase: unprotectSecret(item.passphrase),
    }));
  } catch (err) {
    console.error('Failed to load FTP profiles:', err);
    return [];
  }
});

ipcMain.handle('ftp-profiles-save', (_event, profiles) => {
  try {
    if (!Array.isArray(profiles)) return { success: false };
    const safeList = profiles.slice(0, 50).map((item) => ({
      id: String(item.id || ''),
      label: String(item.label || ''),
      siteName: typeof item.siteName === 'string' ? item.siteName : '',
      protocol: item.protocol === 'FTP' ? 'FTP' : 'SFTP',
      host: String(item.host || ''),
      port: String(item.port || ''),
      username: String(item.username || ''),
      password: protectSecret(item.password),
      privateKey: protectSecret(item.privateKey),
      passphrase: protectSecret(item.passphrase),
      timeoutSec: typeof item.timeoutSec === 'number' && Number.isFinite(item.timeoutSec)
        ? Math.min(300, Math.max(5, Math.round(item.timeoutSec)))
        : undefined,
      lastLocalPath: typeof item.lastLocalPath === 'string' ? item.lastLocalPath : undefined,
      lastRemotePath: typeof item.lastRemotePath === 'string' ? item.lastRemotePath : undefined,
      updatedAt: Number(item.updatedAt) || Date.now(),
    }));
    const filePath = getFtpProfilesFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(safeList, null, 2), 'utf8');
    return { success: true };
  } catch (err) {
    console.error('Failed to save FTP profiles:', err);
    return { success: false, error: err.message };
  }
});

// 单实例保护：防止用户重复双击图标打开多个实例导致 3005 端口冲突
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

// 设置环境变量并在Electron主进程中直接运行Express服务器
// 这避免了 ELECTRON_RUN_AS_NODE 在读取 asar 包时可能遇到的文件路径问题
process.env.PORT = '3005';
process.env.HOST = '127.0.0.1';
process.env.NODE_ENV = 'production';
let serverReadyPromise = null;
if (gotTheLock) {
  try {
    const serverModule = require(path.join(__dirname, 'dist', 'server.cjs'));
    serverReadyPromise = serverModule && serverModule.serverReady ? serverModule.serverReady : null;
    console.log("Express server started within Electron main process.");
  } catch (e) {
    console.error("Failed to start Express server:", e);
    serverReadyPromise = Promise.reject(e);
  }
}

async function createWindow() {
  const isWin = process.platform === 'win32';
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    icon: path.join(__dirname, 'build', isWin ? 'icon.ico' : 'icon.png'),
    titleBarStyle: isWin ? 'default' : 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  // 支持前端请求强制激活窗口焦点
  ipcMain.on('focus-window', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  mainWindow.on('always-on-top-changed', (_event, isOnTop) => {
    const next = Boolean(isOnTop);
    if (next !== currentAlwaysOnTop) {
      currentAlwaysOnTop = next;
      buildApplicationMenu(currentAlwaysOnTop);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('always-on-top-changed', currentAlwaysOnTop);
      }
    }
  });

  mainWindow.on('closed', function () {
    mainWindow = null;
  });

  // 等待 Express 服务实际监听就绪后再加载页面（保留固定 3005 端口以延续本地密码本等 localStorage 数据）
  try {
    if (serverReadyPromise) {
      await serverReadyPromise;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadURL('http://localhost:3005');
    }
  } catch (err) {
    const msg = err && err.code === 'EADDRINUSE'
      ? '本地 3005 端口已被其他程序占用，请关闭占用程序后重试。'
      : `本地服务启动失败：${err ? err.message : '未知错误'}`;
    dialog.showErrorBox('Network Toolkit 启动失败', msg);
    app.quit();
  }
}

app.on('ready', () => {
  if (gotTheLock) {
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      const allowedPermissions = new Set(['media', 'clipboard-read', 'clipboard-sanitized-write', 'geolocation']);
      callback(allowedPermissions.has(permission));
    });
    buildApplicationMenu(false);
    createWindow();
  }
});

app.on('window-all-closed', function () {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', function () {
  if (mainWindow === null) {
    createWindow();
  }
});
