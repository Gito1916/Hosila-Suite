import React from 'react';
import { Delete } from 'lucide-react';

interface KeypadProps {
  value: string;
  onChange: (val: string) => void;
  allowDecimal?: boolean;
  quickValues?: Array<{ label: string; value: string }>;
}

export const Keypad: React.FC<KeypadProps> = ({
  value,
  onChange,
  allowDecimal = false,
  quickValues,
}) => {
  const append = (ch: string) => {
    if (ch === '.' && (!allowDecimal || value.includes('.'))) return;
    if (value === '0' && ch !== '.') {
      onChange(ch);
    } else {
      onChange(value + ch);
    }
  };

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', allowDecimal ? '.' : '00', '0'];

  return (
    <div className="space-y-3">
      {quickValues && quickValues.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {quickValues.map((q) => (
            <button
              key={q.label}
              type="button"
              onClick={() => onChange(q.value)}
              className="h-12 px-3.5 rounded-[10px] border border-hairline bg-canvas text-ink text-[14px] font-medium tabular-nums hover:bg-fill cursor-pointer press-feedback"
            >
              {q.label}
            </button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-3 gap-2">
        {keys.map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => append(k)}
            className="h-14 rounded-[10px] bg-fill text-ink text-[20px] font-semibold tabular-nums flex items-center justify-center cursor-pointer press-feedback hover:brightness-95"
          >
            {k}
          </button>
        ))}
        <button
          type="button"
          onClick={() => onChange(value.slice(0, -1))}
          aria-label="Backspace"
          className="h-14 rounded-[10px] bg-fill text-ink flex items-center justify-center cursor-pointer press-feedback hover:brightness-95"
        >
          <Delete className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
};
