import React from 'react';

export interface BarDatum {
  label: string;
  value: number;
  displayValue: string;
  meta?: string;
}

interface BarChartProps {
  title: string;
  data: BarDatum[];
  emptyText?: string;
}

export const BarChart: React.FC<BarChartProps> = ({
  title,
  data,
  emptyText = 'No data in this period',
}) => {
  const max = Math.max(1, ...data.map((d) => d.value));

  return (
    <div>
      <h3 className="text-[16px] font-semibold text-ink mb-4">{title}</h3>
      {data.length === 0 ? (
        <div className="py-8 text-[14px] text-ink-2 border-t border-hairline">{emptyText}</div>
      ) : (
        <div className="border-t border-hairline pt-3 space-y-2.5">
          {data.map((row, idx) => {
            const pct = Math.max(2, Math.round((row.value / max) * 100));
            return (
              <div key={idx} className="grid grid-cols-[150px_1fr_110px] items-center gap-3">
                <div className="truncate text-[14px] text-ink" title={row.label}>
                  {row.label}
                </div>
                <div className="h-5 flex items-center">
                  <svg width="100%" height="14" preserveAspectRatio="none">
                    <line x1="0" y1="7" x2="100%" y2="7" stroke="#E5E5EA" strokeWidth="1" />
                    <rect x="0" y="1" width={`${pct}%`} height="12" rx="3" fill="#6AD4B0" />
                  </svg>
                </div>
                <div className="text-right text-[14px] font-medium text-ink tabular-nums">
                  {row.displayValue}
                  {row.meta && <span className="text-ink-2 font-normal ml-1.5">({row.meta})</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
