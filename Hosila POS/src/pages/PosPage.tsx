import React, { useEffect, useMemo, useState } from 'react';
import { Keyboard, Minus, Plus, Search, Trash2, X } from 'lucide-react';
import {
  CartItem,
  Category,
  MenuItem,
  OrderSummary,
  PaymentMethod,
  StaffUser,
  TaxRule,
} from '../lib/types';
import { api, extractError } from '../lib/api';
import { computeTaxesClient, formatMoney } from '../lib/money';
import { formatAge, formatQty, minutesSince, tabLabel } from '../lib/format';
import { Button } from '../components/Button';
import { Segmented } from '../components/Segmented';
import { SelectSheet } from '../components/SelectSheet';
import { Sheet } from '../components/Sheet';
import { Modal } from '../components/Modal';
import { OnScreenKeyboard } from '../components/OnScreenKeyboard';
import { PaymentCommitPayload, PaymentSheet } from './PaymentSheet';

interface PosPageProps {
  categories: Category[];
  menuItems: MenuItem[];
  staff: StaffUser[];
  openTabs: OrderSummary[];
  paymentMethods: PaymentMethod[];
  taxes: TaxRule[];
  settings: Record<string, string>;
  user: StaffUser;
  currency: string;
  preselectedTabId: number | null;
  onClearPreselectedTab: () => void;
  onOrderCompleted: (message: string) => Promise<void>;
  onToast: (msg: string, kind?: 'info' | 'error') => void;
}

export const PosPage: React.FC<PosPageProps> = ({
  categories,
  menuItems,
  staff,
  openTabs,
  paymentMethods,
  taxes,
  settings,
  user,
  currency,
  preselectedTabId,
  onClearPreselectedTab,
  onOrderCompleted,
  onToast,
}) => {
  const [menuType, setMenuType] = useState<'drink' | 'food'>('drink');
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(null);
  const [search, setSearch] = useState('');

  // Cart state persists across Drinks / Food switch
  const [cart, setCart] = useState<CartItem[]>([]);
  const [waiterId, setWaiterId] = useState<number | null>(() => {
    const saved = sessionStorage.getItem('hosila_last_waiter_id');
    return saved ? Number(saved) : null;
  });

  const [orderMode, setOrderMode] = useState<'new' | 'add_tab'>('new');
  const [newSubMode, setNewSubMode] = useState<'open_tab' | 'pay_now'>('open_tab');
  const [tableNo, setTableNo] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [targetTabId, setTargetTabId] = useState<number | null>(null);
  const [tabPickerOpen, setTabPickerOpen] = useState(false);
  const [tabSearch, setTabSearch] = useState('');

  const [editingLine, setEditingLine] = useState<CartItem | null>(null);
  const [editNote, setEditNote] = useState('');
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Touch on-screen keyboard state
  const showOskEnabled = settings.show_onscreen_keyboard === '1';
  const [oskField, setOskField] = useState<'search' | 'table' | 'customer' | 'note' | null>(null);

  const allowNegativeStock = settings.allow_negative_stock === '1';
  const tabAgeWarnMins = Number(settings.tab_age_warning_minutes || 90);

  // Handle jump from Open Tabs -> "Add Items"
  useEffect(() => {
    if (preselectedTabId !== null) {
      setOrderMode('add_tab');
      setTargetTabId(preselectedTabId);
      onClearPreselectedTab();
    }
  }, [preselectedTabId, onClearPreselectedTab]);

  // Keep targetTabId valid if tab was settled elsewhere
  useEffect(() => {
    if (targetTabId !== null && !openTabs.some((t) => t.id === targetTabId)) {
      setTargetTabId(null);
    }
  }, [openTabs, targetTabId]);

  const waiters = useMemo(
    () => staff.filter((s) => s.active && s.role_name.toLowerCase() === 'waiter'),
    [staff],
  );

  // If saved waiter is no longer active, clear
  useEffect(() => {
    if (waiterId !== null && !waiters.some((w) => w.id === waiterId)) {
      setWaiterId(null);
    }
  }, [waiters, waiterId]);

  const handleWaiterChange = (id: number) => {
    setWaiterId(id);
    sessionStorage.setItem('hosila_last_waiter_id', String(id));
  };

  const visibleCategories = useMemo(
    () => categories.filter((c) => c.active && c.type === menuType),
    [categories, menuType],
  );

  const cartQtyMap = useMemo(() => {
    const map = new Map<number, number>();
    for (const c of cart) {
      map.set(c.menu_item_id, (map.get(c.menu_item_id) ?? 0) + c.qty);
    }
    return map;
  }, [cart]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return menuItems.filter((item) => {
      if (item.type !== menuType) return false;
      if (!item.available) return false;
      if (selectedCategoryId !== null && item.category_id !== selectedCategoryId) return false;
      if (q && !item.name.toLowerCase().includes(q) && !item.category_name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [menuItems, menuType, selectedCategoryId, search]);

  const addItemToCart = (item: MenuItem) => {
    const inCart = cartQtyMap.get(item.id) ?? 0;
    if (item.track_stock && !allowNegativeStock && inCart + 1 > item.stock_qty) {
      onToast(`Only ${formatQty(item.stock_qty)} ${item.unit} of ${item.name} in stock.`, 'error');
      return;
    }
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.menu_item_id === item.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: next[idx].qty + 1 };
        return next;
      }
      return [
        ...prev,
        {
          menu_item_id: item.id,
          name: item.name,
          type: item.type,
          unit: item.unit,
          unit_price: item.price,
          qty: 1,
          notes: '',
        },
      ];
    });
  };

  const updateCartQty = (menuItemId: number, delta: number) => {
    const item = menuItems.find((m) => m.id === menuItemId);
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.menu_item_id === menuItemId);
      if (idx < 0) return prev;
      const nextQty = prev[idx].qty + delta;
      if (nextQty <= 0) {
        return prev.filter((_, i) => i !== idx);
      }
      if (delta > 0 && item && item.track_stock && !allowNegativeStock && nextQty > item.stock_qty) {
        onToast(`Only ${formatQty(item.stock_qty)} ${item.unit} of ${item.name} in stock.`, 'error');
        return prev;
      }
      const next = [...prev];
      next[idx] = { ...next[idx], qty: nextQty };
      return next;
    });
  };

  const removeCartLine = (menuItemId: number) => {
    setCart((prev) => prev.filter((c) => c.menu_item_id !== menuItemId));
  };

  const subtotalKobo = useMemo(
    () => cart.reduce((sum, item) => sum + Math.round(item.unit_price * item.qty), 0),
    [cart],
  );

  const taxCalc = useMemo(
    () => computeTaxesClient(taxes, subtotalKobo, 0),
    [taxes, subtotalKobo],
  );

  const selectedTab = useMemo(
    () => openTabs.find((t) => t.id === targetTabId) ?? null,
    [openTabs, targetTabId],
  );

  const filteredTabs = useMemo(() => {
    const q = tabSearch.trim().toLowerCase();
    if (!q) return openTabs;
    return openTabs.filter(
      (t) =>
        t.table_no.toLowerCase().includes(q) ||
        t.customer_name.toLowerCase().includes(q) ||
        t.waiter_name.toLowerCase().includes(q) ||
        t.number.toLowerCase().includes(q),
    );
  }, [openTabs, tabSearch]);

  const isOrderReady = useMemo(() => {
    if (cart.length === 0) return false;
    if (waiterId === null) return false;
    if (orderMode === 'add_tab') {
      return targetTabId !== null;
    }
    if (newSubMode === 'open_tab') {
      return tableNo.trim().length > 0 || customerName.trim().length > 0;
    }
    return true;
  }, [cart.length, waiterId, orderMode, targetTabId, newSubMode, tableNo, customerName]);

  const resetCartAfterOrder = () => {
    setCart([]);
    setTableNo('');
    setCustomerName('');
    setTargetTabId(null);
    setOrderMode('new');
  };

  const handlePrimaryAction = async () => {
    if (!isOrderReady || waiterId === null || submitting) return;

    if (orderMode === 'new' && newSubMode === 'pay_now') {
      setPaymentOpen(true);
      return;
    }

    setSubmitting(true);
    try {
      const items = cart.map((c) => ({
        menu_item_id: c.menu_item_id,
        qty: c.qty,
        notes: c.notes,
      }));

      if (orderMode === 'add_tab' && targetTabId !== null) {
        const res = await api.addRoundToTab({
          order_id: targetTabId,
          waiter_id: waiterId,
          items,
        });
        resetCartAfterOrder();
        await onOrderCompleted(
          `Round ${res.order.round_count} added to ${tabLabel(res.order.table_no, res.order.customer_name, res.order.number)} · docket printed`,
        );
      } else {
        const res = await api.placeOrder({
          kind: 'tab',
          waiter_id: waiterId,
          table_no: tableNo.trim(),
          customer_name: customerName.trim(),
          items,
        });
        resetCartAfterOrder();
        await onOrderCompleted(`Order ${res.order.number} placed · docket printed`);
      }
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickSaleConfirm = async (payload: PaymentCommitPayload) => {
    if (waiterId === null) return;
    setSubmitting(true);
    try {
      const res = await api.placeOrder({
        kind: 'quick',
        waiter_id: waiterId,
        table_no: tableNo.trim(),
        customer_name: customerName.trim(),
        items: cart.map((c) => ({
          menu_item_id: c.menu_item_id,
          qty: c.qty,
          notes: c.notes,
        })),
        payments: payload.payments,
        discount_total: payload.discount_total,
        discount_reason: payload.discount_reason,
        approver_pin: payload.approver_pin,
      });
      setPaymentOpen(false);
      resetCartAfterOrder();
      await onOrderCompleted(`Quick sale ${res.order.number} paid · docket & receipt printed`);
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const primaryButtonLabel =
    orderMode === 'new' && newSubMode === 'pay_now' ? 'Pay & Print' : 'Place Order';

  return (
    <div
      className="h-full w-full flex bg-canvas pos-no-select"
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Left Pane: Menu List */}
      <div className="flex-1 min-w-0 flex flex-col border-r border-hairline">
        {/* Controls Header */}
        <div className="px-6 pt-4 pb-3 border-b border-hairline space-y-3 shrink-0">
          <div className="flex items-center gap-3">
            <Segmented
              value={menuType}
              onChange={(val) => {
                setMenuType(val);
                setSelectedCategoryId(null);
              }}
              options={[
                { value: 'drink', label: 'Drinks' },
                { value: 'food', label: 'Food' },
              ]}
            />

            <div className="relative flex-1">
              <Search className="w-5 h-5 text-ink-3 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onFocus={() => showOskEnabled && setOskField('search')}
                placeholder={`Search ${menuType === 'drink' ? 'drinks' : 'food'}...`}
                className="pos-input pl-11 pr-10"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  className="w-10 h-10 absolute right-1 top-1/2 -translate-y-1/2 inline-flex items-center justify-center text-ink-2 hover:text-ink cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {showOskEnabled && (
              <button
                type="button"
                onClick={() => setOskField('search')}
                aria-label="Touch keyboard"
                className="w-12 h-12 rounded-[10px] bg-fill text-ink inline-flex items-center justify-center cursor-pointer press-feedback shrink-0"
              >
                <Keyboard className="w-5 h-5" />
              </button>
            )}
          </div>

          {/* Category Filter Chips */}
          <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => setSelectedCategoryId(null)}
              className={`h-10 px-4 rounded-[10px] text-[14px] font-medium shrink-0 cursor-pointer press-feedback ${
                selectedCategoryId === null
                  ? 'bg-accent text-on-accent'
                  : 'bg-fill text-ink-2 hover:text-ink'
              }`}
            >
              All
            </button>
            {visibleCategories.map((cat) => {
              const active = selectedCategoryId === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategoryId(cat.id)}
                  className={`h-10 px-4 rounded-[10px] text-[14px] font-medium shrink-0 cursor-pointer press-feedback ${
                    active ? 'bg-accent text-on-accent' : 'bg-fill text-ink-2 hover:text-ink'
                  }`}
                >
                  {cat.name}
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Menu List (NO cards, hairline rows, optional 2-col at >=1600px) */}
        <div className="flex-1 overflow-y-auto px-6">
          {filteredItems.length === 0 ? (
            <div className="py-20 text-center">
              <p className="text-[17px] font-medium text-ink">No items found</p>
              <p className="text-[14px] text-ink-2 mt-1">
                {menuItems.filter((m) => m.type === menuType).length === 0
                  ? `Add ${menuType === 'drink' ? 'drinks' : 'food'} in Inventory / Menu to begin selling.`
                  : 'Try a different search term or category.'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 2xl:grid-cols-2 2xl:gap-x-8">
              {filteredItems.map((item) => {
                const inCart = cartQtyMap.get(item.id) ?? 0;
                const outOfStock = item.track_stock && item.stock_qty <= 0 && !allowNegativeStock;
                const lowStock =
                  item.track_stock && item.stock_qty > 0 && item.stock_qty <= item.low_stock_at;

                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={outOfStock}
                    onClick={() => addItemToCart(item)}
                    className={`list-row-cv w-full min-h-[64px] py-2.5 px-2 flex items-center justify-between gap-4 border-b border-hairline text-left press-feedback ${
                      outOfStock
                        ? 'cursor-not-allowed'
                        : 'hover:bg-fill cursor-pointer'
                    }`}
                  >
                    <div className="min-w-0">
                      <div
                        className={`text-[17px] font-medium truncate ${
                          outOfStock ? 'text-ink-3' : 'text-ink'
                        }`}
                      >
                        {item.name}
                      </div>
                      <div className="text-[14px] flex items-center gap-1.5 mt-0.5">
                        <span className={outOfStock ? 'text-ink-3' : 'text-ink-2'}>
                          {item.unit}
                        </span>
                        {item.track_stock && (
                          <>
                            <span className="text-ink-3">·</span>
                            {outOfStock ? (
                              <span className="text-ink-3">out of stock</span>
                            ) : lowStock ? (
                              <span className="text-danger-ink font-medium tabular-nums">
                                {formatQty(item.stock_qty)} left
                              </span>
                            ) : (
                              <span className="text-ink-2 tabular-nums">
                                {formatQty(item.stock_qty)} in stock
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span
                        className={`text-[17px] font-medium tabular-nums ${
                          outOfStock ? 'text-ink-3' : 'text-ink'
                        }`}
                      >
                        {formatMoney(item.price)}
                      </span>
                      {inCart > 0 && (
                        <span className="min-w-[28px] h-7 px-2 rounded-full bg-accent text-on-accent text-[14px] font-semibold tabular-nums inline-flex items-center justify-center">
                          {formatQty(inCart)}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right Pane: Cart (Fixed 400px) */}
      <aside className="w-[400px] shrink-0 flex flex-col bg-canvas">
        {/* Waiter Selector (Required) */}
        <div className="px-5 py-3.5 border-b border-hairline flex items-center gap-3 shrink-0">
          <span className="text-[14px] font-medium text-ink-2 shrink-0">Waiter</span>
          <SelectSheet
            className="flex-1 min-w-0"
            placeholder={waiters.length === 0 ? 'Add waiters in Settings' : 'Select waiter...'}
            sheetTitle="Select Waiter"
            options={waiters.map((w) => ({ value: w.id, label: w.name }))}
            value={waiterId}
            onChange={handleWaiterChange}
            emptyText="No active waiters. Add staff with the Waiter role in Settings."
          />
          {cart.length > 0 && (
            <button
              type="button"
              onClick={() => setCart([])}
              title="Clear cart"
              aria-label="Clear cart"
              className="w-12 h-12 rounded-[10px] hover:bg-fill inline-flex items-center justify-center text-ink-2 hover:text-danger-ink cursor-pointer shrink-0"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Cart Lines */}
        <div className="flex-1 overflow-y-auto px-5">
          {cart.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center py-10">
              <p className="text-[16px] font-medium text-ink-2">Cart is empty</p>
              <p className="text-[14px] text-ink-3 mt-1">
                Tap items on the left. Switch freely between Drinks and Food.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-hairline">
              {cart.map((line) => (
                <div key={line.menu_item_id} className="py-3 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingLine(line);
                      setEditNote(line.notes);
                    }}
                    className="flex-1 min-w-0 text-left cursor-pointer py-1"
                  >
                    <div className="text-[15px] font-medium text-ink truncate">{line.name}</div>
                    {line.notes ? (
                      <div className="text-[13px] text-accent-ink truncate">
                        note: {line.notes}
                      </div>
                    ) : (
                      <div className="text-[13px] text-ink-2 tabular-nums">
                        {formatMoney(line.unit_price)} each
                      </div>
                    )}
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => updateCartQty(line.menu_item_id, -1)}
                      aria-label="Decrease quantity"
                      className="w-11 h-11 rounded-full bg-fill text-ink inline-flex items-center justify-center cursor-pointer press-feedback hover:brightness-95"
                    >
                      <Minus className="w-4 h-4" />
                    </button>
                    <span className="w-7 text-center text-[15px] font-semibold tabular-nums text-ink">
                      {formatQty(line.qty)}
                    </span>
                    <button
                      type="button"
                      onClick={() => updateCartQty(line.menu_item_id, 1)}
                      aria-label="Increase quantity"
                      className="w-11 h-11 rounded-full bg-fill text-ink inline-flex items-center justify-center cursor-pointer press-feedback hover:brightness-95"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="w-[74px] text-right text-[15px] font-semibold tabular-nums text-ink shrink-0">
                    {formatMoney(Math.round(line.unit_price * line.qty))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Bottom Summary + Order Mode + CTA */}
        <div className="px-5 pt-3.5 pb-4 border-t border-hairline space-y-3 shrink-0 bg-canvas">
          {/* Totals */}
          <div className="space-y-1">
            <div className="flex justify-between text-[14px] text-ink-2">
              <span>Subtotal</span>
              <span className="tabular-nums text-ink">{formatMoney(subtotalKobo)}</span>
            </div>
            {taxCalc.taxLines.map((t) => (
              <div key={t.name} className="flex justify-between text-[14px] text-ink-2">
                <span>
                  {t.name} {t.inclusive ? '(incl.)' : ''}
                </span>
                <span className="tabular-nums text-ink">{formatMoney(t.amount)}</span>
              </div>
            ))}
            <div className="flex justify-between items-baseline pt-1">
              <span className="text-[16px] font-semibold text-ink">Total</span>
              <span className="text-[32px] font-bold text-ink tabular-nums leading-none">
                {formatMoney(taxCalc.total, currency)}
              </span>
            </div>
          </div>

          {/* New Order vs Add to Tab */}
          <Segmented
            fullWidth
            value={orderMode}
            onChange={(val) => {
              setOrderMode(val);
              if (val === 'add_tab' && !targetTabId) {
                setTabPickerOpen(true);
              }
            }}
            options={[
              { value: 'new', label: 'New Order' },
              { value: 'add_tab', label: 'Add to Tab', badge: openTabs.length || undefined },
            ]}
          />

          {orderMode === 'new' ? (
            <>
              <Segmented
                fullWidth
                value={newSubMode}
                onChange={setNewSubMode}
                options={[
                  { value: 'pay_now', label: 'Pay Now' },
                  { value: 'open_tab', label: 'Open Tab' },
                ]}
              />

              {newSubMode === 'open_tab' && (
                <div className="grid grid-cols-5 gap-2">
                  <div className="col-span-2">
                    <input
                      type="text"
                      value={tableNo}
                      onChange={(e) => setTableNo(e.target.value)}
                      onFocus={() => showOskEnabled && setOskField('table')}
                      placeholder="Table #"
                      className="pos-input"
                    />
                  </div>
                  <div className="col-span-3">
                    <input
                      type="text"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      onFocus={() => showOskEnabled && setOskField('customer')}
                      placeholder="Customer name"
                      className="pos-input"
                    />
                  </div>
                </div>
              )}
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                setTabSearch('');
                setTabPickerOpen(true);
              }}
              className={`w-full h-14 px-4 rounded-[10px] text-left flex items-center justify-between gap-2 cursor-pointer press-feedback ${
                selectedTab
                  ? 'bg-fill border-l-[3px] border-l-accent'
                  : 'bg-fill text-ink-2'
              }`}
            >
              {selectedTab ? (
                <>
                  <div className="min-w-0">
                    <div className="text-[15px] font-semibold text-ink truncate">
                      {tabLabel(selectedTab.table_no, selectedTab.customer_name, selectedTab.number)}
                    </div>
                    <div className="text-[13px] text-ink-2 truncate">
                      {selectedTab.waiter_name} · {formatAge(selectedTab.opened_at)}
                    </div>
                  </div>
                  <span className="text-[15px] font-semibold tabular-nums text-ink shrink-0">
                    {formatMoney(selectedTab.total, currency)}
                  </span>
                </>
              ) : (
                <span className="text-[15px] text-ink-2">Tap to choose an open tab...</span>
              )}
            </button>
          )}

          {/* Primary 64px Solid Green CTA */}
          <Button
            variant="primary"
            size="lg"
            fullWidth
            disabled={!isOrderReady || submitting}
            onClick={() => void handlePrimaryAction()}
          >
            {submitting ? 'Placing...' : primaryButtonLabel}
          </Button>
        </div>
      </aside>

      {/* Open Tab Picker Sheet */}
      <Sheet
        open={tabPickerOpen}
        title="Select Open Tab"
        subtitle={`${openTabs.length} open tab(s)`}
        onClose={() => setTabPickerOpen(false)}
        width={460}
      >
        <div className="relative mb-4">
          <Search className="w-5 h-5 text-ink-3 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={tabSearch}
            onChange={(e) => setTabSearch(e.target.value)}
            placeholder="Search table, guest, or waiter..."
            className="pos-input pl-11"
          />
        </div>
        {filteredTabs.length === 0 ? (
          <div className="py-16 text-center text-ink-2 text-[15px]">No open tabs found.</div>
        ) : (
          <div className="divide-y divide-hairline">
            {filteredTabs.map((t) => {
              const selected = t.id === targetTabId;
              const overdue = minutesSince(t.opened_at) >= tabAgeWarnMins;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setTargetTabId(t.id);
                    setTabPickerOpen(false);
                  }}
                  className={`w-full py-3.5 px-3 flex items-center justify-between gap-3 text-left cursor-pointer press-feedback ${
                    selected ? 'bg-fill border-l-[3px] border-l-accent' : 'hover:bg-fill'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-[17px] font-medium text-ink truncate">
                      {tabLabel(t.table_no, t.customer_name, t.number)}
                    </div>
                    <div className="text-[14px] text-ink-2 flex items-center gap-2 mt-0.5">
                      <span>{t.waiter_name}</span>
                      <span>·</span>
                      <span>{t.item_count} items</span>
                      <span>·</span>
                      <span className={overdue ? 'text-danger-ink font-medium' : ''}>
                        {formatAge(t.opened_at)}
                      </span>
                    </div>
                  </div>
                  <div className="text-[17px] font-semibold tabular-nums text-ink shrink-0">
                    {formatMoney(t.total, currency)}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </Sheet>

      {/* Cart Line Note & Remove Modal */}
      <Modal
        open={editingLine !== null}
        title={editingLine?.name ?? ''}
        subtitle="Add kitchen/bar note or remove from cart"
        onClose={() => setEditingLine(null)}
        maxWidth={420}
        footer={
          <>
            {editingLine && (
              <Button
                variant="danger"
                onClick={() => {
                  removeCartLine(editingLine.menu_item_id);
                  setEditingLine(null);
                }}
              >
                Remove
              </Button>
            )}
            <Button
              variant="primary"
              onClick={() => {
                if (editingLine) {
                  setCart((prev) =>
                    prev.map((c) =>
                      c.menu_item_id === editingLine.menu_item_id
                        ? { ...c, notes: editNote.trim() }
                        : c,
                    ),
                  );
                }
                setEditingLine(null);
              }}
            >
              Save Note
            </Button>
          </>
        }
      >
        <div>
          <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
            Preparation Note
          </label>
          <input
            type="text"
            value={editNote}
            onChange={(e) => setEditNote(e.target.value)}
            onFocus={() => showOskEnabled && setOskField('note')}
            placeholder="e.g. chilled, no ice, extra pepper"
            className="pos-input"
          />
        </div>
      </Modal>

      {/* Quick Sale Payment Sheet */}
      <PaymentSheet
        open={paymentOpen}
        title="Quick Sale Payment"
        subtitle={`Waiter: ${waiters.find((w) => w.id === waiterId)?.name ?? ''} · Cashier: ${user.name}`}
        subtotalKobo={subtotalKobo}
        taxes={taxes}
        paymentMethods={paymentMethods}
        currency={currency}
        user={user}
        submitting={submitting}
        onClose={() => setPaymentOpen(false)}
        onConfirm={handleQuickSaleConfirm}
      />

      {/* Optional On-Screen Keyboard */}
      <OnScreenKeyboard
        open={oskField !== null}
        label={
          oskField === 'search'
            ? 'Search Menu'
            : oskField === 'table'
              ? 'Table Number'
              : oskField === 'customer'
                ? 'Customer Name'
                : 'Item Note'
        }
        value={
          oskField === 'search'
            ? search
            : oskField === 'table'
              ? tableNo
              : oskField === 'customer'
                ? customerName
                : editNote
        }
        onChange={(v) => {
          if (oskField === 'search') setSearch(v);
          else if (oskField === 'table') setTableNo(v);
          else if (oskField === 'customer') setCustomerName(v);
          else if (oskField === 'note') setEditNote(v);
        }}
        onClose={() => setOskField(null)}
      />
    </div>
  );
};
