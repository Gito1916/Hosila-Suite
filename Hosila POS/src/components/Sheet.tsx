import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface SheetProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  width?: number;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export const Sheet: React.FC<SheetProps> = ({
  open,
  title,
  subtitle,
  onClose,
  width = 480,
  footer,
  children,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      style={{ backgroundColor: 'rgba(0,0,0,0.25)' }}
      onClick={onClose}
    >
      <div
        className="sheet-enter h-full bg-canvas flex flex-col max-w-full"
        style={{
          width: `${width}px`,
          boxShadow: '0 8px 32px rgba(0,0,0,0.12)',
          borderTopLeftRadius: '14px',
          borderBottomLeftRadius: '14px',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-hairline shrink-0">
          <div className="min-w-0">
            <h2 className="text-[20px] font-semibold text-ink truncate">{title}</h2>
            {subtitle && <p className="text-[14px] text-ink-2 truncate">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-12 h-12 rounded-[10px] inline-flex items-center justify-center text-ink-2 hover:bg-fill hover:text-ink cursor-pointer press-feedback shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>

        {footer && (
          <div className="px-6 py-4 border-t border-hairline bg-canvas shrink-0">{footer}</div>
        )}
      </div>
    </div>
  );
};
