export type ToastType = 'info' | 'success' | 'error';

export interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
}

export interface ConfirmRequest {
  title: string;
  message: string;
  resolve: (confirmed: boolean) => void;
}

type ToastListener = (toast: ToastItem) => void;
type ConfirmListener = (req: ConfirmRequest) => void;

const toastListeners = new Set<ToastListener>();
const confirmListeners = new Set<ConfirmListener>();
let nextToastId = 1;

/** Show a non-blocking HTML toast instead of native window.alert (prevents Electron focus loss). */
export function showAppToast(message: string, type: ToastType = 'info') {
  const item: ToastItem = { id: nextToastId++, message, type };
  toastListeners.forEach((fn) => fn(item));
  if (typeof window !== 'undefined') {
    try {
      window.electronAPI?.focusWindow();
    } catch {}
  }
}

/** Show a non-blocking confirmation modal instead of native window.confirm. */
export function appConfirm(message: string, title = '操作确认'): Promise<boolean> {
  if (confirmListeners.size === 0) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const req: ConfirmRequest = { title, message, resolve };
    confirmListeners.forEach((fn) => fn(req));
  });
}

export function subscribeToasts(listener: ToastListener) {
  toastListeners.add(listener);
  return () => {
    toastListeners.delete(listener);
  };
}

export function subscribeConfirms(listener: ConfirmListener) {
  confirmListeners.add(listener);
  return () => {
    confirmListeners.delete(listener);
  };
}
