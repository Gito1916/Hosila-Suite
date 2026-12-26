import React from 'react';
import { Delete, X } from 'lucide-react';

interface OnScreenKeyboardProps {
  open: boolean;
  label?: string;
  value: string;
  onChange: (val: string) => void;
  onClose: () => void;
}

const ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M', '-', '/'],
];

export const OnScreenKeyboard: React.FC<OnScreenKeyboardProps> = ({
  open,
  label,
  value,
  onChange,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-50 bg-canvas border-t border-hairline px-6 py-4"
      style={{ boxShadow: '0 -8px 28px rgba(0,0,0,0.10)' }}
    >
      <div className="max-w-4xl mx-auto">
        <div className="flex items-center justify-between gap-4 mb-3">
          <div className="flex-1 min-w-0">
            {label && (
              <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1">
                {label}
              </div>
            )}
            <div className="h-12 px-4 rounded-[10px] bg-fill flex items-center text-[17px] text-ink font-medium truncate">
              {value || <span className="text-ink-3">Type here...</span>}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-12 px-5 rounded-[10px] bg-accent text-on-accent font-semibold cursor-pointer press-feedback inline-flex items-center gap-2 shrink-0"
          >
            <span>Done</span>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2">
          {ROWS.map((row, idx) => (
            <div key={idx} className="flex justify-center gap-1.5">
              {row.map((ch) => (
                <button
                  key={ch}
                  type="button"
                  onClick={() => onChange(value + ch)}
                  className="h-12 min-w-[48px] flex-1 max-w-[74px] rounded-[8px] bg-fill text-ink text-[16px] font-semibold cursor-pointer press-feedback hover:brightness-95"
                >
                  {ch}
                </button>
              ))}
            </div>
          ))}
          <div className="flex justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => onChange('')}
              className="h-12 px-5 rounded-[8px] bg-fill text-ink-2 font-medium cursor-pointer press-feedback"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => onChange(value + ' ')}
              className="h-12 flex-1 max-w-[340px] rounded-[8px] bg-fill text-ink font-medium cursor-pointer press-feedback"
            >
              Space
            </button>
            <button
              type="button"
              onClick={() => onChange(value.slice(0, -1))}
              className="h-12 px-6 rounded-[8px] bg-fill text-ink inline-flex items-center justify-center cursor-pointer press-feedback"
              aria-label="Backspace"
            >
              <Delete className="w-5 h-5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
