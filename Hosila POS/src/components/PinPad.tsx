import React from 'react';
import { Delete } from 'lucide-react';

interface PinPadProps {
  value: string;
  maxLength?: number;
  onChange: (val: string) => void;
  onSubmit: (val: string) => void;
  loading?: boolean;
  error?: string | null;
}

export const PinPad: React.FC<PinPadProps> = ({
  value,
  maxLength = 6,
  onChange,
  onSubmit,
  loading = false,
  error,
}) => {
  const pushDigit = (d: string) => {
    if (loading || value.length >= maxLength) return;
    onChange(value + d);
  };

  const backspace = () => {
    if (loading || value.length === 0) return;
    onChange(value.slice(0, -1));
  };

  const clear = () => {
    if (loading) return;
    onChange('');
  };

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

  return (
    <div className="flex flex-col items-center">
      {/* PIN dots */}
      <div className="flex items-center justify-center gap-3.5 h-10 mb-3">
        {Array.from({ length: Math.max(4, Math.min(maxLength, Math.max(4, value.length))) }).map(
          (_, idx) => {
            const filled = idx < value.length;
            return (
              <div
                key={idx}
                className={`w-3.5 h-3.5 rounded-full transition-colors ${
                  filled ? 'bg-ink' : 'bg-hairline'
                }`}
              />
            );
          },
        )}
      </div>

      <div className="h-6 mb-4 text-center">
        {error && <span className="text-[14px] font-medium text-danger-ink">{error}</span>}
      </div>

      {/* 3x4 grid of 72px keys */}
      <div className="grid grid-cols-3 gap-3">
        {keys.map((k) => (
          <button
            key={k}
            type="button"
            disabled={loading}
            onClick={() => pushDigit(k)}
            className="w-[72px] h-[72px] rounded-[12px] bg-fill text-ink text-[24px] font-semibold tabular-nums flex items-center justify-center cursor-pointer press-feedback hover:brightness-95"
          >
            {k}
          </button>
        ))}

        <button
          type="button"
          disabled={loading}
          onClick={clear}
          className="w-[72px] h-[72px] rounded-[12px] bg-fill text-ink-2 text-[15px] font-medium flex items-center justify-center cursor-pointer press-feedback hover:brightness-95"
        >
          Clear
        </button>

        <button
          type="button"
          disabled={loading}
          onClick={() => pushDigit('0')}
          className="w-[72px] h-[72px] rounded-[12px] bg-fill text-ink text-[24px] font-semibold tabular-nums flex items-center justify-center cursor-pointer press-feedback hover:brightness-95"
        >
          0
        </button>

        <button
          type="button"
          disabled={loading}
          onClick={backspace}
          aria-label="Backspace"
          className="w-[72px] h-[72px] rounded-[12px] bg-fill text-ink flex items-center justify-center cursor-pointer press-feedback hover:brightness-95"
        >
          <Delete className="w-6 h-6" />
        </button>
      </div>

      <button
        type="button"
        disabled={loading || value.length < 4}
        onClick={() => onSubmit(value)}
        className={`mt-5 w-[240px] h-14 rounded-[10px] text-[17px] font-semibold press-feedback ${
          loading || value.length < 4
            ? 'bg-fill text-ink-3 cursor-not-allowed'
            : 'bg-accent text-on-accent cursor-pointer hover:brightness-95'
        }`}
      >
        {loading ? 'Checking...' : 'Enter'}
      </button>
    </div>
  );
};
