export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  badge?: number | string;
}

interface SegmentedProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  fullWidth?: boolean;
  className?: string;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  fullWidth = false,
  className = '',
}: SegmentedProps<T>) {
  return (
    <div
      className={`inline-flex items-center bg-fill p-1 rounded-[10px] gap-1 ${fullWidth ? 'w-full' : ''} ${className}`}
      role="tablist"
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className={`h-11 min-h-[44px] px-4 rounded-[8px] text-[15px] font-medium press-feedback inline-flex items-center justify-center gap-2 cursor-pointer ${
              fullWidth ? 'flex-1' : ''
            } ${
              active
                ? 'bg-canvas text-ink border border-hairline'
                : 'bg-transparent text-ink-2 border border-transparent hover:text-ink'
            }`}
          >
            <span>{opt.label}</span>
            {opt.badge !== undefined && opt.badge !== 0 && (
              <span className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 rounded-full bg-accent text-on-accent text-[12px] font-semibold tabular-nums">
                {opt.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
