import React from 'react';

export interface StatItem {
  label: string;
  value: string;
  subtitle?: string;
  tone?: 'default' | 'accent' | 'danger';
}

interface StatRowProps {
  items: StatItem[];
  className?: string;
}

export const StatRow: React.FC<StatRowProps> = ({ items, className = '' }) => {
  return (
    <div className={`flex flex-wrap divide-x divide-hairline border-y border-hairline py-4 ${className}`}>
      {items.map((item, idx) => {
        const valColor =
          item.tone === 'accent'
            ? 'text-accent-ink'
            : item.tone === 'danger'
              ? 'text-danger-ink'
              : 'text-ink';
        return (
          <div key={idx} className="flex-1 min-w-[160px] px-5 first:pl-0 last:pr-0">
            <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
              {item.label}
            </div>
            <div className={`text-[28px] font-semibold tabular-nums mt-1 leading-tight ${valColor}`}>
              {item.value}
            </div>
            {item.subtitle && (
              <div className="text-[13px] text-ink-2 mt-0.5 tabular-nums">{item.subtitle}</div>
            )}
          </div>
        );
      })}
    </div>
  );
};
