import React from 'react';
import { X } from 'lucide-react';

export interface ToastItem {
  id: string;
  message: string;
  kind: 'info' | 'error';
  actionLabel?: string;
  onAction?: () => void;
  persistent?: boolean;
}

interface ToastHostProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export const ToastHost: React.FC<ToastHostProps> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[60] flex flex-col gap-2 items-center pointer-events-none max-w-[92vw]">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto min-h-[48px] bg-ink text-canvas rounded-[10px] px-4 py-3 flex items-center gap-4 text-[15px] ${
            t.kind === 'error' ? 'border-l-4 border-l-danger' : ''
          }`}
          style={{ boxShadow: '0 8px 32px rgba(0,0,0,0.18)' }}
        >
          <span className="max-w-[520px]">{t.message}</span>
          {t.actionLabel && t.onAction && (
            <button
              type="button"
              onClick={t.onAction}
              className="h-9 px-3 rounded-[8px] bg-accent text-on-accent font-semibold text-[14px] cursor-pointer press-feedback shrink-0"
            >
              {t.actionLabel}
            </button>
          )}
          <button
            type="button"
            onClick={() => onDismiss(t.id)}
            aria-label="Dismiss"
            className="w-8 h-8 rounded-[6px] inline-flex items-center justify-center text-ink-3 hover:text-canvas cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ))}
    </div>
  );
};
