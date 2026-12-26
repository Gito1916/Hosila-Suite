import { useMemo, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { Sheet } from './Sheet';

export interface SelectOption<T extends string | number> {
  value: T;
  label: string;
  subtitle?: string;
  metaRight?: string;
}

interface SelectSheetProps<T extends string | number> {
  label?: string;
  placeholder: string;
  sheetTitle: string;
  options: SelectOption<T>[];
  value: T | null;
  onChange: (value: T) => void;
  searchable?: boolean;
  allowClear?: boolean;
  onClear?: () => void;
  emptyText?: string;
  className?: string;
}

export function SelectSheet<T extends string | number>({
  label,
  placeholder,
  sheetTitle,
  options,
  value,
  onChange,
  searchable = false,
  allowClear = false,
  onClear,
  emptyText = 'No options available',
  className = '',
}: SelectSheetProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const selected = useMemo(
    () => options.find((o) => o.value === value) ?? null,
    [options, value],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        (o.subtitle && o.subtitle.toLowerCase().includes(q)),
    );
  }, [options, query]);

  return (
    <>
      <div className={className}>
        {label && (
          <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
            {label}
          </div>
        )}
        <button
          type="button"
          onClick={() => {
            setQuery('');
            setOpen(true);
          }}
          className="h-12 w-full px-3.5 rounded-[10px] bg-fill text-left flex items-center justify-between gap-2 cursor-pointer press-feedback focus:outline-none focus:ring-2 focus:ring-accent"
        >
          <span className={`truncate text-[16px] ${selected ? 'text-ink font-medium' : 'text-ink-3'}`}>
            {selected ? selected.label : placeholder}
          </span>
          <ChevronDown className="w-5 h-5 text-ink-2 shrink-0" />
        </button>
      </div>

      <Sheet
        open={open}
        title={sheetTitle}
        onClose={() => setOpen(false)}
        width={420}
      >
        {searchable && (
          <div className="relative mb-4">
            <Search className="w-5 h-5 text-ink-3 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search..."
              className="pos-input pl-11"
            />
          </div>
        )}

        {allowClear && onClear && (
          <button
            type="button"
            onClick={() => {
              onClear();
              setOpen(false);
            }}
            className="w-full h-14 px-3 flex items-center justify-between border-b border-hairline text-left text-ink-2 hover:bg-fill cursor-pointer"
          >
            <span className="text-[16px]">All / Clear selection</span>
          </button>
        )}

        {filtered.length === 0 ? (
          <div className="py-12 text-center text-ink-2 text-[15px]">{emptyText}</div>
        ) : (
          <div className="divide-y divide-hairline">
            {filtered.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={String(opt.value)}
                  type="button"
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full min-h-[60px] py-3 px-3 flex items-center justify-between gap-3 text-left cursor-pointer press-feedback ${
                    isSelected
                      ? 'bg-fill border-l-[3px] border-l-accent'
                      : 'hover:bg-fill'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-[17px] font-medium text-ink truncate">{opt.label}</div>
                    {opt.subtitle && (
                      <div className="text-[14px] text-ink-2 truncate">{opt.subtitle}</div>
                    )}
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {opt.metaRight && (
                      <span className="text-[15px] font-medium text-ink tabular-nums">
                        {opt.metaRight}
                      </span>
                    )}
                    {isSelected && <Check className="w-5 h-5 text-accent-ink" />}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </Sheet>
    </>
  );
}
