import React, { useEffect, useMemo, useState } from 'react';
import { Printer, RotateCcw, Search } from 'lucide-react';
import { OrderDetail, OrderSummary, PaymentMethod, StaffUser } from '../lib/types';
import { api, extractError } from '../lib/api';
import { formatMoney } from '../lib/money';
import {
  formatDateTimeShort,
  formatQty,
  tabLabel,
  todayDateStr,
} from '../lib/format';
import { Button } from '../components/Button';
import { SelectSheet } from '../components/SelectSheet';
import { ApproverPinModal } from '../components/ApproverPinModal';

interface HistoryPageProps {
  businessMode: 'restaurant' | 'retail' | 'hybrid';
  staff: StaffUser[];
  paymentMethods: PaymentMethod[];
  currency: string;
  onChanged: () => Promise<void>;
  onToast: (msg: string, kind?: 'info' | 'error') => void;
}

export const HistoryPage: React.FC<HistoryPageProps> = ({
  businessMode,
  staff,
  paymentMethods,
  currency,
  onChanged,
  onToast,
}) => {
  const [dateFrom, setDateFrom] = useState(todayDateStr());
  const [dateTo, setDateTo] = useState(todayDateStr());
  const [search, setSearch] = useState('');
  const [waiterId, setWaiterId] = useState<number | null>(null);
  const [methodId, setMethodId] = useState<number | null>(null);

  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [refundOpen, setRefundOpen] = useState(false);

  const waiters = useMemo(
    () => staff.filter((s) => s.role_name.toLowerCase() === 'waiter'),
    [staff],
  );

  const loadHistory = async () => {
    try {
      const list = await api.listOrderHistory({
        date_from: dateFrom,
        date_to: dateTo,
        search,
        waiter_id: waiterId,
        method_id: methodId,
      });
      setOrders(list);
      if (list.length > 0 && !list.some((o) => o.id === selectedId)) {
        setSelectedId(list[0].id);
      } else if (list.length === 0) {
        setSelectedId(null);
        setDetail(null);
      }
    } catch (e) {
      onToast(extractError(e), 'error');
    }
  };

  useEffect(() => {
    void loadHistory();
  }, [dateFrom, dateTo, search, waiterId, methodId]);

  useEffect(() => {
    if (selectedId === null) {
      setDetail(null);
      return;
    }
    api
      .getOrderDetail(selectedId)
      .then(setDetail)
      .catch(() => setDetail(null));
  }, [selectedId]);

  const handleReprint = async () => {
    if (!detail) return;
    try {
      await api.reprintReceipt(detail.order.id);
      const refreshed = await api.getOrderDetail(detail.order.id);
      setDetail(refreshed);
      onToast(`Reprint receipt for ${detail.order.number} sent to printer.`);
    } catch (e) {
      onToast(extractError(e), 'error');
    }
  };

  const handleRefund = async (pin: string, reason: string) => {
    if (!detail) return;
    const updated = await api.refundSettledOrder({
      order_id: detail.order.id,
      reason,
      approver_pin: pin,
    });
    setDetail(updated);
    await loadHistory();
    await onChanged();
    onToast(`Order ${detail.order.number} refunded. Drink stock returned.`);
  };

  return (
    <div className="h-full w-full flex flex-col bg-canvas">
      {/* Filter Bar */}
      <div className="px-6 py-3.5 border-b border-hairline flex flex-wrap items-center gap-3 shrink-0">
        <h1 className="text-[28px] font-semibold text-ink mr-2">History</h1>

        <div className="inline-flex items-center gap-1.5 shrink-0">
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

        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="w-4 h-4 text-ink-3 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Order #, table, or guest..."
            className="pos-input pl-11"
          />
        </div>

        {businessMode !== 'retail' && (
          <SelectSheet
            className="w-44"
            placeholder="All Waiters"
            sheetTitle="Filter by Waiter"
            options={waiters.map((w) => ({ value: w.id, label: w.name }))}
            value={waiterId}
            onChange={setWaiterId}
            allowClear
            onClear={() => setWaiterId(null)}
          />
        )}

        <SelectSheet
          className="w-44"
          placeholder="All Tenders"
          sheetTitle="Filter by Payment Method"
          options={paymentMethods.map((m) => ({ value: m.id, label: m.name }))}
          value={methodId}
          onChange={setMethodId}
          allowClear
          onClear={() => setMethodId(null)}
        />
      </div>

      {/* Master / Detail */}
      <div className="flex-1 min-h-0 flex">
        <div className="w-[420px] shrink-0 border-r border-hairline overflow-y-auto">
          {orders.length === 0 ? (
            <div className="py-16 px-6 text-center text-ink-2 text-[15px]">
              No settled orders in this period.
            </div>
          ) : (
            <div className="divide-y divide-hairline">
              {orders.map((o) => {
                const selected = o.id === selectedId;
                return (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => setSelectedId(o.id)}
                    className={`w-full px-6 py-4 flex items-center justify-between gap-3 text-left cursor-pointer press-feedback ${
                      selected ? 'bg-fill border-l-[3px] border-l-accent' : 'hover:bg-fill'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[16px] font-semibold text-ink tabular-nums">
                          {o.number}
                        </span>
                        {o.status !== 'settled' && (
                          <span className="text-[12px] font-semibold uppercase text-danger-ink">
                            {o.status}
                          </span>
                        )}
                      </div>
                      <div className="text-[14px] text-ink-2 truncate mt-0.5">
                        {tabLabel(o.table_no, o.customer_name, o.kind === 'quick' ? 'Quick Sale' : o.number)}
                        {o.waiter_name ? ` · ${o.waiter_name}` : o.lane_name ? ` · ${o.lane_name}` : ''}
                      </div>
                      <div className="text-[13px] text-ink-3 mt-0.5">
                        {formatDateTimeShort(o.settled_at ?? o.opened_at)} · {o.payment_summary || '—'}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div
                        className={`text-[17px] font-semibold tabular-nums ${
                          o.status === 'refunded' || o.status === 'void'
                            ? 'line-through text-ink-3'
                            : 'text-ink'
                        }`}
                      >
                        {formatMoney(o.total, currency)}
                      </div>
                      <div className="text-[12px] text-ink-2">{o.item_count} items</div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex-1 min-w-0 flex flex-col">
          {!detail ? (
            <div className="flex-1 flex items-center justify-center text-ink-2">
              Select a bill to view receipt and audit trail.
            </div>
          ) : (
            <>
              <div className="px-8 py-5 border-b border-hairline flex items-start justify-between shrink-0">
                <div>
                  <div className="flex items-center gap-3">
                    <h2 className="text-[24px] font-semibold text-ink tabular-nums">
                      {detail.order.number}
                    </h2>
                    <span
                      className={`text-[13px] font-semibold uppercase tracking-[0.04em] ${
                        detail.order.status === 'settled' ? 'text-accent-ink' : 'text-danger-ink'
                      }`}
                    >
                      {detail.order.status === 'settled' ? 'PAID' : detail.order.status.toUpperCase()}
                    </span>
                  </div>
                  <div className="text-[14px] text-ink-2 mt-1 flex flex-wrap gap-x-4 gap-y-1">
                    <span>{tabLabel(detail.order.table_no, detail.order.customer_name, detail.order.kind === 'quick' ? 'Quick Sale' : detail.order.number)}</span>
                    {detail.order.waiter_name && (
                      <span>Waiter: <strong className="text-ink font-medium">{detail.order.waiter_name}</strong></span>
                    )}
                    {detail.order.lane_name && (
                      <span>Lane: <strong className="text-ink font-medium">{detail.order.lane_name}</strong></span>
                    )}
                    <span>Cashier: <strong className="text-ink font-medium">{detail.order.cashier_name}</strong></span>
                    <span>{formatDateTimeShort(detail.order.settled_at ?? detail.order.opened_at)}</span>
                  </div>
                </div>
                <div className="text-[32px] font-bold text-ink tabular-nums">
                  {formatMoney(detail.order.total, currency)}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto px-8 py-5 space-y-6">
                {/* Items */}
                <div>
                  <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 pb-2 border-b border-hairline">
                    Items
                  </div>
                  <div className="divide-y divide-hairline">
                    {detail.rounds.flatMap((r) => r.items).map((it) => (
                      <div key={it.id} className="py-2.5 flex items-center justify-between">
                        <div>
                          <div className={it.voided ? 'line-through text-ink-3' : 'text-ink font-medium'}>
                            {formatQty(it.qty)} × {it.name}
                          </div>
                          {it.voided && (
                            <div className="text-[13px] text-danger-ink">
                              Voided: {it.void_reason} ({it.approved_by_name})
                            </div>
                          )}
                        </div>
                        <span className={`tabular-nums ${it.voided ? 'line-through text-ink-3' : 'text-ink'}`}>
                          {formatMoney(it.line_total)}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="pt-3 border-t border-hairline max-w-xs ml-auto space-y-1 text-[14px]">
                    <div className="flex justify-between text-ink-2">
                      <span>Subtotal</span>
                      <span className="tabular-nums text-ink">{formatMoney(detail.order.subtotal, currency)}</span>
                    </div>
                    {detail.order.discount_total > 0 && (
                      <div className="flex justify-between text-accent-ink">
                        <span>Discount</span>
                        <span className="tabular-nums">-{formatMoney(detail.order.discount_total, currency)}</span>
                      </div>
                    )}
                    {detail.order.tax_lines.map((t) => (
                      <div key={t.name} className="flex justify-between text-ink-2">
                        <span>{t.name}</span>
                        <span className="tabular-nums text-ink">{formatMoney(t.amount, currency)}</span>
                      </div>
                    ))}
                    <div className="flex justify-between font-semibold text-ink text-[16px] pt-1 border-t border-hairline">
                      <span>Total</span>
                      <span className="tabular-nums">{formatMoney(detail.order.total, currency)}</span>
                    </div>
                  </div>
                </div>

                {/* Payments */}
                {detail.payments.length > 0 && (
                  <div>
                    <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 pb-2 border-b border-hairline">
                      Payments
                    </div>
                    <div className="divide-y divide-hairline">
                      {detail.payments.map((p) => (
                        <div key={p.id} className="py-2.5 flex items-center justify-between text-[15px]">
                          <div>
                            <span className={p.refunded ? 'line-through text-ink-3' : 'text-ink font-medium'}>
                              {p.method_name}
                            </span>
                            {p.refunded && <span className="ml-2 text-[13px] text-danger-ink">Refunded</span>}
                            {p.change > 0 && (
                              <span className="ml-2 text-[13px] text-ink-2 tabular-nums">
                                (Tendered {formatMoney(p.tendered)} · Change {formatMoney(p.change)})
                              </span>
                            )}
                          </div>
                          <span className="tabular-nums font-medium">{formatMoney(p.amount, currency)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Audit trail */}
                {detail.audit_entries.length > 0 && (
                  <div>
                    <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 pb-2 border-b border-hairline">
                      Audit Trail
                    </div>
                    <div className="divide-y divide-hairline">
                      {detail.audit_entries.map((a) => (
                        <div key={a.id} className="py-2 text-[14px] flex items-center justify-between gap-4">
                          <div>
                            <span className="font-medium text-ink">{a.action}</span>
                            <span className="text-ink-2 ml-2">by {a.by_name || 'System'}</span>
                            {a.approved_by_name && (
                              <span className="text-ink-2 ml-1">(Approved by {a.approved_by_name})</span>
                            )}
                          </div>
                          <span className="text-ink-2 text-[13px] tabular-nums shrink-0">
                            {formatDateTimeShort(a.created_at)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="px-8 py-4 border-t border-hairline flex items-center justify-between shrink-0">
                <div>
                  {detail.order.status === 'settled' && (
                    <Button variant="danger" onClick={() => setRefundOpen(true)}>
                      <RotateCcw className="w-4 h-4" />
                      Refund / Void Bill
                    </Button>
                  )}
                </div>
                <Button variant="primary" onClick={() => void handleReprint()}>
                  <Printer className="w-4 h-4" />
                  Reprint Receipt
                </Button>
              </div>
            </>
          )}
        </div>
      </div>

      <ApproverPinModal
        open={refundOpen}
        title={`Refund ${detail?.order.number ?? ''}`}
        subtitle="Manager PIN and reason required. Payments will be reversed and tracked drink stock returned."
        requireReason
        reasonPlaceholder="e.g. Duplicate charge, customer refund"
        onClose={() => setRefundOpen(false)}
        onConfirm={handleRefund}
      />
    </div>
  );
};
