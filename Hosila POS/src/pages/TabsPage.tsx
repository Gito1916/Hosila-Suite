import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  GitMerge,
  MoreHorizontal,
  Plus,
  Printer,
  Scissors,
  Search,
  Trash2,
} from 'lucide-react';
import {
  OrderDetail,
  OrderItemRecord,
  OrderSummary,
  PaymentMethod,
  StaffUser,
  TaxRule,
} from '../lib/types';
import { api, extractError, hasPerm } from '../lib/api';
import { formatMoney } from '../lib/money';
import { formatAge, formatQty, formatTimeShort, minutesSince, tabLabel } from '../lib/format';
import { Button } from '../components/Button';
import { Sheet } from '../components/Sheet';
import { Modal } from '../components/Modal';
import { SelectSheet } from '../components/SelectSheet';
import { ApproverPinModal } from '../components/ApproverPinModal';
import { PaymentCommitPayload, PaymentSheet } from './PaymentSheet';

interface TabsPageProps {
  openTabs: OrderSummary[];
  staff: StaffUser[];
  paymentMethods: PaymentMethod[];
  taxes: TaxRule[];
  settings: Record<string, string>;
  user: StaffUser;
  currency: string;
  onAddItemsToTab: (orderId: number) => void;
  onChanged: () => Promise<void>;
  onToast: (msg: string, kind?: 'info' | 'error') => void;
}

export const TabsPage: React.FC<TabsPageProps> = ({
  openTabs,
  staff,
  paymentMethods,
  taxes,
  settings,
  user,
  currency,
  onAddItemsToTab,
  onChanged,
  onToast,
}) => {
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(openTabs[0]?.id ?? null);
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  const [settleOpen, setSettleOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [docketModalOpen, setDocketModalOpen] = useState(false);
  const [voidTarget, setVoidTarget] = useState<OrderItemRecord | null>(null);

  // Transfer form
  const [trTable, setTrTable] = useState('');
  const [trCust, setTrCust] = useState('');
  const [trWaiter, setTrWaiter] = useState<number | null>(null);

  // Split form
  const [splitQtys, setSplitQtys] = useState<Record<number, number>>({});
  const [splitTable, setSplitTable] = useState('');
  const [splitCust, setSplitCust] = useState('');

  const [busy, setBusy] = useState(false);

  const tabAgeWarnMins = Number(settings.tab_age_warning_minutes || 90);
  const waiters = useMemo(
    () => staff.filter((s) => s.active && s.role_name.toLowerCase() === 'waiter'),
    [staff],
  );

  const filteredTabs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return openTabs;
    return openTabs.filter(
      (t) =>
        t.table_no.toLowerCase().includes(q) ||
        t.customer_name.toLowerCase().includes(q) ||
        t.waiter_name.toLowerCase().includes(q) ||
        t.number.toLowerCase().includes(q),
    );
  }, [openTabs, search]);

  useEffect(() => {
    if (selectedId !== null && !openTabs.some((t) => t.id === selectedId)) {
      setSelectedId(openTabs[0]?.id ?? null);
    } else if (selectedId === null && openTabs.length > 0) {
      setSelectedId(openTabs[0].id);
    }
  }, [openTabs, selectedId]);

  const loadDetail = async (id: number | null) => {
    if (id === null) {
      setDetail(null);
      return;
    }
    try {
      const d = await api.getOrderDetail(id);
      setDetail(d);
    } catch {
      setDetail(null);
    }
  };

  useEffect(() => {
    void loadDetail(selectedId);
  }, [selectedId, openTabs]);

  const canSettle = hasPerm(user, 'settle');
  const canPrint = hasPerm(user, 'print_bill');
  const canManage = hasPerm(user, 'tab_manage');

  const handlePrintBill = async () => {
    if (!detail) return;
    try {
      await api.printTabBill(detail.order.id);
      onToast(`Unsettled bill for ${detail.order.number} sent to printer.`);
    } catch (e) {
      onToast(extractError(e), 'error');
    }
  };

  const handleSettle = async (payload: PaymentCommitPayload) => {
    if (!detail) return;
    setBusy(true);
    try {
      await api.settleTab({
        order_id: detail.order.id,
        payments: payload.payments,
        discount_total: payload.discount_total,
        discount_reason: payload.discount_reason,
        approver_pin: payload.approver_pin,
      });
      setSettleOpen(false);
      await onChanged();
      onToast(`Tab ${detail.order.number} settled · PAID receipt printed.`);
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const openTransfer = () => {
    if (!detail) return;
    setTrTable(detail.order.table_no);
    setTrCust(detail.order.customer_name);
    setTrWaiter(detail.order.waiter_id);
    setMoreOpen(false);
    setTransferOpen(true);
  };

  const handleTransfer = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const updated = await api.transferTab({
        order_id: detail.order.id,
        table_no: trTable.trim(),
        customer_name: trCust.trim(),
        waiter_id: trWaiter ?? undefined,
      });
      setDetail(updated);
      setTransferOpen(false);
      await onChanged();
      onToast('Tab updated.');
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleMerge = async (sourceId: number) => {
    if (!detail) return;
    setBusy(true);
    try {
      const updated = await api.mergeTabs(detail.order.id, sourceId);
      setDetail(updated);
      setMergeOpen(false);
      await onChanged();
      onToast('Tabs merged.');
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const openSplit = () => {
    if (!detail) return;
    setSplitQtys({});
    setSplitTable('');
    setSplitCust('');
    setMoreOpen(false);
    setSplitOpen(true);
  };

  const handleSplit = async () => {
    if (!detail) return;
    const selections = Object.entries(splitQtys)
      .filter(([, q]) => q > 0)
      .map(([id, qty]) => ({ order_item_id: Number(id), qty }));
    if (selections.length === 0) {
      onToast('Select at least one item to split.', 'error');
      return;
    }
    setBusy(true);
    try {
      const created = await api.splitTab({
        source_order_id: detail.order.id,
        selections,
        new_table_no: splitTable.trim() || undefined,
        new_customer_name: splitCust.trim() || undefined,
      });
      setSplitOpen(false);
      await onChanged();
      setSelectedId(created.order.id);
      onToast(`Split created tab ${created.order.number}.`);
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleVoidItem = async (pin: string, reason: string) => {
    if (!detail || !voidTarget) return;
    const updated = await api.voidOrderItem({
      order_id: detail.order.id,
      order_item_id: voidTarget.id,
      reason,
      approver_pin: pin,
    });
    setDetail(updated);
    await onChanged();
    onToast(`Voided ${voidTarget.name}. Drink stock returned if tracked.`);
  };

  const otherOpenTabs = openTabs.filter((t) => t.id !== detail?.order.id);

  return (
    <div className="h-full w-full flex bg-canvas">
      {/* Left Master List (420px) */}
      <div className="w-[420px] shrink-0 border-r border-hairline flex flex-col">
        <div className="px-6 py-4 border-b border-hairline space-y-3 shrink-0">
          <div className="flex items-baseline justify-between">
            <h1 className="text-[28px] font-semibold text-ink">Open Tabs</h1>
            <span className="text-[14px] text-ink-2 tabular-nums">{openTabs.length} open</span>
          </div>
          <div className="relative">
            <Search className="w-5 h-5 text-ink-3 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search table, guest, waiter..."
              className="pos-input pl-11"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {filteredTabs.length === 0 ? (
            <div className="py-16 px-6 text-center text-ink-2 text-[15px]">
              No open tabs right now.
            </div>
          ) : (
            <div className="divide-y divide-hairline">
              {filteredTabs.map((t) => {
                const selected = t.id === selectedId;
                const overdue = minutesSince(t.opened_at) >= tabAgeWarnMins;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedId(t.id)}
                    className={`w-full px-6 py-4 flex items-center justify-between gap-3 text-left cursor-pointer press-feedback ${
                      selected
                        ? 'bg-fill border-l-[3px] border-l-accent'
                        : 'hover:bg-fill'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-[17px] font-medium text-ink truncate">
                        {tabLabel(t.table_no, t.customer_name, t.number)}
                      </div>
                      <div className="text-[14px] text-ink-2 flex items-center gap-1.5 mt-0.5 truncate">
                        <span>{t.waiter_name}</span>
                        <span>·</span>
                        <span className="tabular-nums">{t.item_count} items</span>
                        <span>·</span>
                        <span className={overdue ? 'text-danger-ink font-semibold' : ''}>
                          {formatAge(t.opened_at)}
                        </span>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-[17px] font-semibold tabular-nums text-ink">
                        {formatMoney(t.total, currency)}
                      </div>
                      <div className="text-[12px] text-ink-2 tabular-nums">{t.number}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right Detail Pane */}
      <div className="flex-1 min-w-0 flex flex-col">
        {!detail ? (
          <div className="flex-1 flex items-center justify-center text-ink-2 text-[16px]">
            Select an open tab to inspect or settle.
          </div>
        ) : (
          <>
            {/* Tab Header */}
            <div className="px-8 py-5 border-b border-hairline flex items-start justify-between gap-4 shrink-0">
              <div>
                <div className="flex items-center gap-3">
                  <h2 className="text-[24px] font-semibold text-ink">
                    {tabLabel(detail.order.table_no, detail.order.customer_name, detail.order.number)}
                  </h2>
                  <span className="text-[13px] font-semibold uppercase tracking-[0.04em] text-danger-ink">
                    UNSETTLED
                  </span>
                </div>
                <div className="text-[14px] text-ink-2 mt-1 flex flex-wrap gap-x-4 gap-y-1">
                  <span>Order {detail.order.number}</span>
                  <span>Waiter: <strong className="text-ink font-medium">{detail.order.waiter_name}</strong></span>
                  <span>Cashier: <strong className="text-ink font-medium">{detail.order.cashier_name}</strong></span>
                  <span>Opened {formatTimeShort(detail.order.opened_at)} ({formatAge(detail.order.opened_at)})</span>
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                  Balance Due
                </div>
                <div className="text-[32px] font-bold text-ink tabular-nums leading-tight">
                  {formatMoney(detail.order.total, currency)}
                </div>
              </div>
            </div>

            {/* Rounds & Items */}
            <div className="flex-1 overflow-y-auto px-8 py-5 space-y-6">
              {detail.rounds.map((round) => (
                <div key={round.id}>
                  <div className="flex items-center justify-between pb-2 border-b border-hairline">
                    <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                      Round {round.round_no} · {formatTimeShort(round.placed_at)}
                    </div>
                    <div className="text-[13px] text-ink-2">
                      Waiter: {round.waiter_name} · Cashier: {round.placed_by_name}
                    </div>
                  </div>
                  <div className="divide-y divide-hairline">
                    {round.items.map((item) => (
                      <div
                        key={item.id}
                        className="py-3 flex items-center justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <div
                            className={`text-[16px] font-medium ${
                              item.voided ? 'line-through text-ink-3' : 'text-ink'
                            }`}
                          >
                            {formatQty(item.qty)} × {item.name}
                          </div>
                          {item.notes && !item.voided && (
                            <div className="text-[13px] text-accent-ink">note: {item.notes}</div>
                          )}
                          {item.voided && (
                            <div className="text-[13px] text-danger-ink">
                              Voided ({item.void_reason}) · Approved by {item.approved_by_name}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span
                            className={`text-[16px] font-medium tabular-nums ${
                              item.voided ? 'line-through text-ink-3' : 'text-ink'
                            }`}
                          >
                            {formatMoney(item.line_total)}
                          </span>
                          {!item.voided && (
                            <button
                              type="button"
                              onClick={() => setVoidTarget(item)}
                              title="Void item (Manager PIN)"
                              className="w-10 h-10 rounded-[8px] hover:bg-fill inline-flex items-center justify-center text-ink-2 hover:text-danger-ink cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}

              {/* Totals block */}
              <div className="pt-4 border-t border-hairline max-w-sm ml-auto space-y-1.5">
                <div className="flex justify-between text-[15px] text-ink-2">
                  <span>Subtotal</span>
                  <span className="tabular-nums text-ink">
                    {formatMoney(detail.order.subtotal, currency)}
                  </span>
                </div>
                {detail.order.discount_total > 0 && (
                  <div className="flex justify-between text-[15px] text-accent-ink">
                    <span>Discount</span>
                    <span className="tabular-nums">
                      -{formatMoney(detail.order.discount_total, currency)}
                    </span>
                  </div>
                )}
                {detail.order.tax_lines.map((t) => (
                  <div key={t.name} className="flex justify-between text-[14px] text-ink-2">
                    <span>
                      {t.name} {t.inclusive ? '(incl.)' : ''}
                    </span>
                    <span className="tabular-nums text-ink">{formatMoney(t.amount, currency)}</span>
                  </div>
                ))}
                <div className="flex justify-between text-[18px] font-semibold text-ink pt-2 border-t border-hairline">
                  <span>Total</span>
                  <span className="tabular-nums">{formatMoney(detail.order.total, currency)}</span>
                </div>
              </div>
            </div>

            {/* Bottom Action Bar */}
            <div className="px-8 py-4 border-t border-hairline flex items-center justify-between gap-3 shrink-0 bg-canvas">
              <div className="flex items-center gap-3">
                <Button variant="secondary" onClick={() => onAddItemsToTab(detail.order.id)}>
                  <Plus className="w-4 h-4" />
                  Add Items
                </Button>
                {canPrint && (
                  <Button variant="secondary" onClick={() => void handlePrintBill()}>
                    <Printer className="w-4 h-4" />
                    Print Bill
                  </Button>
                )}

                <div className="relative">
                  <Button variant="secondary" onClick={() => setMoreOpen((o) => !o)}>
                    <MoreHorizontal className="w-4 h-4" />
                    More
                  </Button>

                  {moreOpen && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setMoreOpen(false)} />
                      <div
                        className="absolute bottom-14 left-0 w-60 bg-canvas rounded-[12px] border border-hairline z-50 py-1.5"
                        style={{ boxShadow: '0 8px 32px rgba(0,0,0,0.12)' }}
                      >
                        {canManage && (
                          <>
                            <button
                              type="button"
                              onClick={openTransfer}
                              className="w-full h-12 px-4 flex items-center gap-3 text-[15px] text-ink hover:bg-fill cursor-pointer"
                            >
                              <ArrowRightLeft className="w-4 h-4 text-ink-2" />
                              Transfer Table / Waiter
                            </button>
                            <button
                              type="button"
                              disabled={otherOpenTabs.length === 0}
                              onClick={() => {
                                setMoreOpen(false);
                                setMergeOpen(true);
                              }}
                              className="w-full h-12 px-4 flex items-center gap-3 text-[15px] text-ink hover:bg-fill disabled:text-ink-3 cursor-pointer"
                            >
                              <GitMerge className="w-4 h-4 text-ink-2" />
                              Merge Another Tab
                            </button>
                            <button
                              type="button"
                              onClick={openSplit}
                              className="w-full h-12 px-4 flex items-center gap-3 text-[15px] text-ink hover:bg-fill cursor-pointer"
                            >
                              <Scissors className="w-4 h-4 text-ink-2" />
                              Split Tab
                            </button>
                          </>
                        )}
                        {canPrint && (
                          <button
                            type="button"
                            onClick={() => {
                              setMoreOpen(false);
                              setDocketModalOpen(true);
                            }}
                            className="w-full h-12 px-4 flex items-center gap-3 text-[15px] text-ink hover:bg-fill cursor-pointer"
                          >
                            <Printer className="w-4 h-4 text-ink-2" />
                            Reprint Docket
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>

              {canSettle && (
                <Button
                  variant="primary"
                  size="lg"
                  onClick={() => setSettleOpen(true)}
                  className="min-w-[200px]"
                >
                  Settle · {formatMoney(detail.order.total, currency)}
                </Button>
              )}
            </div>
          </>
        )}
      </div>

      {/* Settle Payment Sheet */}
      {detail && (
        <PaymentSheet
          open={settleOpen}
          title={`Settle ${detail.order.number}`}
          subtitle={tabLabel(detail.order.table_no, detail.order.customer_name, detail.order.number)}
          subtotalKobo={detail.order.subtotal}
          existingDiscountKobo={detail.order.discount_total}
          taxes={taxes}
          paymentMethods={paymentMethods}
          currency={currency}
          user={user}
          submitting={busy}
          onClose={() => setSettleOpen(false)}
          onConfirm={handleSettle}
        />
      )}

      {/* Transfer Sheet */}
      <Sheet
        open={transferOpen}
        title="Transfer Tab"
        subtitle="Update table, customer name, or assigned waiter"
        onClose={() => setTransferOpen(false)}
        footer={
          <Button variant="primary" size="lg" fullWidth disabled={busy} onClick={() => void handleTransfer()}>
            Save Changes
          </Button>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Table Number
            </label>
            <input
              type="text"
              value={trTable}
              onChange={(e) => setTrTable(e.target.value)}
              className="pos-input"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Customer Name
            </label>
            <input
              type="text"
              value={trCust}
              onChange={(e) => setTrCust(e.target.value)}
              className="pos-input"
            />
          </div>
          <SelectSheet
            label="Waiter"
            placeholder="Select waiter"
            sheetTitle="Assign Waiter"
            options={waiters.map((w) => ({ value: w.id, label: w.name }))}
            value={trWaiter}
            onChange={setTrWaiter}
          />
        </div>
      </Sheet>

      {/* Merge Sheet */}
      <Sheet
        open={mergeOpen}
        title="Merge Tab Into Current"
        subtitle="Choose another open tab whose rounds will move into this tab"
        onClose={() => setMergeOpen(false)}
      >
        <div className="divide-y divide-hairline">
          {otherOpenTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              disabled={busy}
              onClick={() => void handleMerge(t.id)}
              className="w-full py-4 px-2 flex items-center justify-between text-left hover:bg-fill cursor-pointer"
            >
              <div>
                <div className="text-[16px] font-medium text-ink">
                  {tabLabel(t.table_no, t.customer_name, t.number)}
                </div>
                <div className="text-[13px] text-ink-2">
                  {t.waiter_name} · {t.item_count} items
                </div>
              </div>
              <span className="text-[16px] font-semibold tabular-nums text-ink">
                {formatMoney(t.total, currency)}
              </span>
            </button>
          ))}
        </div>
      </Sheet>

      {/* Split Sheet */}
      {detail && (
        <Sheet
          open={splitOpen}
          title="Split Tab"
          subtitle="Select item quantities to move to a new tab"
          onClose={() => setSplitOpen(false)}
          footer={
            <Button variant="primary" size="lg" fullWidth disabled={busy} onClick={() => void handleSplit()}>
              Create Split Tab
            </Button>
          }
        >
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  New Table #
                </label>
                <input
                  type="text"
                  value={splitTable}
                  onChange={(e) => setSplitTable(e.target.value)}
                  placeholder="Optional"
                  className="pos-input"
                />
              </div>
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  New Guest Name
                </label>
                <input
                  type="text"
                  value={splitCust}
                  onChange={(e) => setSplitCust(e.target.value)}
                  placeholder="Optional"
                  className="pos-input"
                />
              </div>
            </div>

            <div className="divide-y divide-hairline border-t border-hairline">
              {detail.rounds
                .flatMap((r) => r.items)
                .filter((it) => !it.voided)
                .map((it) => {
                  const chosen = splitQtys[it.id] ?? 0;
                  return (
                    <div key={it.id} className="py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[15px] font-medium text-ink truncate">{it.name}</div>
                        <div className="text-[13px] text-ink-2 tabular-nums">
                          {formatQty(it.qty)} available · {formatMoney(it.unit_price)}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setSplitQtys((p) => ({ ...p, [it.id]: Math.max(0, chosen - 1) }))
                          }
                          className="w-10 h-10 rounded-full bg-fill text-ink font-semibold cursor-pointer"
                        >
                          −
                        </button>
                        <span className="w-8 text-center text-[15px] font-semibold tabular-nums">
                          {chosen}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setSplitQtys((p) => ({ ...p, [it.id]: Math.min(it.qty, chosen + 1) }))
                          }
                          className="w-10 h-10 rounded-full bg-fill text-ink font-semibold cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        </Sheet>
      )}

      {/* Reprint Docket Modal */}
      {detail && (
        <Modal
          open={docketModalOpen}
          title="Reprint Docket"
          subtitle="Choose which round to reprint"
          onClose={() => setDocketModalOpen(false)}
          maxWidth={420}
        >
          <div className="divide-y divide-hairline">
            {detail.rounds.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={async () => {
                  try {
                    await api.reprintDocket(detail.order.id, r.id);
                    setDocketModalOpen(false);
                    onToast(`Round ${r.round_no} docket sent to printer.`);
                  } catch (e) {
                    onToast(extractError(e), 'error');
                  }
                }}
                className="w-full py-4 px-2 flex items-center justify-between text-left hover:bg-fill cursor-pointer"
              >
                <div>
                  <div className="text-[16px] font-medium text-ink">Round {r.round_no}</div>
                  <div className="text-[13px] text-ink-2">
                    {formatTimeShort(r.placed_at)} · {r.waiter_name} ·{' '}
                    {r.items.filter((i) => !i.voided).length} items
                  </div>
                </div>
                <Printer className="w-5 h-5 text-ink-2" />
              </button>
            ))}
          </div>
        </Modal>
      )}

      {/* Void Item Approver PIN Modal */}
      <ApproverPinModal
        open={voidTarget !== null}
        title={`Void ${voidTarget?.name ?? ''}`}
        subtitle="Manager PIN and reason required. Tracked drink stock will be returned."
        requireReason
        reasonPlaceholder="e.g. Wrong item punched, guest cancelled"
        onClose={() => setVoidTarget(null)}
        onConfirm={handleVoidItem}
      />
    </div>
  );
};
