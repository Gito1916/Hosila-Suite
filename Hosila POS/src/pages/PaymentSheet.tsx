import React, { useEffect, useMemo, useState } from 'react';
import { Percent, Plus, Trash2 } from 'lucide-react';
import { PaymentMethod, StaffUser, TaxRule } from '../lib/types';
import { hasPerm } from '../lib/api';
import { computeTaxesClient, formatMoney, koboToInput, parseMoneyToKobo } from '../lib/money';
import { Sheet } from '../components/Sheet';
import { Button } from '../components/Button';
import { Keypad } from '../components/Keypad';
import { ApproverPinModal } from '../components/ApproverPinModal';

export interface PaymentCommitPayload {
  payments: Array<{ method_id: number; amount: number; tendered?: number }>;
  discount_total: number;
  discount_reason: string;
  approver_pin?: string;
}

interface PaymentSheetProps {
  open: boolean;
  title: string;
  subtitle?: string;
  subtotalKobo: number;
  existingDiscountKobo?: number;
  taxes: TaxRule[];
  paymentMethods: PaymentMethod[];
  currency: string;
  user: StaffUser;
  submitting: boolean;
  onClose: () => void;
  onConfirm: (payload: PaymentCommitPayload) => Promise<void>;
}

interface TenderEntry {
  key: number;
  method_id: number;
  method_name: string;
  method_type: string;
  amount: number; // applied toward bill (kobo)
  tendered: number; // cash handed over (kobo)
}

export const PaymentSheet: React.FC<PaymentSheetProps> = ({
  open,
  title,
  subtitle,
  subtotalKobo,
  existingDiscountKobo = 0,
  taxes,
  paymentMethods,
  currency,
  user,
  submitting,
  onClose,
  onConfirm,
}) => {
  const activeMethods = useMemo(
    () => paymentMethods.filter((m) => m.active),
    [paymentMethods],
  );

  const [selectedMethodId, setSelectedMethodId] = useState<number>(activeMethods[0]?.id ?? 0);
  const [amountInput, setAmountInput] = useState('');
  const [entries, setEntries] = useState<TenderEntry[]>([]);
  const [showDiscount, setShowDiscount] = useState(false);
  const [discountType, setDiscountType] = useState<'amount' | 'percent'>('amount');
  const [discountInput, setDiscountInput] = useState('');
  const [discountReason, setDiscountReason] = useState('');
  const [discountKobo, setDiscountKobo] = useState(existingDiscountKobo);
  const [approverPin, setApproverPin] = useState<string | undefined>(undefined);
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pendingCommit, setPendingCommit] = useState(false);

  const canDiscountDirectly = hasPerm(user, 'discount');

  const calc = useMemo(
    () => computeTaxesClient(taxes, subtotalKobo, discountKobo),
    [taxes, subtotalKobo, discountKobo],
  );

  useEffect(() => {
    if (!open) return;
    const first = activeMethods[0]?.id ?? 0;
    setSelectedMethodId(first);
    setEntries([]);
    setShowDiscount(false);
    setDiscountKobo(existingDiscountKobo);
    setDiscountInput(existingDiscountKobo > 0 ? koboToInput(existingDiscountKobo) : '');
    setDiscountReason('');
    setApproverPin(undefined);
    setPendingCommit(false);
    const initialCalc = computeTaxesClient(taxes, subtotalKobo, existingDiscountKobo);
    setAmountInput(koboToInput(initialCalc.total));
  }, [open, subtotalKobo, existingDiscountKobo, activeMethods, taxes]);

  const paidSoFar = entries.reduce((sum, e) => sum + e.amount, 0);
  const remaining = Math.max(0, calc.total - paidSoFar);
  const inputKobo = parseMoneyToKobo(amountInput);

  const selectedMethod = activeMethods.find((m) => m.id === selectedMethodId) ?? activeMethods[0];

  const applyDiscount = () => {
    let computed = 0;
    if (discountType === 'percent') {
      const pct = Math.min(100, Math.max(0, Number(discountInput) || 0));
      computed = Math.round((subtotalKobo * pct) / 100);
    } else {
      computed = Math.min(subtotalKobo, Math.max(0, parseMoneyToKobo(discountInput)));
    }
    setDiscountKobo(computed);
    setShowDiscount(false);
    const nextCalc = computeTaxesClient(taxes, subtotalKobo, computed);
    const nextRem = Math.max(0, nextCalc.total - paidSoFar);
    setAmountInput(koboToInput(nextRem));
  };

  const addSplitPayment = () => {
    if (!selectedMethod || inputKobo <= 0) return;
    const applied = Math.min(inputKobo, remaining);
    const tendered = selectedMethod.type === 'cash' ? Math.max(inputKobo, applied) : applied;
    if (applied <= 0 && calc.total > 0) return;

    const nextEntries: TenderEntry[] = [
      ...entries,
      {
        key: Date.now() + Math.random(),
        method_id: selectedMethod.id,
        method_name: selectedMethod.name,
        method_type: selectedMethod.type,
        amount: applied,
        tendered,
      },
    ];
    setEntries(nextEntries);
    const nextRemaining = Math.max(
      0,
      calc.total - nextEntries.reduce((s, e) => s + e.amount, 0),
    );
    setAmountInput(koboToInput(nextRemaining));
  };

  const removeEntry = (key: number) => {
    const next = entries.filter((e) => e.key !== key);
    setEntries(next);
    const nextRem = Math.max(0, calc.total - next.reduce((s, e) => s + e.amount, 0));
    setAmountInput(koboToInput(nextRem));
  };

  // Compute live change preview if user hits Pay directly without adding split first
  const singleShotChange =
    entries.length === 0 && selectedMethod?.type === 'cash' && inputKobo > calc.total
      ? inputKobo - calc.total
      : entries.reduce((sum, e) => sum + Math.max(0, e.tendered - e.amount), 0) +
        (remaining > 0 && selectedMethod?.type === 'cash' && inputKobo > remaining
          ? inputKobo - remaining
          : 0);

  const canComplete =
    calc.total === 0 ||
    paidSoFar >= calc.total ||
    (selectedMethod !== undefined && paidSoFar + inputKobo >= calc.total);

  const buildPayments = (): Array<{ method_id: number; amount: number; tendered?: number }> => {
    if (calc.total === 0) return [];
    const list = entries.map((e) => ({
      method_id: e.method_id,
      amount: e.amount,
      tendered: e.tendered,
    }));
    const rem = Math.max(0, calc.total - paidSoFar);
    if (rem > 0 && selectedMethod) {
      const tendered =
        selectedMethod.type === 'cash' ? Math.max(inputKobo, rem) : rem;
      list.push({
        method_id: selectedMethod.id,
        amount: rem,
        tendered,
      });
    }
    return list;
  };

  const executeConfirm = async (pinOverride?: string) => {
    const needsApproval =
      discountKobo > 0 && discountKobo !== existingDiscountKobo && !canDiscountDirectly;
    if (needsApproval && !pinOverride && !approverPin) {
      setPendingCommit(true);
      setPinModalOpen(true);
      return;
    }

    await onConfirm({
      payments: buildPayments(),
      discount_total: discountKobo,
      discount_reason: discountReason,
      approver_pin: pinOverride ?? approverPin,
    });
  };

  // Smart quick cash values based on remaining balance
  const quickCashValues = useMemo(() => {
    const remNaira = Math.ceil(remaining / 100);
    const candidates = new Set<number>([remNaira]);
    for (const step of [500, 1000, 2000, 5000, 10000, 20000]) {
      const rounded = Math.ceil(remNaira / step) * step;
      if (rounded > remNaira) candidates.add(rounded);
    }
    return Array.from(candidates)
      .sort((a, b) => a - b)
      .slice(0, 5)
      .map((n, idx) => ({
        label: idx === 0 ? 'Exact' : n.toLocaleString('en-US'),
        value: String(n),
      }));
  }, [remaining]);

  return (
    <>
      <Sheet
        open={open}
        title={title}
        subtitle={subtitle}
        onClose={onClose}
        width={500}
        footer={
          <Button
            variant="primary"
            size="lg"
            fullWidth
            disabled={!canComplete || submitting}
            onClick={() => void executeConfirm()}
          >
            {submitting
              ? 'Processing...'
              : calc.total === 0
                ? 'Confirm Complimentary Order'
                : `Confirm Payment · ${formatMoney(calc.total, currency)}`}
          </Button>
        }
      >
        <div className="space-y-5">
          {/* Bill Summary */}
          <div className="pb-4 border-b border-hairline space-y-1.5">
            <div className="flex justify-between text-[15px] text-ink-2">
              <span>Subtotal</span>
              <span className="tabular-nums text-ink">{formatMoney(subtotalKobo, currency)}</span>
            </div>
            {discountKobo > 0 && (
              <div className="flex justify-between text-[15px] text-accent-ink">
                <span>Discount {discountReason ? `(${discountReason})` : ''}</span>
                <span className="tabular-nums">-{formatMoney(discountKobo, currency)}</span>
              </div>
            )}
            {calc.taxLines.map((t) => (
              <div key={t.name} className="flex justify-between text-[14px] text-ink-2">
                <span>
                  {t.name} {t.inclusive ? '(incl.)' : ''}
                </span>
                <span className="tabular-nums text-ink">{formatMoney(t.amount, currency)}</span>
              </div>
            ))}
            <div className="flex justify-between items-baseline pt-2">
              <span className="text-[16px] font-semibold text-ink">Payable</span>
              <span className="text-[30px] font-bold text-ink tabular-nums">
                {formatMoney(calc.total, currency)}
              </span>
            </div>

            <div className="pt-1 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setShowDiscount((s) => !s)}
                className="text-[14px] font-medium text-accent-ink inline-flex items-center gap-1.5 cursor-pointer py-1"
              >
                <Percent className="w-4 h-4" />
                {discountKobo > 0 ? 'Edit discount / comp' : 'Add discount / complimentary'}
              </button>
              {singleShotChange > 0 && (
                <span className="text-[15px] font-semibold text-accent-ink tabular-nums">
                  Change: {formatMoney(singleShotChange, currency)}
                </span>
              )}
            </div>
          </div>

          {/* Discount Editor */}
          {showDiscount && (
            <div className="pb-4 border-b border-hairline space-y-3">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setDiscountType('amount')}
                  className={`h-10 px-3.5 rounded-[8px] text-[14px] font-medium cursor-pointer ${
                    discountType === 'amount'
                      ? 'bg-accent text-on-accent'
                      : 'bg-fill text-ink-2'
                  }`}
                >
                  Fixed ({currency})
                </button>
                <button
                  type="button"
                  onClick={() => setDiscountType('percent')}
                  className={`h-10 px-3.5 rounded-[8px] text-[14px] font-medium cursor-pointer ${
                    discountType === 'percent'
                      ? 'bg-accent text-on-accent'
                      : 'bg-fill text-ink-2'
                  }`}
                >
                  Percent (%)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDiscountType('percent');
                    setDiscountInput('100');
                    setDiscountReason('Complimentary');
                  }}
                  className="h-10 px-3.5 rounded-[8px] text-[14px] font-medium bg-fill text-ink cursor-pointer"
                >
                  100% Comp
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  inputMode="decimal"
                  value={discountInput}
                  onChange={(e) => setDiscountInput(e.target.value)}
                  placeholder={discountType === 'percent' ? 'e.g. 10' : 'Amount'}
                  className="pos-input tabular-nums"
                />
                <input
                  type="text"
                  value={discountReason}
                  onChange={(e) => setDiscountReason(e.target.value)}
                  placeholder="Reason (optional)"
                  className="pos-input"
                />
              </div>
              <div className="flex gap-2">
                <Button variant="primary" onClick={applyDiscount}>
                  Apply Discount
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setDiscountKobo(0);
                    setDiscountInput('');
                    setDiscountReason('');
                    setShowDiscount(false);
                  }}
                >
                  Clear
                </Button>
              </div>
            </div>
          )}

          {/* Split Tender Entries */}
          {entries.length > 0 && (
            <div className="divide-y divide-hairline border-b border-hairline pb-3">
              {entries.map((e) => (
                <div key={e.key} className="py-2 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[15px] font-medium text-ink">{e.method_name}</div>
                    {e.tendered > e.amount && (
                      <div className="text-[13px] text-ink-2 tabular-nums">
                        Tendered {formatMoney(e.tendered, currency)} · Change{' '}
                        {formatMoney(e.tendered - e.amount, currency)}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-[16px] font-semibold tabular-nums text-ink">
                      {formatMoney(e.amount, currency)}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeEntry(e.key)}
                      className="w-10 h-10 rounded-[8px] hover:bg-fill inline-flex items-center justify-center text-danger-ink cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
              <div className="pt-2 flex justify-between text-[15px] font-semibold">
                <span className="text-ink-2">Remaining</span>
                <span className={`tabular-nums ${remaining > 0 ? 'text-danger-ink' : 'text-accent-ink'}`}>
                  {formatMoney(remaining, currency)}
                </span>
              </div>
            </div>
          )}

          {/* Payment Method Selector */}
          {remaining > 0 && (
            <>
              <div>
                <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-2">
                  Payment Method
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {activeMethods.map((m) => {
                    const active = m.id === selectedMethodId;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setSelectedMethodId(m.id);
                          setAmountInput(koboToInput(remaining));
                        }}
                        className={`h-14 px-4 rounded-[10px] text-[15px] font-semibold cursor-pointer press-feedback ${
                          active
                            ? 'bg-accent text-on-accent border border-transparent'
                            : 'bg-canvas text-ink border border-hairline hover:bg-fill'
                        }`}
                      >
                        {m.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Amount Input + Split Add */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                    {selectedMethod?.type === 'cash' ? 'Amount Tendered' : 'Amount'} ({currency})
                  </span>
                  {inputKobo > 0 && inputKobo < remaining && (
                    <button
                      type="button"
                      onClick={addSplitPayment}
                      className="text-[14px] font-semibold text-accent-ink inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      Add Split Part
                    </button>
                  )}
                </div>
                <div className="flex gap-2 mb-3">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    className="pos-input tabular-nums text-[22px] font-bold flex-1"
                    placeholder="0"
                  />
                  {inputKobo > 0 && inputKobo < remaining && (
                    <Button variant="secondary" onClick={addSplitPayment}>
                      Split
                    </Button>
                  )}
                </div>

                <Keypad
                  value={amountInput}
                  onChange={setAmountInput}
                  allowDecimal
                  quickValues={selectedMethod?.type === 'cash' ? quickCashValues : [{ label: 'Exact', value: koboToInput(remaining) }]}
                />
              </div>
            </>
          )}
        </div>
      </Sheet>

      <ApproverPinModal
        open={pinModalOpen}
        title="Discount Approval"
        subtitle="Manager PIN required to apply a discount"
        onClose={() => {
          setPinModalOpen(false);
          setPendingCommit(false);
        }}
        onConfirm={async (pin) => {
          setApproverPin(pin);
          setPinModalOpen(false);
          if (pendingCommit) {
            setPendingCommit(false);
            await executeConfirm(pin);
          }
        }}
      />
    </>
  );
};
