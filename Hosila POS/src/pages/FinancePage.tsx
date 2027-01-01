import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, FileSpreadsheet, FileText, Printer } from 'lucide-react';
import {
  AnalysisReport,
  SalesReport,
  ShiftRecord,
  ShiftReport,
  StaffUser,
  StockReconciliationReport,
} from '../lib/types';
import { api, extractError, hasPerm } from '../lib/api';
import { formatMoney } from '../lib/money';
import {
  countInclusiveDays,
  formatDateTimeShort,
  formatDateWithWeekday,
  formatQty,
  lastCompletedWeekRange,
  shiftCustomWeekRange,
  startOfWeekStr,
  todayDateStr,
} from '../lib/format';
import { Button } from '../components/Button';
import { Segmented } from '../components/Segmented';
import { StatRow } from '../components/Stat';
import { BarChart } from '../components/BarChart';
import { Sheet } from '../components/Sheet';

import { SelectSheet } from '../components/SelectSheet';

interface FinancePageProps {
  businessMode: 'restaurant' | 'retail' | 'hybrid';
  user: StaffUser;
  currency: string;
  onOpenShiftModal: () => void;
  onToast: (
    msg: string,
    kind?: 'info' | 'error',
    opts?: { actionLabel?: string; onAction?: () => void; persistent?: boolean; id?: string },
  ) => void;
}

export const FinancePage: React.FC<FinancePageProps> = ({
  businessMode,
  user,
  currency,
  onOpenShiftModal,
  onToast,
}) => {
  const canFullReports = hasPerm(user, 'finance_reports');
  const [subTab, setSubTab] = useState<'sales' | 'analysis' | 'reconciliation' | 'shifts'>(
    canFullReports ? 'sales' : 'shifts',
  );
  const [salesGroup, setSalesGroup] = useState<'retail' | 'drink' | 'food'>(
    businessMode === 'retail' ? 'retail' : 'drink',
  );
  const [dateFrom, setDateFrom] = useState(todayDateStr());
  const [dateTo, setDateTo] = useState(todayDateStr());
  const [shiftFilterId, setShiftFilterId] = useState<number | null>(null);
  const [recScope, setRecScope] = useState<'drink' | 'all'>(
    businessMode === 'retail' ? 'all' : 'drink',
  );
  const [recInitialized, setRecInitialized] = useState(false);

  const [sales, setSales] = useState<SalesReport | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisReport | null>(null);
  const [reconciliation, setReconciliation] = useState<StockReconciliationReport | null>(null);
  const [shifts, setShifts] = useState<ShiftRecord[]>([]);
  const [selectedShiftReport, setSelectedShiftReport] = useState<ShiftReport | null>(null);

  useEffect(() => {
    api.listShifts().then(setShifts).catch(() => {});
  }, []);

  const handleTabChange = (next: 'sales' | 'analysis' | 'reconciliation' | 'shifts') => {
    if (
      next === 'reconciliation' &&
      !recInitialized &&
      dateFrom === todayDateStr() &&
      dateTo === todayDateStr()
    ) {
      const prev = lastCompletedWeekRange();
      setDateFrom(prev.from);
      setDateTo(prev.to);
      setRecInitialized(true);
    }
    setSubTab(next);
  };

  const loadData = async () => {
    try {
      if (subTab === 'sales' && canFullReports) {
        setSales(
          await api.getSalesReport({
            date_from: dateFrom,
            date_to: dateTo,
            shift_id: shiftFilterId,
          }),
        );
      } else if (subTab === 'analysis' && canFullReports) {
        setAnalysis(await api.getAnalysisReport({ date_from: dateFrom, date_to: dateTo }));
      } else if (subTab === 'reconciliation' && canFullReports) {
        setReconciliation(
          await api.getStockReconciliation({
            date_from: dateFrom,
            date_to: dateTo,
            scope: recScope,
          }),
        );
      } else if (subTab === 'shifts') {
        setShifts(await api.listShifts());
      }
    } catch (e) {
      onToast(extractError(e), 'error');
    }
  };

  useEffect(() => {
    void loadData();
  }, [subTab, dateFrom, dateTo, shiftFilterId, recScope]);

  const inspectShift = async (id: number) => {
    try {
      setSelectedShiftReport(await api.getShiftReport(id));
    } catch (e) {
      onToast(extractError(e), 'error');
    }
  };

  return (
    <div className="h-full w-full flex flex-col bg-canvas">
      {/* Top Bar */}
      <div className="px-6 py-4 border-b border-hairline flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-5">
          <h1 className="text-[28px] font-semibold text-ink">Finance</h1>
          <Segmented
            value={subTab}
            onChange={handleTabChange}
            options={
              canFullReports
                ? [
                    { value: 'sales', label: 'Sales Report' },
                    { value: 'analysis', label: 'Analysis' },
                    { value: 'reconciliation', label: 'Stock Audit' },
                    { value: 'shifts', label: 'Shifts' },
                  ]
                : [{ value: 'shifts', label: 'Shifts' }]
            }
          />
        </div>

        {subTab !== 'shifts' ? (
          <div className="inline-flex items-center gap-2 shrink-0">
            {subTab === 'sales' && shifts.length > 0 && (
              <SelectSheet
                className="w-40"
                placeholder="All Shifts"
                sheetTitle="Filter by Shift"
                options={shifts.map((s) => ({
                  value: s.id,
                  label: `Shift #${s.id}`,
                  subtitle: `${s.opened_by_name} · ${formatDateTimeShort(s.opened_at)}`,
                }))}
                value={shiftFilterId}
                onChange={setShiftFilterId}
                allowClear
                onClear={() => setShiftFilterId(null)}
              />
            )}
            <div className="inline-flex items-center gap-1.5">
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                aria-label="From date"
                className="pos-input-compact w-[138px] tabular-nums"
              />
              <span className="text-ink-2 text-[13px]">–</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                aria-label="To date"
                className="pos-input-compact w-[138px] tabular-nums"
              />
            </div>
          </div>
        ) : (
          <Button variant="primary" onClick={onOpenShiftModal}>
            Manage Active Shift
          </Button>
        )}
      </div>

      {/* Main Scroll Area */}
      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-8">
        {subTab === 'sales' && sales && (
          <>
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="text-[15px] text-ink-2">
                {sales.date_from} to {sales.date_to} ·{' '}
                <strong className="text-ink tabular-nums">{sales.orders_count}</strong> settled orders
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  onClick={async () => {
                    try {
                      await api.exportSalesExcel({
                        date_from: dateFrom,
                        date_to: dateTo,
                        shift_id: shiftFilterId,
                      });
                      onToast('Excel report saved.', 'info', {
                        actionLabel: 'Open Folder',
                        onAction: () => void api.openExportsFolder(),
                      });
                    } catch (e) {
                      onToast(extractError(e), 'error');
                    }
                  }}
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  Export Excel
                </Button>
                <Button
                  variant="secondary"
                  onClick={async () => {
                    try {
                      await api.exportSalesPdf({
                        date_from: dateFrom,
                        date_to: dateTo,
                        shift_id: shiftFilterId,
                      });
                      onToast('PDF report saved.', 'info', {
                        actionLabel: 'Open Folder',
                        onAction: () => void api.openExportsFolder(),
                      });
                    } catch (e) {
                      onToast(extractError(e), 'error');
                    }
                  }}
                >
                  <FileText className="w-4 h-4" />
                  Export PDF
                </Button>
                <Button
                  variant="primary"
                  onClick={async () => {
                    try {
                      await api.printSalesSummary({
                        date_from: dateFrom,
                        date_to: dateTo,
                        shift_id: shiftFilterId,
                      });
                      onToast('Sales summary sent to 80mm printer.');
                    } catch (e) {
                      onToast(extractError(e), 'error');
                    }
                  }}
                >
                  <Printer className="w-4 h-4" />
                  Print 80mm Summary
                </Button>
              </div>
            </div>

            <StatRow
              items={[
                { label: 'Grand Total', value: formatMoney(sales.grand_total, currency), tone: 'accent' },
                ...(businessMode !== 'restaurant' || sales.retail_subtotal > 0
                  ? [{ label: 'Retail Sales', value: formatMoney(sales.retail_subtotal, currency) }]
                  : []),
                ...(businessMode !== 'retail' || sales.drinks_subtotal > 0
                  ? [{ label: 'Drinks Sales', value: formatMoney(sales.drinks_subtotal, currency) }]
                  : []),
                ...(businessMode !== 'retail' || sales.food_subtotal > 0
                  ? [{ label: 'Food Sales', value: formatMoney(sales.food_subtotal, currency) }]
                  : []),
                { label: 'Tax Total', value: formatMoney(sales.tax_total, currency) },
                { label: 'Discounts', value: formatMoney(sales.discount_total, currency) },
              ]}
            />

            {/* Single Sales Table with Retail / Drinks / Food Switcher */}
            <div>
              <div className="flex items-center justify-between gap-4 mb-3">
                <div className="flex items-center gap-4">
                  <Segmented
                    value={salesGroup}
                    onChange={setSalesGroup}
                    options={
                      businessMode === 'restaurant' && sales.retail.length === 0
                        ? [
                            { value: 'drink', label: 'Drinks', badge: sales.drinks.length || undefined },
                            { value: 'food', label: 'Food', badge: sales.food.length || undefined },
                          ]
                        : [
                            { value: 'retail', label: 'Retail', badge: sales.retail.length || undefined },
                            { value: 'drink', label: 'Drinks', badge: sales.drinks.length || undefined },
                            { value: 'food', label: 'Food', badge: sales.food.length || undefined },
                          ]
                    }
                  />
                </div>
                <span className="text-[16px] font-semibold tabular-nums text-ink">
                  {salesGroup === 'retail' ? 'Retail' : salesGroup === 'drink' ? 'Drinks' : 'Food'} Subtotal:{' '}
                  {formatMoney(
                    salesGroup === 'retail'
                      ? sales.retail_subtotal
                      : salesGroup === 'drink'
                        ? sales.drinks_subtotal
                        : sales.food_subtotal,
                    currency,
                  )}
                </span>
              </div>

              <SalesGroupTable
                title={salesGroup === 'retail' ? 'Retail' : salesGroup === 'drink' ? 'Drinks' : 'Food'}
                rows={
                  salesGroup === 'retail'
                    ? sales.retail
                    : salesGroup === 'drink'
                      ? sales.drinks
                      : sales.food
                }
              />
            </div>

            {/* Payment Method, Waiter & Lane Breakdowns */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-10 pt-2">
              <div>
                <h3 className="text-[16px] font-semibold text-ink mb-3">By Payment Method</h3>
                <div className="divide-y divide-hairline border-y border-hairline">
                  {sales.by_payment_method.length === 0 ? (
                    <div className="py-6 text-[14px] text-ink-2">No payments recorded.</div>
                  ) : (
                    sales.by_payment_method.map((pm) => (
                      <div key={pm.name} className="py-3 flex items-center justify-between">
                        <span className="text-[15px] text-ink">
                          {pm.name}{' '}
                          <span className="text-ink-2 text-[13px] tabular-nums">
                            ({pm.count} orders)
                          </span>
                        </span>
                        <span className="text-[15px] font-semibold tabular-nums text-ink">
                          {formatMoney(pm.amount, currency)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {(sales.by_lane.length > 1 || businessMode === 'retail') && (
                <div>
                  <h3 className="text-[16px] font-semibold text-ink mb-3">By Checkout Lane</h3>
                  <div className="divide-y divide-hairline border-y border-hairline">
                    {sales.by_lane.length === 0 ? (
                      <div className="py-6 text-[14px] text-ink-2">No lane sales recorded.</div>
                    ) : (
                      sales.by_lane.map((ln) => (
                        <div key={ln.name} className="py-3 flex items-center justify-between">
                          <span className="text-[15px] text-ink">
                            {ln.name}{' '}
                            <span className="text-ink-2 text-[13px] tabular-nums">
                              ({ln.count} orders)
                            </span>
                          </span>
                          <span className="text-[15px] font-semibold tabular-nums text-ink">
                            {formatMoney(ln.amount, currency)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {(businessMode !== 'retail' || sales.by_waiter.length > 0) && (
                <div>
                  <h3 className="text-[16px] font-semibold text-ink mb-3">By Waiter</h3>
                  <div className="divide-y divide-hairline border-y border-hairline">
                    {sales.by_waiter.length === 0 ? (
                      <div className="py-6 text-[14px] text-ink-2">No waiter sales recorded.</div>
                    ) : (
                      sales.by_waiter.map((w) => (
                        <div key={w.name} className="py-3 flex items-center justify-between">
                          <span className="text-[15px] text-ink">
                            {w.name}{' '}
                            <span className="text-ink-2 text-[13px] tabular-nums">
                              ({w.count} orders)
                            </span>
                          </span>
                          <span className="text-[15px] font-semibold tabular-nums text-ink">
                            {formatMoney(w.amount, currency)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {subTab === 'analysis' && analysis && (
          <>
            <StatRow
              items={[
                { label: 'Total Revenue', value: formatMoney(analysis.total_revenue, currency), tone: 'accent' },
                { label: 'Drink Revenue', value: formatMoney(analysis.drink_revenue, currency) },
                { label: 'Food Revenue', value: formatMoney(analysis.food_revenue, currency) },
                { label: 'Orders', value: String(analysis.orders_count) },
                { label: 'Average Bill', value: formatMoney(analysis.avg_bill, currency) },
              ]}
            />

            <StatRow
              items={[
                {
                  label: 'Inventory Value (Cost)',
                  value: formatMoney(analysis.inventory_value_cost, currency),
                  subtitle: `Retail: ${formatMoney(analysis.inventory_value_retail, currency)}`,
                },
                {
                  label: 'Inventory Consumed',
                  value: formatMoney(analysis.inventory_consumed_cost, currency),
                  subtitle: `${formatQty(analysis.inventory_consumed_qty)} units sold`,
                },
                {
                  label: 'Drink Gross Margin',
                  value: `${(analysis.drink_gross_margin_bp / 100).toFixed(1)}%`,
                  tone: 'accent',
                },
                {
                  label: 'Voids',
                  value: formatMoney(analysis.voids_value, currency),
                  subtitle: `${analysis.voids_count} item(s)`,
                  tone: analysis.voids_count > 0 ? 'danger' : 'default',
                },
                {
                  label: 'Discounts',
                  value: formatMoney(analysis.discounts_total, currency),
                },
              ]}
            />

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-10">
              <BarChart
                title="Top 10 Drinks"
                data={analysis.top_drinks.map((d) => ({
                  label: d.name,
                  value: d.amount,
                  displayValue: formatMoney(d.amount),
                  meta: `${d.count}`,
                }))}
              />
              <BarChart
                title="Top 10 Food"
                data={analysis.top_food.map((f) => ({
                  label: f.name,
                  value: f.amount,
                  displayValue: formatMoney(f.amount),
                  meta: `${f.count}`,
                }))}
              />
            </div>

            <BarChart
              title="Revenue by Hour"
              data={analysis.revenue_by_hour.map((h) => ({
                label: h.name,
                value: h.amount,
                displayValue: formatMoney(h.amount, currency),
                meta: `${h.count}`,
              }))}
            />
          </>
        )}

        {subTab === 'reconciliation' && reconciliation && (
          <>
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3 flex-wrap">
                <Segmented
                  value={recScope}
                  onChange={setRecScope}
                  options={[
                    { value: 'drink', label: 'Bar Drinks' },
                    { value: 'all', label: 'All Tracked Stock' },
                  ]}
                />
                <div className="flex items-center gap-1.5 flex-wrap">
                  <Button
                    variant="secondary"
                    onClick={() => {
                      const prev = shiftCustomWeekRange(dateFrom, -1);
                      setDateFrom(prev.from);
                      setDateTo(prev.to);
                    }}
                    className="h-10 px-2.5 text-[13px]"
                    title="Step back 1 full week"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    Prev Week
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      const prev = lastCompletedWeekRange();
                      setDateFrom(prev.from);
                      setDateTo(prev.to);
                    }}
                    className="h-10 px-3 text-[13px]"
                  >
                    Last Week (Mon–Sun)
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setDateFrom(startOfWeekStr());
                      setDateTo(todayDateStr());
                    }}
                    className="h-10 px-3 text-[13px]"
                  >
                    This Week
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      const next = shiftCustomWeekRange(dateFrom, 1);
                      setDateFrom(next.from);
                      setDateTo(next.to);
                    }}
                    className="h-10 px-2.5 text-[13px]"
                    title="Step forward 1 full week"
                  >
                    Next Week
                    <ChevronRight className="w-4 h-4" />
                  </Button>
                </div>
              </div>

              <Button
                variant="primary"
                onClick={async () => {
                  try {
                    await api.exportStockReconciliationExcel({
                      date_from: dateFrom,
                      date_to: dateTo,
                      scope: recScope,
                    });
                    onToast('Bar stock reconciliation Excel saved (2 sheets).', 'info', {
                      actionLabel: 'Open Folder',
                      onAction: () => void api.openExportsFolder(),
                    });
                  } catch (e) {
                    onToast(extractError(e), 'error');
                  }
                }}
              >
                <FileSpreadsheet className="w-4 h-4" />
                Export Reconciliation Excel
              </Button>
            </div>

            <div className="text-[14px] text-ink-2">
              Audit Period:{' '}
              <strong className="text-ink tabular-nums">
                {formatDateWithWeekday(reconciliation.date_from)}
              </strong>{' '}
              to{' '}
              <strong className="text-ink tabular-nums">
                {formatDateWithWeekday(reconciliation.date_to)}
              </strong>{' '}
              <span className="tabular-nums">
                ({countInclusiveDays(reconciliation.date_from, reconciliation.date_to)} day(s))
              </span>{' '}
              · <strong className="text-ink tabular-nums">{reconciliation.items_count}</strong> tracked item(s) ·{' '}
              <strong className="text-ink tabular-nums">{reconciliation.counted_items_count}</strong> with physical count posted
            </div>

            <StatRow
              items={[
                {
                  label: 'Settled Sales',
                  value: formatMoney(reconciliation.total_actual_sales_net, currency),
                  subtitle: `${formatQty(reconciliation.total_sold_qty)} units sold`,
                  tone: 'accent',
                },
                {
                  label: 'Closing Stock Value',
                  value: formatMoney(reconciliation.total_closing_cost_value, currency),
                  subtitle: `${formatQty(reconciliation.total_actual_closing_qty)} units on hand`,
                },
                {
                  label: 'Variance (Cost)',
                  value: `${reconciliation.total_variance_cost_value > 0 ? '+' : ''}${formatMoney(reconciliation.total_variance_cost_value, currency)}`,
                  subtitle: `${reconciliation.total_variance_qty > 0 ? '+' : ''}${formatQty(reconciliation.total_variance_qty)} units`,
                  tone: reconciliation.total_variance_cost_value < 0 ? 'danger' : 'default',
                },
                {
                  label: 'Variance (Retail)',
                  value: `${reconciliation.total_variance_retail_value > 0 ? '+' : ''}${formatMoney(reconciliation.total_variance_retail_value, currency)}`,
                  subtitle: `${reconciliation.shortage_items_count} shortage item(s)`,
                  tone: reconciliation.total_variance_retail_value < 0 ? 'danger' : 'default',
                },
              ]}
            />

            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                <thead className="border-b border-hairline">
                  <tr className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                    <th className="py-3 text-left">Item</th>
                    <th className="py-3 text-left">Category</th>
                    <th className="py-3 text-right">Opening</th>
                    <th className="py-3 text-right">Restocked</th>
                    <th className="py-3 text-right">Net Sold</th>
                    <th className="py-3 text-right">Adj</th>
                    <th className="py-3 text-right">Expected</th>
                    <th className="py-3 text-right">Actual</th>
                    <th className="py-3 text-right">Variance</th>
                    <th className="py-3 text-right">Settled Sales</th>
                    <th className="py-3 text-right">Var (Cost)</th>
                    <th className="py-3 text-right">Var (Retail)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {reconciliation.rows.length === 0 ? (
                    <tr>
                      <td colSpan={12} className="py-10 text-center text-[15px] text-ink-2">
                        No stock-tracked items found for this scope. Enable Stock Tracking on items in Inventory to audit them here.
                      </td>
                    </tr>
                  ) : (
                    reconciliation.rows.map((row) => (
                      <tr key={row.menu_item_id} className="hover:bg-fill">
                        <td className="py-3 text-[15px] font-medium text-ink">
                          <div>{row.item_name}</div>
                          <div className="text-[12px] text-ink-2">
                            {row.unit}
                            {row.has_physical_count ? ' · Counted' : ' · No count yet'}
                          </div>
                        </td>
                        <td className="py-3 text-[14px] text-ink-2">{row.category_name}</td>
                        <td className="py-3 text-right text-[14px] tabular-nums text-ink">
                          {formatQty(row.opening_qty)}
                        </td>
                        <td className="py-3 text-right text-[14px] tabular-nums text-ink">
                          {row.restocked_qty > 0 ? `+${formatQty(row.restocked_qty)}` : '0'}
                        </td>
                        <td className="py-3 text-right text-[14px] tabular-nums text-ink font-medium">
                          {formatQty(row.sold_qty)}
                        </td>
                        <td className="py-3 text-right text-[14px] tabular-nums text-ink-2">
                          {row.adjusted_qty === 0
                            ? '0'
                            : `${row.adjusted_qty > 0 ? '+' : ''}${formatQty(row.adjusted_qty)}`}
                        </td>
                        <td className="py-3 text-right text-[14px] tabular-nums text-ink">
                          {formatQty(row.expected_closing_qty)}
                        </td>
                        <td className="py-3 text-right text-[14px] tabular-nums font-semibold text-ink">
                          {formatQty(row.actual_closing_qty)}
                        </td>
                        <td
                          className={`py-3 text-right text-[14px] tabular-nums font-semibold ${
                            row.variance_qty < 0
                              ? 'text-danger-ink'
                              : row.variance_qty > 0
                                ? 'text-accent-ink'
                                : 'text-ink-2'
                          }`}
                        >
                          {row.variance_qty === 0
                            ? '0'
                            : `${row.variance_qty > 0 ? '+' : ''}${formatQty(row.variance_qty)}`}
                        </td>
                        <td className="py-3 text-right text-[14px] tabular-nums text-ink">
                          {formatMoney(row.actual_sales_net)}
                        </td>
                        <td
                          className={`py-3 text-right text-[14px] tabular-nums ${
                            row.variance_cost_value < 0 ? 'text-danger-ink font-semibold' : 'text-ink-2'
                          }`}
                        >
                          {row.variance_cost_value === 0
                            ? '0'
                            : `${row.variance_cost_value > 0 ? '+' : ''}${formatMoney(row.variance_cost_value)}`}
                        </td>
                        <td
                          className={`py-3 text-right text-[14px] tabular-nums ${
                            row.variance_retail_value < 0 ? 'text-danger-ink font-semibold' : 'text-ink-2'
                          }`}
                        >
                          {row.variance_retail_value === 0
                            ? '0'
                            : `${row.variance_retail_value > 0 ? '+' : ''}${formatMoney(row.variance_retail_value)}`}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                {reconciliation.rows.length > 0 && (
                  <tfoot className="border-t-2 border-hairline">
                    <tr className="text-[14px] font-semibold text-ink tabular-nums">
                      <td colSpan={2} className="py-3.5">
                        Total ({reconciliation.rows.length} items)
                      </td>
                      <td className="py-3.5 text-right">{formatQty(reconciliation.total_opening_qty)}</td>
                      <td className="py-3.5 text-right">
                        {reconciliation.total_restocked_qty > 0
                          ? `+${formatQty(reconciliation.total_restocked_qty)}`
                          : '0'}
                      </td>
                      <td className="py-3.5 text-right">{formatQty(reconciliation.total_sold_qty)}</td>
                      <td className="py-3.5 text-right text-ink-2">—</td>
                      <td className="py-3.5 text-right">
                        {formatQty(reconciliation.total_expected_closing_qty)}
                      </td>
                      <td className="py-3.5 text-right">
                        {formatQty(reconciliation.total_actual_closing_qty)}
                      </td>
                      <td
                        className={`py-3.5 text-right ${
                          reconciliation.total_variance_qty < 0
                            ? 'text-danger-ink'
                            : reconciliation.total_variance_qty > 0
                              ? 'text-accent-ink'
                              : ''
                        }`}
                      >
                        {reconciliation.total_variance_qty === 0
                          ? '0'
                          : `${reconciliation.total_variance_qty > 0 ? '+' : ''}${formatQty(reconciliation.total_variance_qty)}`}
                      </td>
                      <td className="py-3.5 text-right">
                        {formatMoney(reconciliation.total_actual_sales_net)}
                      </td>
                      <td
                        className={`py-3.5 text-right ${
                          reconciliation.total_variance_cost_value < 0 ? 'text-danger-ink' : ''
                        }`}
                      >
                        {formatMoney(reconciliation.total_variance_cost_value)}
                      </td>
                      <td
                        className={`py-3.5 text-right ${
                          reconciliation.total_variance_retail_value < 0 ? 'text-danger-ink' : ''
                        }`}
                      >
                        {formatMoney(reconciliation.total_variance_retail_value)}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </>
        )}

        {subTab === 'shifts' && (
          <div>
            <table className="w-full border-collapse">
              <thead className="border-b border-hairline">
                <tr className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                  <th className="py-3 text-left">Shift</th>
                  <th className="py-3 text-left">Lane</th>
                  <th className="py-3 text-left">Opened</th>
                  <th className="py-3 text-left">Closed</th>
                  <th className="py-3 text-right">Float</th>
                  <th className="py-3 text-right">Expected Cash</th>
                  <th className="py-3 text-right">Counted Cash</th>
                  <th className="py-3 text-right">Variance</th>
                  <th className="py-3 text-right">Report</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {shifts.map((sh) => {
                  const variance =
                    sh.counted_cash !== null && sh.expected_cash !== null
                      ? sh.counted_cash - sh.expected_cash
                      : null;
                  return (
                    <tr key={sh.id} className="hover:bg-fill">
                      <td className="py-3.5 text-[15px] font-semibold text-ink tabular-nums">
                        #{sh.id}{' '}
                        {sh.closed_at === null && (
                          <span className="ml-2 text-[12px] font-semibold text-accent-ink uppercase">
                            Open
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 text-[14px] text-ink-2">{sh.lane_name || 'Main Till'}</td>
                      <td className="py-3.5 text-[14px] text-ink">
                        {sh.opened_by_name} ·{' '}
                        <span className="text-ink-2 tabular-nums">
                          {formatDateTimeShort(sh.opened_at)}
                        </span>
                      </td>
                      <td className="py-3.5 text-[14px] text-ink-2">
                        {sh.closed_at
                          ? `${sh.closed_by_name} · ${formatDateTimeShort(sh.closed_at)}`
                          : 'Active'}
                      </td>
                      <td className="py-3.5 text-right text-[14px] tabular-nums">
                        {formatMoney(sh.opening_float)}
                      </td>
                      <td className="py-3.5 text-right text-[14px] tabular-nums">
                        {sh.expected_cash !== null ? formatMoney(sh.expected_cash) : '—'}
                      </td>
                      <td className="py-3.5 text-right text-[14px] tabular-nums">
                        {sh.counted_cash !== null ? formatMoney(sh.counted_cash) : '—'}
                      </td>
                      <td
                        className={`py-3.5 text-right text-[14px] font-semibold tabular-nums ${
                          variance === null
                            ? 'text-ink-3'
                            : variance < 0
                              ? 'text-danger-ink'
                              : variance > 0
                                ? 'text-accent-ink'
                                : 'text-ink'
                        }`}
                      >
                        {variance !== null
                          ? `${variance > 0 ? '+' : ''}${formatMoney(variance)}`
                          : '—'}
                      </td>
                      <td className="py-2 text-right">
                        <Button variant="ghost" onClick={() => void inspectShift(sh.id)}>
                          View {sh.closed_at ? 'Z' : 'X'}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {shifts.length === 0 && (
              <div className="py-16 text-center text-ink-2 text-[15px]">No shifts recorded yet.</div>
            )}
          </div>
        )}
      </div>

      {/* Shift X/Z Report Detail Sheet */}
      <Sheet
        open={selectedShiftReport !== null}
        title={
          selectedShiftReport
            ? `${selectedShiftReport.report_type} · Shift #${selectedShiftReport.shift.id}`
            : ''
        }
        subtitle={
          selectedShiftReport
            ? `${selectedShiftReport.shift.opened_by_name} · ${formatDateTimeShort(selectedShiftReport.shift.opened_at)}`
            : ''
        }
        onClose={() => setSelectedShiftReport(null)}
        footer={
          selectedShiftReport && (
            <Button
              variant="primary"
              size="lg"
              fullWidth
              onClick={() =>
                api
                  .printShiftReport(selectedShiftReport.shift.id)
                  .then(() => onToast(`${selectedShiftReport.report_type} sent to printer.`))
                  .catch((e) => onToast(extractError(e), 'error'))
              }
            >
              <Printer className="w-4 h-4" />
              Print {selectedShiftReport.report_type}
            </Button>
          )
        }
      >
        {selectedShiftReport && (
          <div className="space-y-5">
            <div className="divide-y divide-hairline border-y border-hairline text-[15px]">
              <ShiftRow label="Opening Float" value={formatMoney(selectedShiftReport.shift.opening_float, currency)} />
              <ShiftRow label="Cash Sales" value={formatMoney(selectedShiftReport.cash_sales, currency)} />
              <ShiftRow label="Safe Drops" value={`-${formatMoney(selectedShiftReport.total_safe_drops, currency)}`} />
              <ShiftRow label="Payouts" value={`-${formatMoney(selectedShiftReport.total_payouts, currency)}`} />
              <ShiftRow label="Expected Cash" value={formatMoney(selectedShiftReport.expected_cash, currency)} bold />
              {selectedShiftReport.counted_cash !== null && (
                <ShiftRow label="Counted Cash" value={formatMoney(selectedShiftReport.counted_cash, currency)} bold />
              )}
              {selectedShiftReport.cash_variance !== null && (
                <ShiftRow
                  label="Cash Variance"
                  value={formatMoney(selectedShiftReport.cash_variance, currency)}
                  bold
                  danger={selectedShiftReport.cash_variance < 0}
                />
              )}
              <ShiftRow label="Total Sales" value={formatMoney(selectedShiftReport.total_sales, currency)} bold />
              <ShiftRow label="Settled Orders" value={String(selectedShiftReport.orders_count)} />
              <ShiftRow label="Discounts" value={formatMoney(selectedShiftReport.discount_total, currency)} />
              <ShiftRow
                label="Voided Items"
                value={`${selectedShiftReport.voided_items_count} (${formatMoney(selectedShiftReport.voided_items_value, currency)})`}
              />
            </div>

            {selectedShiftReport.method_totals.length > 0 && (
              <div>
                <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-2">
                  Payment Methods
                </div>
                <div className="divide-y divide-hairline border-y border-hairline">
                  {selectedShiftReport.method_totals.map((m) => (
                    <ShiftRow
                      key={m.name}
                      label={`${m.name} (${m.count})`}
                      value={formatMoney(m.amount, currency)}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Sheet>
    </div>
  );
};

const SalesGroupTable: React.FC<{
  title: string;
  rows: SalesReport['drinks'];
}> = ({ title, rows }) => (
  <table className="w-full border-collapse">
    <thead className="border-y border-hairline">
      <tr className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
        <th className="py-2.5 text-left">Item</th>
        <th className="py-2.5 text-left">Category</th>
        <th className="py-2.5 text-right">Unit Price</th>
        <th className="py-2.5 text-right">Units Sold</th>
        <th className="py-2.5 text-right">Gross</th>
        <th className="py-2.5 text-right">Discounts</th>
        <th className="py-2.5 text-right">Net</th>
      </tr>
    </thead>
    <tbody className="divide-y divide-hairline">
      {rows.length === 0 ? (
        <tr>
          <td colSpan={7} className="py-6 text-[14px] text-ink-2">
            No {title.toLowerCase()} sold in this period.
          </td>
        </tr>
      ) : (
        rows.map((r, idx) => (
          <tr key={idx} className="hover:bg-fill">
            <td className="py-3 text-[15px] font-medium text-ink">{r.item_name}</td>
            <td className="py-3 text-[14px] text-ink-2">{r.category_name}</td>
            <td className="py-3 text-right text-[14px] tabular-nums text-ink">
              {formatMoney(r.unit_price)}
            </td>
            <td className="py-3 text-right text-[14px] tabular-nums text-ink">
              {formatQty(r.units_sold)}
            </td>
            <td className="py-3 text-right text-[14px] tabular-nums text-ink">
              {formatMoney(r.gross)}
            </td>
            <td className="py-3 text-right text-[14px] tabular-nums text-ink-2">
              {r.discounts > 0 ? `-${formatMoney(r.discounts)}` : '0'}
            </td>
            <td className="py-3 text-right text-[15px] font-semibold tabular-nums text-ink">
              {formatMoney(r.net)}
            </td>
          </tr>
        ))
      )}
    </tbody>
  </table>
);

const ShiftRow: React.FC<{ label: string; value: string; bold?: boolean; danger?: boolean }> = ({
  label,
  value,
  bold,
  danger,
}) => (
  <div className="py-2.5 flex justify-between">
    <span className={bold ? 'font-semibold text-ink' : 'text-ink-2'}>{label}</span>
    <span className={`tabular-nums ${danger ? 'text-danger-ink font-semibold' : bold ? 'font-semibold text-ink' : 'text-ink'}`}>
      {value}
    </span>
  </div>
);
