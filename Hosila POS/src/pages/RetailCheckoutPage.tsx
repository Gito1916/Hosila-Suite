import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArchiveRestore,
  Barcode,
  DollarSign,
  Minus,
  PauseCircle,
  Plus,
  Printer,
  RotateCcw,
  Scale,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  CartItem,
  Category,
  MenuItem,
  OrderDetail,
  OrderSummary,
  PaymentMethod,
  StaffUser,
  TaxRule,
} from '../lib/types';
import { api, extractError, getClientLaneConfig, hasPerm } from '../lib/api';
import { computeTaxesClient, formatMoney, parseMoneyToKobo } from '../lib/money';
import { formatDateTimeShort, formatQty } from '../lib/format';
import { playScanBeep, useBarcodeScanner } from '../lib/useBarcodeScanner';
import { Button } from '../components/Button';
import { Sheet } from '../components/Sheet';
import { Modal } from '../components/Modal';
import { SelectSheet } from '../components/SelectSheet';
import { WeighLabelSheet } from '../components/WeighLabelSheet';
import { ApproverPinModal } from '../components/ApproverPinModal';
import { PaymentCommitPayload, PaymentSheet } from './PaymentSheet';

interface RetailCheckoutPageProps {
  categories: Category[];
  menuItems: MenuItem[];
  paymentMethods: PaymentMethod[];
  taxes: TaxRule[];
  settings: Record<string, string>;
  user: StaffUser;
  currency: string;
  onOrderCompleted: (message: string) => Promise<void>;
  onCatalogueChanged: () => Promise<void>;
  onToast: (
    msg: string,
    kind?: 'info' | 'error',
    opts?: { actionLabel?: string; onAction?: () => void; persistent?: boolean; id?: string },
  ) => void;
}

export const RetailCheckoutPage: React.FC<RetailCheckoutPageProps> = ({
  categories,
  menuItems,
  paymentMethods,
  taxes,
  settings,
  user,
  currency,
  onOrderCompleted,
  onCatalogueChanged,
  onToast,
}) => {
  const [scanInput, setScanInput] = useState('');
  const [qtyMultiplier, setQtyMultiplier] = useState<number>(1);
  const [priceCheckMode, setPriceCheckMode] = useState(false);
  const [priceCheckItem, setPriceCheckItem] = useState<{
    item: MenuItem;
    price: number;
    subtitle: string;
  } | null>(null);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [lastScannedKey, setLastScannedKey] = useState<string | null>(null);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Hold / Recall parked baskets
  const [heldOrders, setHeldOrders] = useState<OrderSummary[]>([]);
  const [recallOpen, setRecallOpen] = useState(false);
  const [holdNameOpen, setHoldNameOpen] = useState(false);
  const [holdNote, setHoldNote] = useState('');

  // Weigh & Print Barcode Label sheet
  const [weighOpen, setWeighOpen] = useState(false);

  // Quick-add unknown product sheet
  const [quickAddBarcode, setQuickAddBarcode] = useState<string | null>(null);
  const [qaName, setQaName] = useState('');
  const [qaPrice, setQaPrice] = useState('');
  const [qaCost, setQaCost] = useState('');
  const [qaStock, setQaStock] = useState('10');
  const [qaCatId, setQaCatId] = useState<number | null>(null);
  const [qaBusy, setQaBusy] = useState(false);

  // Scanned receipt return sheet
  const [receiptDetail, setReceiptDetail] = useState<OrderDetail | null>(null);
  const [refundPinOpen, setRefundPinOpen] = useState(false);

  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const allowNegativeStock = settings.allow_negative_stock === '1';
  const laneName = getClientLaneConfig()?.laneName || settings.lane_name || 'Main Till';
  const canEditMenu = hasPerm(user, 'menu_edit');

  const refreshHeldOrders = useCallback(async () => {
    try {
      setHeldOrders(await api.listHeldOrders());
    } catch {}
  }, []);

  useEffect(() => {
    void refreshHeldOrders();
  }, [refreshHeldOrders]);

  // Refocus scan input when sheets close
  const anyOverlayOpen =
    paymentOpen ||
    recallOpen ||
    holdNameOpen ||
    weighOpen ||
    quickAddBarcode !== null ||
    receiptDetail !== null ||
    priceCheckItem !== null;

  useEffect(() => {
    if (!anyOverlayOpen) {
      window.setTimeout(() => scanInputRef.current?.focus(), 60);
    }
  }, [anyOverlayOpen]);

  const addLineToCart = useCallback(
    (
      item: MenuItem,
      addQty: number,
      opts?: { unitPriceOverride?: number; barcodeId?: number | null; notes?: string; separateLine?: boolean },
    ) => {
      const unitPrice = opts?.unitPriceOverride ?? item.price;
      const lineKey = opts?.separateLine
        ? `${item.id}-w-${Date.now()}-${Math.random()}`
        : `${item.id}-${opts?.barcodeId ?? 0}`;

      setCart((prev) => {
        const existing = !opts?.separateLine
          ? prev.find((c) => c.line_key === lineKey)
          : undefined;
        const currentItemQty = prev
          .filter((c) => c.menu_item_id === item.id)
          .reduce((s, c) => s + c.qty, 0);

        if (item.track_stock && !allowNegativeStock && currentItemQty + addQty > item.stock_qty + 1e-6) {
          playScanBeep(false);
          onToast(
            `Insufficient stock for ${item.name} (${formatQty(item.stock_qty)} ${item.unit} left).`,
            'error',
          );
          return prev;
        }

        playScanBeep(true);
        if (existing) {
          setLastScannedKey(lineKey);
          return prev.map((c) =>
            c.line_key === lineKey ? { ...c, qty: Number((c.qty + addQty).toFixed(3)) } : c,
          );
        }
        setLastScannedKey(lineKey);
        return [
          ...prev,
          {
            line_key: lineKey,
            menu_item_id: item.id,
            name: item.name,
            type: item.type,
            unit: item.unit,
            unit_price: unitPrice,
            qty: Number(addQty.toFixed(3)),
            notes: opts?.notes ?? '',
            barcode_id: opts?.barcodeId ?? null,
          },
        ];
      });
    },
    [allowNegativeStock, onToast],
  );

  const openQuickAdd = useCallback(
    (barcode: string) => {
      setQuickAddBarcode(barcode);
      setQaName('');
      setQaPrice('');
      setQaCost('');
      setQaStock('10');
      const firstRetail = categories.find((c) => c.type === 'retail') ?? categories[0];
      setQaCatId(firstRetail?.id ?? null);
    },
    [categories],
  );

  const handleBarcodeCode = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed) return;

      // Support multiplier shorthand like "5*" or "12*"
      const multMatch = /^(\d{1,3})\*$/.exec(trimmed);
      if (multMatch) {
        const n = Math.max(1, Number(multMatch[1]));
        setQtyMultiplier(n);
        playScanBeep(true);
        return;
      }

      try {
        const res = await api.lookupBarcode(trimmed);
        if (res.kind === 'weighed') {
          if (priceCheckMode) {
            playScanBeep(true);
            setPriceCheckItem({
              item: res.item,
              price: res.computed_price,
              subtitle: `${res.weight_kg.toFixed(3)} kg @ ${formatMoney(res.item.price, currency)}/kg`,
            });
            setPriceCheckMode(false);
            return;
          }
          addLineToCart(res.item, res.weight_kg, {
            unitPriceOverride: res.item.price,
            notes: `${res.weight_kg.toFixed(3)} kg`,
            separateLine: true,
          });
          setQtyMultiplier(1);
          return;
        }

        if (res.kind === 'item') {
          if (priceCheckMode) {
            playScanBeep(true);
            setPriceCheckItem({
              item: res.item,
              price: res.barcode_entry.pack_price ?? res.unit_price,
              subtitle: `${res.barcode_entry.label} (${formatQty(res.qty)} ${res.item.unit}) · In stock: ${
                res.item.track_stock ? formatQty(res.item.stock_qty) : 'Untracked'
              }`,
            });
            setPriceCheckMode(false);
            return;
          }
          const totalQty = res.qty * qtyMultiplier;
          addLineToCart(res.item, totalQty, {
            unitPriceOverride: res.unit_price,
            barcodeId: res.barcode_entry.id > 0 ? res.barcode_entry.id : null,
            notes: res.barcode_entry.pack_qty > 1 ? res.barcode_entry.label : '',
          });
          setQtyMultiplier(1);
          return;
        }

        if (res.kind === 'receipt') {
          playScanBeep(true);
          const detail = await api.getOrderDetail(res.order_id);
          setReceiptDetail(detail);
          return;
        }

        // Not found
        playScanBeep(false);
        onToast(`Barcode "${res.barcode}" not found.`, 'error', {
          actionLabel: canEditMenu ? 'Add Product' : undefined,
          onAction: canEditMenu ? () => openQuickAdd(res.barcode) : undefined,
        });
      } catch (e) {
        playScanBeep(false);
        onToast(extractError(e), 'error');
      }
    },
    [priceCheckMode, currency, addLineToCart, qtyMultiplier, canEditMenu, openQuickAdd, onToast],
  );

  useBarcodeScanner({
    enabled: !anyOverlayOpen,
    onScan: (code) => void handleBarcodeCode(code),
  });

  // Keyboard shortcuts (F12 Pay, F8 Hold, F9 Recall, F3 Price Check)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (anyOverlayOpen) return;
      if (e.key === 'F12') {
        e.preventDefault();
        if (cart.length > 0) setPaymentOpen(true);
      } else if (e.key === 'F8') {
        e.preventDefault();
        if (cart.length > 0) setHoldNameOpen(true);
      } else if (e.key === 'F9') {
        e.preventDefault();
        void refreshHeldOrders();
        setRecallOpen(true);
      } else if (e.key === 'F3') {
        e.preventDefault();
        setPriceCheckMode((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anyOverlayOpen, cart.length, refreshHeldOrders]);

  // Inline search matches when cashier types letters instead of scanning a barcode
  const searchMatches = useMemo(() => {
    const q = scanInput.trim().toLowerCase();
    if (!q || /^\d+\*?$/.test(q)) return [];
    return menuItems
      .filter(
        (m) =>
          m.available &&
          (m.name.toLowerCase().includes(q) ||
            m.sku.toLowerCase().includes(q) ||
            m.plu.toLowerCase().includes(q) ||
            m.barcodes.some((b) => b.barcode.toLowerCase().includes(q))),
      )
      .slice(0, 8);
  }, [scanInput, menuItems]);

  const handleScanInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const val = scanInput.trim();
    if (!val) return;
    setScanInput('');
    // If cashier typed text that matched a single product name, ring it up directly
    if (searchMatches.length === 1 && !/^\d+$/.test(val)) {
      const m = searchMatches[0];
      if (m.sold_by === 'weight') {
        setWeighOpen(true);
        return;
      }
      addLineToCart(m, qtyMultiplier);
      setQtyMultiplier(1);
      return;
    }
    void handleBarcodeCode(val);
  };

  const updateLineQty = (lineKey: string, delta: number) => {
    setCart((prev) => {
      const target = prev.find((c) => c.line_key === lineKey);
      if (!target) return prev;
      const nextQty = Number((target.qty + delta).toFixed(3));
      if (nextQty <= 0) {
        return prev.filter((c) => c.line_key !== lineKey);
      }
      const item = menuItems.find((m) => m.id === target.menu_item_id);
      if (delta > 0 && item && item.track_stock && !allowNegativeStock) {
        const totalItemQty = prev
          .filter((c) => c.menu_item_id === item.id)
          .reduce((s, c) => s + c.qty, 0);
        if (totalItemQty + delta > item.stock_qty + 1e-6) {
          onToast(`Only ${formatQty(item.stock_qty)} ${item.unit} in stock.`, 'error');
          return prev;
        }
      }
      return prev.map((c) => (c.line_key === lineKey ? { ...c, qty: nextQty } : c));
    });
  };

  const removeLine = (lineKey: string) => {
    setCart((prev) => prev.filter((c) => c.line_key !== lineKey));
  };

  const subtotal = useMemo(
    () => cart.reduce((sum, c) => sum + Math.round(c.unit_price * c.qty), 0),
    [cart],
  );
  const taxCalc = useMemo(() => computeTaxesClient(taxes, subtotal, 0), [taxes, subtotal]);
  const totalItemsCount = useMemo(
    () => cart.reduce((s, c) => s + (c.unit === 'kg' ? 1 : c.qty), 0),
    [cart],
  );

  const handlePaymentConfirm = async (payload: PaymentCommitPayload) => {
    setSubmitting(true);
    try {
      const detail = await api.placeOrder({
        kind: 'quick',
        waiter_id: null,
        lane_name: laneName,
        items: cart.map((c) => ({
          menu_item_id: c.menu_item_id,
          qty: c.qty,
          notes: c.notes || undefined,
          barcode_id: c.barcode_id ?? null,
        })),
        payments: payload.payments,
        discount_total: payload.discount_total,
        discount_reason: payload.discount_reason,
        approver_pin: payload.approver_pin,
        skip_docket: true,
      });
      setPaymentOpen(false);
      setCart([]);
      setLastScannedKey(null);
      setQtyMultiplier(1);
      await onOrderCompleted(`Sale ${detail.order.number} paid. Receipt sent to printer.`);
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleHoldBasket = async () => {
    if (cart.length === 0) return;
    setSubmitting(true);
    try {
      const held = await api.placeOrder({
        kind: 'hold',
        waiter_id: null,
        lane_name: laneName,
        customer_name: holdNote.trim() || `Held Sale`,
        items: cart.map((c) => ({
          menu_item_id: c.menu_item_id,
          qty: c.qty,
          notes: c.notes || undefined,
          barcode_id: c.barcode_id ?? null,
        })),
        skip_docket: true,
      });
      setCart([]);
      setHoldNote('');
      setHoldNameOpen(false);
      await refreshHeldOrders();
      onToast(`Sale parked as ${held.order.number}. Press F9 to recall.`);
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecallBasket = async (orderId: number) => {
    try {
      const detail = await api.recallHeldOrder(orderId);
      const restored: CartItem[] = detail.rounds.flatMap((r) =>
        r.items
          .filter((i) => !i.voided && i.menu_item_id !== null)
          .map((i, idx) => ({
            line_key: `${i.menu_item_id}-r-${idx}-${Date.now()}`,
            menu_item_id: i.menu_item_id!,
            name: i.name,
            type: i.type,
            unit: i.unit,
            unit_price: i.unit_price,
            qty: i.qty,
            notes: i.notes,
          })),
      );
      setCart((prev) => [...prev, ...restored]);
      setRecallOpen(false);
      await refreshHeldOrders();
      onToast(`Recalled ${detail.order.number} into cart.`);
    } catch (e) {
      onToast(extractError(e), 'error');
    }
  };

  const handleQuickAddSave = async () => {
    if (!quickAddBarcode || !qaName.trim()) return;
    setQaBusy(true);
    try {
      const created = await api.saveMenuItem({
        category_id: qaCatId,
        type: 'retail',
        name: qaName.trim(),
        unit: 'Pcs',
        sold_by: 'unit',
        price: parseMoneyToKobo(qaPrice),
        cost: parseMoneyToKobo(qaCost),
        track_stock: true,
        stock_qty: Number(qaStock) || 0,
        low_stock_at: 5,
        available: true,
        initial_barcode: quickAddBarcode,
      });
      setQuickAddBarcode(null);
      await onCatalogueChanged();
      addLineToCart(created, 1);
      onToast(`Added ${created.name} and scanned into cart.`);
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setQaBusy(false);
    }
  };

  return (
    <div className="h-full w-full flex bg-canvas overflow-hidden">
      {/* Left Pane: Scan Bar + Cart Table (~66%) */}
      <div className="flex-1 min-w-0 flex flex-col border-r border-hairline">
        {/* Top Scan & Action Bar */}
        <div className="px-6 py-3.5 border-b border-hairline flex flex-wrap items-center gap-3 shrink-0">
          <div className="relative flex-1 min-w-[260px]">
            <Barcode className="w-5 h-5 text-ink-3 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={scanInputRef}
              data-barcode-input="true"
              type="text"
              value={scanInput}
              onChange={(e) => setScanInput(e.target.value)}
              onKeyDown={handleScanInputKeyDown}
              placeholder={
                priceCheckMode
                  ? 'PRICE CHECK ACTIVE — Scan any barcode...'
                  : 'Scan barcode, type 5* for qty, or search product...'
              }
              className={`pos-input pl-11 pr-20 ${
                priceCheckMode ? 'ring-2 ring-accent' : ''
              }`}
            />
            {qtyMultiplier > 1 && (
              <button
                type="button"
                onClick={() => setQtyMultiplier(1)}
                title="Click to reset quantity multiplier"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 h-8 px-2.5 rounded-[8px] bg-accent text-on-accent text-[13px] font-bold tabular-nums cursor-pointer"
              >
                {qtyMultiplier}× ✕
              </button>
            )}

            {/* Inline search suggestions for unbarcoded items */}
            {searchMatches.length > 0 && (
              <div
                className="absolute left-0 right-0 top-[52px] z-30 bg-canvas border border-hairline rounded-[12px] divide-y divide-hairline overflow-hidden"
                style={{ boxShadow: '0 8px 32px rgba(0,0,0,0.12)' }}
              >
                {searchMatches.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setScanInput('');
                      if (m.sold_by === 'weight') {
                        setWeighOpen(true);
                        return;
                      }
                      addLineToCart(m, qtyMultiplier);
                      setQtyMultiplier(1);
                      scanInputRef.current?.focus();
                    }}
                    className="w-full h-13 px-4 flex items-center justify-between gap-4 text-left hover:bg-fill cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[15px] font-medium text-ink truncate">
                        {m.name}
                        {m.sold_by === 'weight' && (
                          <span className="ml-2 text-[12px] text-ink-2 font-mono">WEIGHED</span>
                        )}
                      </div>
                      <div className="text-[12px] text-ink-2">
                        {m.category_name}
                        {m.sku ? ` · ${m.sku}` : ''}
                        {m.track_stock ? ` · ${formatQty(m.stock_qty)} ${m.unit} left` : ''}
                      </div>
                    </div>
                    <span className="text-[15px] font-semibold tabular-nums text-ink shrink-0">
                      {formatMoney(m.price, currency)}
                      {m.sold_by === 'weight' ? '/kg' : ''}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <Button variant="secondary" onClick={() => setWeighOpen(true)}>
            <Scale className="w-4 h-4" />
            Weigh & Label
          </Button>

          <Button
            variant={priceCheckMode ? 'primary' : 'secondary'}
            onClick={() => setPriceCheckMode((p) => !p)}
          >
            <Tag className="w-4 h-4" />
            Price Check
          </Button>

          <Button
            variant="secondary"
            onClick={() =>
              api
                .openCashDrawerLocal()
                .then(() => onToast('Cash drawer opened.'))
                .catch((e) => onToast(extractError(e), 'error'))
            }
          >
            <DollarSign className="w-4 h-4" />
            Drawer
          </Button>
        </div>

        {/* Cart Line Table */}
        <div className="flex-1 overflow-y-auto px-6">
          {cart.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center py-16">
              <Barcode className="w-12 h-12 text-ink-3 mb-3" />
              <div className="text-[20px] font-semibold text-ink">Ready to Scan</div>
              <p className="text-[15px] text-ink-2 mt-1 max-w-md">
                Scan any product barcode, weighed sticker, or receipt barcode. Type{' '}
                <span className="font-mono text-ink">5*</span> then scan to multiply quantity, or search by name above.
              </p>
            </div>
          ) : (
            <table className="w-full border-collapse">
              <thead className="sticky top-0 bg-canvas border-b border-hairline">
                <tr className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                  <th className="py-3 text-left w-10">#</th>
                  <th className="py-3 text-left">Item</th>
                  <th className="py-3 text-center w-40">Qty</th>
                  <th className="py-3 text-right w-32">Unit Price</th>
                  <th className="py-3 text-right w-36">Total</th>
                  <th className="py-3 w-12" />
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {cart.map((line, idx) => {
                  const key = line.line_key ?? `${line.menu_item_id}-${idx}`;
                  const isLast = key === lastScannedKey;
                  const lineTotal = Math.round(line.unit_price * line.qty);
                  const isWeight = line.unit.toLowerCase() === 'kg';

                  return (
                    <tr
                      key={key}
                      className={isLast ? 'bg-fill border-l-[3px] border-l-accent' : 'hover:bg-fill'}
                    >
                      <td className="py-3.5 pl-2 text-[14px] text-ink-2 tabular-nums">
                        {idx + 1}
                      </td>
                      <td className="py-3.5 pr-3">
                        <div className="text-[16px] font-medium text-ink">{line.name}</div>
                        {line.notes && (
                          <div className="text-[13px] text-ink-2">{line.notes}</div>
                        )}
                      </td>
                      <td className="py-2 text-center">
                        {isWeight ? (
                          <span className="text-[15px] font-semibold tabular-nums text-ink">
                            {line.qty.toFixed(3)} kg
                          </span>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => updateLineQty(key, -1)}
                              className="w-10 h-10 rounded-[8px] border border-hairline bg-canvas hover:bg-fill inline-flex items-center justify-center cursor-pointer press-feedback"
                            >
                              <Minus className="w-4 h-4 text-ink" />
                            </button>
                            <span className="w-10 text-center text-[16px] font-semibold tabular-nums text-ink">
                              {formatQty(line.qty)}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateLineQty(key, 1)}
                              className="w-10 h-10 rounded-[8px] border border-hairline bg-canvas hover:bg-fill inline-flex items-center justify-center cursor-pointer press-feedback"
                            >
                              <Plus className="w-4 h-4 text-ink" />
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 text-right text-[15px] tabular-nums text-ink-2">
                        {formatMoney(line.unit_price)}
                        {isWeight ? '/kg' : ''}
                      </td>
                      <td className="py-3.5 text-right text-[16px] font-semibold tabular-nums text-ink">
                        {formatMoney(lineTotal, currency)}
                      </td>
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          onClick={() => removeLine(key)}
                          aria-label="Remove item"
                          className="w-10 h-10 rounded-[8px] hover:bg-fill inline-flex items-center justify-center text-danger-ink cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Right Pane: Totals + Primary Pay CTA (~380px) */}
      <div className="w-[380px] shrink-0 flex flex-col justify-between px-6 py-5 bg-canvas">
        <div className="space-y-4">
          <div className="flex items-center justify-between border-b border-hairline pb-3">
            <div>
              <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                Checkout · {laneName}
              </div>
              <div className="text-[14px] text-ink-2 mt-0.5">
                Cashier: <strong className="text-ink font-medium">{user.name}</strong>
              </div>
            </div>
            <div className="text-right">
              <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                Items
              </div>
              <div className="text-[20px] font-semibold text-ink tabular-nums">
                {formatQty(totalItemsCount)}
              </div>
            </div>
          </div>

          {/* Shortcut hints */}
          <div className="grid grid-cols-2 gap-2 text-[13px] text-ink-2">
            <div className="py-1.5 px-2.5 bg-fill rounded-[8px] flex justify-between">
              <span>Pay</span>
              <span className="font-mono font-semibold text-ink">F12</span>
            </div>
            <div className="py-1.5 px-2.5 bg-fill rounded-[8px] flex justify-between">
              <span>Price Check</span>
              <span className="font-mono font-semibold text-ink">F3</span>
            </div>
            <div className="py-1.5 px-2.5 bg-fill rounded-[8px] flex justify-between">
              <span>Hold Sale</span>
              <span className="font-mono font-semibold text-ink">F8</span>
            </div>
            <div className="py-1.5 px-2.5 bg-fill rounded-[8px] flex justify-between">
              <span>Recall</span>
              <span className="font-mono font-semibold text-ink">F9</span>
            </div>
          </div>
        </div>

        {/* Bottom Totals + Buttons */}
        <div className="space-y-4 pt-4 border-t border-hairline">
          <div className="space-y-1.5 text-[15px]">
            <div className="flex justify-between text-ink-2">
              <span>Subtotal</span>
              <span className="tabular-nums text-ink">{formatMoney(subtotal, currency)}</span>
            </div>
            {taxCalc.taxLines.map((t) => (
              <div key={t.name} className="flex justify-between text-ink-2 text-[14px]">
                <span>
                  {t.name} {t.inclusive ? '(incl.)' : ''}
                </span>
                <span className="tabular-nums text-ink">{formatMoney(t.amount, currency)}</span>
              </div>
            ))}
            <div className="flex justify-between items-baseline pt-2 border-t border-hairline">
              <span className="text-[16px] font-semibold text-ink">Total</span>
              <span className="text-[36px] font-bold text-ink tabular-nums leading-tight">
                {formatMoney(taxCalc.total, currency)}
              </span>
            </div>
          </div>

          <Button
            variant="primary"
            size="lg"
            fullWidth
            disabled={cart.length === 0 || submitting}
            onClick={() => setPaymentOpen(true)}
            className="h-16 text-[18px]"
          >
            {cart.length === 0
              ? 'Scan Items to Pay'
              : `Pay · ${formatMoney(taxCalc.total, currency)} (F12)`}
          </Button>

          <div className="grid grid-cols-3 gap-2">
            <Button
              variant="secondary"
              disabled={cart.length === 0 || submitting}
              onClick={() => setHoldNameOpen(true)}
            >
              <PauseCircle className="w-4 h-4" />
              Hold
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                void refreshHeldOrders();
                setRecallOpen(true);
              }}
            >
              <ArchiveRestore className="w-4 h-4" />
              Recall{heldOrders.length > 0 ? ` (${heldOrders.length})` : ''}
            </Button>
            <Button
              variant="secondary"
              disabled={cart.length === 0}
              onClick={() => {
                setCart([]);
                setLastScannedKey(null);
                setQtyMultiplier(1);
              }}
            >
              <X className="w-4 h-4" />
              Clear
            </Button>
          </div>
        </div>
      </div>

      {/* Payment Sheet */}
      <PaymentSheet
        open={paymentOpen}
        title="Checkout Payment"
        subtitle={`${laneName} · ${formatQty(totalItemsCount)} item(s)`}
        subtotalKobo={subtotal}
        taxes={taxes}
        paymentMethods={paymentMethods}
        currency={currency}
        user={user}
        submitting={submitting}
        onClose={() => setPaymentOpen(false)}
        onConfirm={handlePaymentConfirm}
      />

      {/* Weigh & Print Label Sheet */}
      <WeighLabelSheet
        open={weighOpen}
        onClose={() => setWeighOpen(false)}
        menuItems={menuItems}
        currency={currency}
        onToast={onToast}
      />

      {/* Hold Sale Modal */}
      <Modal
        open={holdNameOpen}
        title="Hold / Park Sale"
        subtitle="Park this basket so you can serve the next customer. Stock is not deducted until payment."
        onClose={() => setHoldNameOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setHoldNameOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={submitting} onClick={() => void handleHoldBasket()}>
              Hold Sale
            </Button>
          </>
        }
      >
        <div>
          <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
            Customer Name or Note (Optional)
          </label>
          <input
            type="text"
            value={holdNote}
            onChange={(e) => setHoldNote(e.target.value)}
            placeholder="e.g. Lady in blue dress / forgot wallet"
            className="pos-input"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleHoldBasket();
            }}
          />
        </div>
      </Modal>

      {/* Recall Held Sales Sheet */}
      <Sheet
        open={recallOpen}
        title="Held Sales"
        subtitle="Tap a parked basket to restore it into your checkout cart"
        onClose={() => setRecallOpen(false)}
      >
        {heldOrders.length === 0 ? (
          <div className="py-12 text-center text-ink-2 text-[15px]">No parked sales right now.</div>
        ) : (
          <div className="divide-y divide-hairline border-y border-hairline">
            {heldOrders.map((h) => (
              <div key={h.id} className="py-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[16px] font-semibold text-ink truncate">
                    {h.customer_name || h.number}
                  </div>
                  <div className="text-[13px] text-ink-2 tabular-nums">
                    {h.number} · {h.item_count} items · {formatDateTimeShort(h.opened_at)}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-[15px] font-semibold tabular-nums text-ink mr-1">
                    {formatMoney(h.total, currency)}
                  </span>
                  <Button variant="primary" onClick={() => void handleRecallBasket(h.id)}>
                    Recall
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={async () => {
                      await api.discardHeldOrder(h.id);
                      await refreshHeldOrders();
                    }}
                  >
                    <Trash2 className="w-4 h-4 text-danger-ink" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Sheet>

      {/* Price Check Modal */}
      <Modal
        open={priceCheckItem !== null}
        title="Price Check"
        onClose={() => setPriceCheckItem(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPriceCheckItem(null)}>
              Close
            </Button>
            {priceCheckItem && (
              <Button
                variant="primary"
                onClick={() => {
                  const target = priceCheckItem.item;
                  setPriceCheckItem(null);
                  if (target.sold_by === 'weight') {
                    setWeighOpen(true);
                  } else {
                    addLineToCart(target, 1);
                  }
                }}
              >
                Add to Cart
              </Button>
            )}
          </>
        }
      >
        {priceCheckItem && (
          <div className="space-y-3 py-2 text-center">
            <div className="text-[22px] font-semibold text-ink">{priceCheckItem.item.name}</div>
            <div className="text-[40px] font-bold text-ink tabular-nums">
              {formatMoney(priceCheckItem.price, currency)}
            </div>
            <div className="text-[15px] text-ink-2">{priceCheckItem.subtitle}</div>
          </div>
        )}
      </Modal>

      {/* Quick Add Unknown Barcode Sheet */}
      <Sheet
        open={quickAddBarcode !== null}
        title="Add New Product"
        subtitle={`Barcode: ${quickAddBarcode ?? ''}`}
        onClose={() => setQuickAddBarcode(null)}
        footer={
          <Button
            variant="primary"
            size="lg"
            fullWidth
            disabled={qaBusy || !qaName.trim() || !qaPrice.trim()}
            onClick={() => void handleQuickAddSave()}
          >
            {qaBusy ? 'Saving...' : 'Save & Add to Cart'}
          </Button>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Barcode
            </label>
            <input
              type="text"
              value={quickAddBarcode ?? ''}
              readOnly
              className="pos-input font-mono text-ink-2"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Product Name *
            </label>
            <input
              type="text"
              value={qaName}
              onChange={(e) => setQaName(e.target.value)}
              placeholder="e.g. Peak Milk 400g"
              className="pos-input"
              autoFocus
            />
          </div>
          <SelectSheet
            label="Category"
            placeholder="Select category"
            sheetTitle="Select Category"
            options={categories.map((c) => ({ value: c.id, label: c.name, subtitle: c.type }))}
            value={qaCatId}
            onChange={setQaCatId}
          />
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                Selling Price ({currency}) *
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={qaPrice}
                onChange={(e) => setQaPrice(e.target.value)}
                className="pos-input tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                Cost Price ({currency})
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={qaCost}
                onChange={(e) => setQaCost(e.target.value)}
                className="pos-input tabular-nums"
              />
            </div>
          </div>
          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Opening Stock Quantity
            </label>
            <input
              type="number"
              min="0"
              step="any"
              value={qaStock}
              onChange={(e) => setQaStock(e.target.value)}
              className="pos-input tabular-nums"
            />
          </div>
        </div>
      </Sheet>

      {/* Scanned Receipt Return / Reprint Sheet */}
      <Sheet
        open={receiptDetail !== null}
        title={receiptDetail ? `Receipt ${receiptDetail.order.number}` : ''}
        subtitle={
          receiptDetail
            ? `${receiptDetail.order.status.toUpperCase()} · ${formatDateTimeShort(
                receiptDetail.order.settled_at ?? receiptDetail.order.opened_at,
              )}`
            : ''
        }
        onClose={() => setReceiptDetail(null)}
        footer={
          receiptDetail && (
            <div className="flex gap-3">
              {receiptDetail.order.status === 'settled' && (
                <Button variant="danger" onClick={() => setRefundPinOpen(true)}>
                  <RotateCcw className="w-4 h-4" />
                  Refund Bill
                </Button>
              )}
              <Button
                variant="primary"
                fullWidth
                onClick={async () => {
                  try {
                    await api.reprintReceipt(receiptDetail.order.id);
                    onToast(`Receipt ${receiptDetail.order.number} sent to printer.`);
                  } catch (e) {
                    onToast(extractError(e), 'error');
                  }
                }}
              >
                <Printer className="w-4 h-4" />
                Reprint Receipt
              </Button>
            </div>
          )
        }
      >
        {receiptDetail && (
          <div className="space-y-4">
            <div className="divide-y divide-hairline border-y border-hairline">
              {receiptDetail.rounds.flatMap((r) => r.items).map((it) => (
                <div key={it.id} className="py-2.5 flex justify-between text-[15px]">
                  <span className="text-ink">
                    {formatQty(it.qty)} × {it.name}
                  </span>
                  <span className="tabular-nums font-medium text-ink">
                    {formatMoney(it.line_total, currency)}
                  </span>
                </div>
              ))}
            </div>
            <div className="flex justify-between text-[18px] font-bold text-ink">
              <span>Total</span>
              <span className="tabular-nums">{formatMoney(receiptDetail.order.total, currency)}</span>
            </div>
          </div>
        )}
      </Sheet>

      <ApproverPinModal
        open={refundPinOpen}
        title={`Refund ${receiptDetail?.order.number ?? ''}`}
        subtitle="Manager PIN and reason required. Tracked stock will be returned."
        requireReason
        reasonPlaceholder="e.g. Customer return"
        onClose={() => setRefundPinOpen(false)}
        onConfirm={async (pin, reason) => {
          if (!receiptDetail) return;
          const updated = await api.refundSettledOrder({
            order_id: receiptDetail.order.id,
            reason,
            approver_pin: pin,
          });
          setReceiptDetail(updated);
          await onOrderCompleted(`Refunded ${updated.order.number}. Stock returned.`);
        }}
      />
    </div>
  );
};
