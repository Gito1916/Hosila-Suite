import React, { useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import { ShiftRecord, ShiftReport, StaffUser } from '../lib/types';
import { api, extractError, hasPerm } from '../lib/api';
import { formatMoney, parseMoneyToKobo } from '../lib/money';
import { formatDateTimeShort } from '../lib/format';
import { Sheet } from '../components/Sheet';
import { Button } from '../components/Button';
import { Segmented } from '../components/Segmented';

interface ShiftModalProps {
  open: boolean;
  onClose: () => void;
  activeShift: ShiftRecord | null;
  user: StaffUser;
  currency: string;
  onShiftChanged: () => Promise<void>;
  onToast: (msg: string, kind?: 'info' | 'error') => void;
}

export const ShiftModal: React.FC<ShiftModalProps> = ({
  open,
  onClose,
  activeShift,
  user,
  currency,
  onShiftChanged,
  onToast,
}) => {
  const [tab, setTab] = useState<'overview' | 'drop' | 'close'>('overview');
  const [floatStr, setFloatStr] = useState('0');
  const [dropKind, setDropKind] = useState<'safe_drop' | 'payout'>('safe_drop');
  const [dropAmount, setDropAmount] = useState('');
  const [dropReason, setDropReason] = useState('');
  const [countedCash, setCountedCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [forceClose, setForceClose] = useState(false);
  const [printZ, setPrintZ] = useState(true);
  const [xReport, setXReport] = useState<ShiftReport | null>(null);
  const [busy, setBusy] = useState(false);

  const canSeeX = hasPerm(user, 'x_report') || hasPerm(user, 'finance_reports');

  useEffect(() => {
    if (!open) return;
    setTab('overview');
    setForceClose(false);
    setCountedCash('');
    setCloseNotes('');
    setDropAmount('');
    setDropReason('');
    if (activeShift && canSeeX) {
      api
        .getShiftReport(activeShift.id)
        .then(setXReport)
        .catch(() => setXReport(null));
    } else {
      setXReport(null);
    }
  }, [open, activeShift, canSeeX]);

  const handleOpenShift = async () => {
    setBusy(true);
    try {
      await api.openShift(parseMoneyToKobo(floatStr));
      await onShiftChanged();
      onToast('Shift opened.');
      onClose();
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCashDrop = async () => {
    if (!activeShift) return;
    setBusy(true);
    try {
      await api.recordCashDrop({
        shift_id: activeShift.id,
        kind: dropKind,
        amount: parseMoneyToKobo(dropAmount),
        reason: dropReason,
      });
      setDropAmount('');
      setDropReason('');
      if (canSeeX) {
        const rep = await api.getShiftReport(activeShift.id);
        setXReport(rep);
      }
      onToast('Cash movement recorded.');
      setTab('overview');
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCloseShift = async () => {
    if (!activeShift) return;
    setBusy(true);
    try {
      await api.closeShift({
        shift_id: activeShift.id,
        counted_cash: parseMoneyToKobo(countedCash),
        notes: closeNotes,
        force_with_open_tabs: forceClose,
        print_z_report: printZ,
      });
      await onShiftChanged();
      onToast('Shift closed and Z-Report recorded.');
      onClose();
    } catch (e) {
      const msg = extractError(e);
      if (msg.toLowerCase().includes('open unsettled tab')) {
        setForceClose(true);
      }
      onToast(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      title={activeShift ? `Shift #${activeShift.id}` : 'Open Shift'}
      subtitle={
        activeShift
          ? `Opened by ${activeShift.opened_by_name} · ${formatDateTimeShort(activeShift.opened_at)}`
          : 'Start a cashier shift to track cash drawer and Z-report'
      }
      onClose={onClose}
      width={500}
    >
      {!activeShift ? (
        <div className="space-y-5">
          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Opening Cash Float ({currency})
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={floatStr}
              onChange={(e) => setFloatStr(e.target.value)}
              className="pos-input tabular-nums text-[20px] font-semibold"
              placeholder="0"
            />
          </div>
          <Button variant="primary" size="lg" fullWidth disabled={busy} onClick={handleOpenShift}>
            {busy ? 'Opening...' : 'Open Shift'}
          </Button>
        </div>
      ) : (
        <div className="space-y-6">
          <Segmented
            fullWidth
            value={tab}
            onChange={setTab}
            options={[
              { value: 'overview', label: 'X-Report' },
              { value: 'drop', label: 'Cash Drop' },
              { value: 'close', label: 'Close Shift' },
            ]}
          />

          {tab === 'overview' && (
            <div className="space-y-4">
              {xReport ? (
                <>
                  <div className="divide-y divide-hairline border-y border-hairline">
                    <Row label="Opening Float" value={formatMoney(xReport.shift.opening_float, currency)} />
                    <Row label="Cash Sales" value={formatMoney(xReport.cash_sales, currency)} />
                    <Row label="Safe Drops" value={`-${formatMoney(xReport.total_safe_drops, currency)}`} />
                    <Row label="Payouts" value={`-${formatMoney(xReport.total_payouts, currency)}`} />
                    <Row label="Expected Cash" value={formatMoney(xReport.expected_cash, currency)} bold />
                    <Row label="Total Sales" value={formatMoney(xReport.total_sales, currency)} bold />
                    <Row label="Settled Orders" value={String(xReport.orders_count)} />
                    <Row label="Open Tabs" value={String(xReport.open_tabs_count)} danger={xReport.open_tabs_count > 0} />
                    <Row
                      label="Voided Items"
                      value={`${xReport.voided_items_count} (${formatMoney(xReport.voided_items_value, currency)})`}
                    />
                  </div>
                  {xReport.method_totals.length > 0 && (
                    <div>
                      <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-2">
                        By Payment Method
                      </div>
                      <div className="divide-y divide-hairline border-y border-hairline">
                        {xReport.method_totals.map((m) => (
                          <Row
                            key={m.name}
                            label={`${m.name} (${m.count})`}
                            value={formatMoney(m.amount, currency)}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                  <Button
                    variant="secondary"
                    fullWidth
                    onClick={() =>
                      api
                        .printShiftReport(activeShift.id)
                        .then(() => onToast('X-Report sent to printer.'))
                        .catch((e) => onToast(extractError(e), 'error'))
                    }
                  >
                    <Printer className="w-4 h-4" />
                    Print X-Report
                  </Button>
                </>
              ) : (
                <p className="text-[15px] text-ink-2">
                  Shift is open. X-Report figures require supervisor or cashier X-Report permission.
                </p>
              )}
            </div>
          )}

          {tab === 'drop' && (
            <div className="space-y-4">
              <Segmented
                fullWidth
                value={dropKind}
                onChange={setDropKind}
                options={[
                  { value: 'safe_drop', label: 'Safe Drop' },
                  { value: 'payout', label: 'Cash Payout' },
                ]}
              />
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  Amount ({currency})
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={dropAmount}
                  onChange={(e) => setDropAmount(e.target.value)}
                  className="pos-input tabular-nums"
                  placeholder="0"
                />
              </div>
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  Reason
                </label>
                <input
                  type="text"
                  value={dropReason}
                  onChange={(e) => setDropReason(e.target.value)}
                  className="pos-input"
                  placeholder="e.g. Safe transfer, ice purchase"
                />
              </div>
              <Button variant="primary" size="lg" fullWidth disabled={busy} onClick={handleCashDrop}>
                Record {dropKind === 'safe_drop' ? 'Safe Drop' : 'Payout'}
              </Button>
            </div>
          )}

          {tab === 'close' && (
            <div className="space-y-4">
              {xReport && (
                <div className="py-3 border-y border-hairline flex items-center justify-between">
                  <span className="text-[15px] text-ink-2">Expected Cash in Drawer</span>
                  <span className="text-[20px] font-semibold text-ink tabular-nums">
                    {formatMoney(xReport.expected_cash, currency)}
                  </span>
                </div>
              )}
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  Counted Cash ({currency})
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={countedCash}
                  onChange={(e) => setCountedCash(e.target.value)}
                  className="pos-input tabular-nums text-[20px] font-semibold"
                  placeholder="0"
                />
              </div>
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  Notes (Optional)
                </label>
                <input
                  type="text"
                  value={closeNotes}
                  onChange={(e) => setCloseNotes(e.target.value)}
                  className="pos-input"
                  placeholder="End of shift remarks"
                />
              </div>
              <label className="flex items-center gap-3 h-12 cursor-pointer">
                <input
                  type="checkbox"
                  checked={printZ}
                  onChange={(e) => setPrintZ(e.target.checked)}
                  className="w-5 h-5 accent-[#6AD4B0]"
                />
                <span className="text-[15px] text-ink">Print Z-Report on 80mm printer</span>
              </label>
              {forceClose && (
                <div className="text-[14px] text-danger-ink">
                  Open tabs exist. Clicking Close Shift again will force-close this shift.
                </div>
              )}
              <Button variant="danger" size="lg" fullWidth disabled={busy} onClick={handleCloseShift}>
                {busy ? 'Closing...' : forceClose ? 'Force Close Shift & Z-Report' : 'Close Shift & Z-Report'}
              </Button>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
};

const Row: React.FC<{ label: string; value: string; bold?: boolean; danger?: boolean }> = ({
  label,
  value,
  bold,
  danger,
}) => (
  <div className="py-2.5 flex items-center justify-between text-[15px]">
    <span className={bold ? 'font-semibold text-ink' : 'text-ink-2'}>{label}</span>
    <span
      className={`tabular-nums ${
        danger ? 'text-danger-ink font-semibold' : bold ? 'font-semibold text-ink' : 'text-ink'
      }`}
    >
      {value}
    </span>
  </div>
);
