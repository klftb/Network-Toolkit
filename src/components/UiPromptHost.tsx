import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { cn } from '../lib/utils';
import {
  ConfirmRequest,
  subscribeConfirms,
  subscribeToasts,
  ToastItem,
} from '../lib/uiPrompt';

/** Global non-blocking toast and confirmation dialog host. */
export function UiPromptHost() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);

  useEffect(() => {
    const unsubToast = subscribeToasts((item) => {
      setToasts((prev) => [...prev.slice(-3), item]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== item.id));
      }, 3800);
    });

    const unsubConfirm = subscribeConfirms((req) => {
      setConfirmReq((prev) => {
        if (prev) prev.resolve(false);
        return req;
      });
    });

    return () => {
      unsubToast();
      unsubConfirm();
    };
  }, []);

  const handleCloseConfirm = (accepted: boolean) => {
    if (!confirmReq) return;
    const { resolve } = confirmReq;
    setConfirmReq(null);
    resolve(accepted);
  };

  return (
    <>
      {toasts.length > 0 && (
        <div className="fixed top-5 right-5 z-[100] flex flex-col gap-2 max-w-sm pointer-events-none">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={cn(
                'pointer-events-auto flex items-start gap-2.5 px-4 py-3 rounded-xl shadow-lg border text-sm bg-white animate-in fade-in slide-in-from-top-3 duration-200',
                toast.type === 'success' && 'border-emerald-200 text-emerald-800',
                toast.type === 'error' && 'border-red-200 text-red-800',
                toast.type === 'info' && 'border-slate-200 text-slate-800'
              )}
            >
              {toast.type === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />}
              {toast.type === 'error' && <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />}
              {toast.type === 'info' && <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />}
              <span className="font-medium whitespace-pre-line flex-1 leading-relaxed">{toast.message}</span>
              <button
                type="button"
                onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
                className="text-slate-400 hover:text-slate-600 shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {confirmReq && (
        <div className="fixed inset-0 bg-black/45 backdrop-blur-xs z-[110] flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-xl border border-slate-200 max-w-md w-full overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold text-slate-800 flex items-center gap-2">
                  <AlertCircle className="w-5 h-5 text-amber-500" />
                  {confirmReq.title}
                </h3>
                <button
                  type="button"
                  onClick={() => handleCloseConfirm(false)}
                  className="text-slate-400 hover:text-slate-600 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-line">
                {confirmReq.message}
              </p>
            </div>
            <div className="bg-slate-50 px-5 py-3 flex justify-end gap-2.5 border-t border-slate-200">
              <button
                type="button"
                onClick={() => handleCloseConfirm(false)}
                className="px-4 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition-colors"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => handleCloseConfirm(true)}
                className="px-4 py-1.5 text-[13px] font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors"
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
