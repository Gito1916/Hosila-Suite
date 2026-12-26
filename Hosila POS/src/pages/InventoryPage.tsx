import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Barcode, ClipboardCheck, Download, Plus, Printer, Scale, Search, Trash2, Upload } from 'lucide-react';
import { Category, MenuItem, StaffUser, StockMovement, Supplier } from '../lib/types';
import { api, extractError, hasPerm } from '../lib/api';
import { formatMoney, koboToInput, parseMoneyToKobo } from '../lib/money';
import { formatDateTimeShort, formatQty } from '../lib/format';
import { playScanBeep, useBarcodeScanner } from '../lib/useBarcodeScanner';
import { Button } from '../components/Button';
import { Segmented } from '../components/Segmented';
import { Sheet } from '../components/Sheet';
import { SelectSheet } from '../components/SelectSheet';
import { WeighLabelSheet } from '../components/WeighLabelSheet';

interface InventoryPageProps {
  categories: Category[];
  menuItems: MenuItem[];
  businessMode: 'restaurant' | 'retail' | 'hybrid';
  user: StaffUser;
  currency: string;
  onChanged: () => Promise<void>;
  onToast: (msg: string, kind?: 'info' | 'error') => void;
}

export const InventoryPage: React.FC<InventoryPageProps> = ({
  categories,
  menuItems,
  businessMode,
  user,
  currency,
  onChanged,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<'stock' | 'menu' | 'movements' | 'suppliers'>('stock');
  const [search, setSearch] = useState('');
  const [menuFilterType, setMenuFilterType] = useState<'retail' | 'drink' | 'food'>(
    businessMode === 'retail' ? 'retail' : 'drink',
  );
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [movementKind, setMovementKind] = useState<string>('');
  const [weighOpen, setWeighOpen] = useState(false);

  // Restock Sheet
  const [restockItem, setRestockItem] = useState<MenuItem | null>(null);
  const [restockMode, setRestockMode] = useState<'units' | 'packs'>('units');
  const [restockQty, setRestockQty] = useState('');
  const [restockPacks, setRestockPacks] = useState('');
  const [restockPackSize, setRestockPackSize] = useState('24');
  const [restockCost, setRestockCost] = useState('');
  const [restockSupplierId, setRestockSupplierId] = useState<number | null>(null);
  const [restockReason, setRestockReason] = useState('');

  // Adjust Sheet
  const [adjustItem, setAdjustItem] = useState<MenuItem | null>(null);
  const [adjustSign, setAdjustSign] = useState<'-' | '+'>('-');
  const [adjustQty, setAdjustQty] = useState('');
  const [adjustReason, setAdjustReason] = useState('Breakage / Wastage');

  // Stock Count Mode
  const [countMode, setCountMode] = useState(false);
  const [countedMap, setCountedMap] = useState<Record<number, string>>({});
  const [countNotes, setCountNotes] = useState('');

  // Menu Item Sheet
  const [itemSheetOpen, setItemSheetOpen] = useState(false);
  const [editItem, setEditItem] = useState<MenuItem | null>(null);
  const [mName, setMName] = useState('');
  const [mType, setMType] = useState<'retail' | 'drink' | 'food'>(
    businessMode === 'retail' ? 'retail' : 'drink',
  );
  const [mCatId, setMCatId] = useState<number | null>(null);
  const [mSku, setMSku] = useState('');
  const [mPlu, setMPlu] = useState('');
  const [mSoldBy, setMSoldBy] = useState<'unit' | 'weight'>('unit');
  const [mUnit, setMUnit] = useState('Bottle');
  const [mPrice, setMPrice] = useState('');
  const [mCost, setMCost] = useState('');
  const [mTrack, setMTrack] = useState(true);
  const [mStock, setMStock] = useState('0');
  const [mLow, setMLow] = useState('5');
  const [mAvail, setMAvail] = useState(true);
  const [mInitialBarcode, setMInitialBarcode] = useState('');

  // Inline Barcode Manager inside Item Editor
  const [newBcCode, setNewBcCode] = useState('');
  const [newBcPackQty, setNewBcPackQty] = useState('1');
  const [newBcPackPrice, setNewBcPackPrice] = useState('');
  const [newBcLabel, setNewBcLabel] = useState('');

  // Category Sheet
  const [catSheetOpen, setCatSheetOpen] = useState(false);
  const [catName, setCatName] = useState('');
  const [catType, setCatType] = useState<'retail' | 'drink' | 'food'>(
    businessMode === 'retail' ? 'retail' : 'drink',
  );

  // Supplier Sheet
  const [supSheetOpen, setSupSheetOpen] = useState(false);
  const [editSup, setEditSup] = useState<Supplier | null>(null);
  const [supName, setSupName] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supNotes, setSupNotes] = useState('');

  const [busy, setBusy] = useState(false);
  const csvInputRef = useRef<HTMLInputElement | null>(null);

  const canStock = hasPerm(user, 'inventory_stock');
  const canMenu = hasPerm(user, 'menu_edit');

  const loadSuppliers = async () => {
    try {
      setSuppliers(await api.listSuppliers());
    } catch {}
  };

  const loadMovements = async () => {
    try {
      setMovements(await api.listStockMovements({ kind: movementKind || null }));
    } catch {}
  };

  useEffect(() => {
    void loadSuppliers();
  }, []);

  useEffect(() => {
    if (subTab === 'movements') {
      void loadMovements();
    }
  }, [subTab, movementKind]);

  const trackedDrinks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return menuItems.filter(
      (m) =>
        m.track_stock &&
        (!q ||
          m.name.toLowerCase().includes(q) ||
          m.category_name.toLowerCase().includes(q) ||
          m.sku.toLowerCase().includes(q) ||
          m.plu.toLowerCase().includes(q) ||
          m.barcodes.some((b) => b.barcode.toLowerCase().includes(q))),
    );
  }, [menuItems, search]);

  const filteredMenu = useMemo(() => {
    const q = search.trim().toLowerCase();
    return menuItems.filter(
      (m) =>
        m.type === menuFilterType &&
        (!q ||
          m.name.toLowerCase().includes(q) ||
          m.category_name.toLowerCase().includes(q) ||
          m.sku.toLowerCase().includes(q) ||
          m.plu.toLowerCase().includes(q) ||
          m.barcodes.some((b) => b.barcode.toLowerCase().includes(q))),
    );
  }, [menuItems, menuFilterType, search]);

  // Keep editItem fresh when menuItems reloads (e.g. after adding/deleting a barcode)
  const liveEditItem = useMemo(
    () => (editItem ? menuItems.find((m) => m.id === editItem.id) ?? editItem : null),
    [editItem, menuItems],
  );

  const openRestock = useCallback((item: MenuItem) => {
    setRestockItem(item);
    setRestockMode('units');
    setRestockQty('');
    setRestockPacks('');
    setRestockPackSize('24');
    setRestockCost(koboToInput(item.cost));
    setRestockSupplierId(null);
    setRestockReason('');
  }, []);

  const handleRestock = async () => {
    if (!restockItem) return;
    setBusy(true);
    try {
      await api.restockDrink({
        menu_item_id: restockItem.id,
        qty: Number(restockQty) || 0,
        packs: restockMode === 'packs' ? Number(restockPacks) || 0 : undefined,
        units_per_pack: restockMode === 'packs' ? Number(restockPackSize) || 0 : undefined,
        unit_cost: parseMoneyToKobo(restockCost),
        supplier_id: restockSupplierId,
        reason: restockReason.trim() || undefined,
      });
      setRestockItem(null);
      await onChanged();
      onToast(`Restocked ${restockItem.name}.`);
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const openAdjust = (item: MenuItem) => {
    setAdjustItem(item);
    setAdjustSign('-');
    setAdjustQty('');
    setAdjustReason('Breakage / Wastage');
  };

  const handleAdjust = async () => {
    if (!adjustItem) return;
    const raw = Math.abs(Number(adjustQty) || 0);
    const delta = adjustSign === '-' ? -raw : raw;
    setBusy(true);
    try {
      await api.adjustStock({
        menu_item_id: adjustItem.id,
        qty_delta: delta,
        reason: adjustReason,
      });
      setAdjustItem(null);
      await onChanged();
      onToast(`Stock adjusted for ${adjustItem.name}.`);
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handlePostCount = async () => {
    const lines = Object.entries(countedMap)
      .filter(([, v]) => v.trim() !== '')
      .map(([id, v]) => ({ menu_item_id: Number(id), counted_qty: Number(v) }))
      .filter((l) => Number.isFinite(l.counted_qty) && l.counted_qty >= 0);
    if (lines.length === 0) {
      onToast('Enter at least one counted quantity.', 'error');
      return;
    }
    setBusy(true);
    try {
      const n = await api.postStockCount(lines, countNotes.trim() || undefined);
      setCountMode(false);
      setCountedMap({});
      setCountNotes('');
      await onChanged();
      onToast(`Stock count posted (${n} item(s) adjusted).`);
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const openItemEditor = useCallback(
    (item: MenuItem | null, prefillBarcode?: string) => {
      setEditItem(item);
      setNewBcCode('');
      setNewBcPackQty('1');
      setNewBcPackPrice('');
      setNewBcLabel('');
      if (item) {
        setMName(item.name);
        setMType(item.type);
        setMCatId(item.category_id);
        setMSku(item.sku || '');
        setMPlu(item.plu || '');
        setMSoldBy(item.sold_by || 'unit');
        setMUnit(item.unit);
        setMPrice(koboToInput(item.price));
        setMCost(koboToInput(item.cost));
        setMTrack(item.track_stock);
        setMStock(String(item.stock_qty));
        setMLow(String(item.low_stock_at));
        setMAvail(item.available);
        setMInitialBarcode('');
      } else {
        const defaultType: 'retail' | 'drink' | 'food' =
          prefillBarcode
            ? businessMode === 'restaurant'
              ? 'drink'
              : 'retail'
            : menuFilterType;
        setMName('');
        setMType(defaultType);
        const firstCat = categories.find((c) => c.type === defaultType) ?? categories[0];
        setMCatId(firstCat?.id ?? null);
        setMSku('');
        setMPlu('');
        setMSoldBy('unit');
        setMUnit(defaultType === 'drink' ? 'Bottle' : defaultType === 'retail' ? 'Pcs' : 'Portion');
        setMPrice('');
        setMCost('');
        setMTrack(defaultType !== 'food');
        setMStock('0');
        setMLow('5');
        setMAvail(true);
        setMInitialBarcode(prefillBarcode ?? '');
      }
      setItemSheetOpen(true);
    },
    [businessMode, menuFilterType, categories],
  );

  // Barcode scanning on Inventory screen:
  // - Existing product -> opens Restock & Details sheet immediately
  // - Unknown barcode -> opens Add New Product sheet with barcode pre-filled
  const anySheetOpen =
    restockItem !== null ||
    adjustItem !== null ||
    itemSheetOpen ||
    catSheetOpen ||
    supSheetOpen ||
    weighOpen;

  useBarcodeScanner({
    enabled: !anySheetOpen,
    onScan: (code) => {
      void (async () => {
        try {
          const res = await api.lookupBarcode(code);
          if (res.kind === 'item' || res.kind === 'weighed') {
            playScanBeep(true);
            if (res.item.track_stock && canStock) {
              openRestock(res.item);
              onToast(`Found ${res.item.name} — ready to restock.`);
            } else if (canMenu) {
              openItemEditor(res.item);
            }
          } else if (res.kind === 'not_found') {
            if (canMenu) {
              playScanBeep(true);
              openItemEditor(null, res.barcode);
              onToast(`New barcode ${res.barcode} — enter product details to add to inventory.`);
            } else {
              playScanBeep(false);
              onToast(`Barcode ${res.barcode} not found in inventory.`, 'error');
            }
          }
        } catch (e) {
          playScanBeep(false);
          onToast(extractError(e), 'error');
        }
      })();
    },
  });

  const handleSaveItem = async () => {
    setBusy(true);
    try {
      await api.saveMenuItem({
        id: editItem?.id ?? null,
        category_id: mCatId,
        type: mType,
        name: mName.trim(),
        sku: mSku.trim() || undefined,
        plu: mPlu.trim() || undefined,
        sold_by: mSoldBy,
        unit: mUnit.trim(),
        price: parseMoneyToKobo(mPrice),
        cost: mType !== 'food' ? parseMoneyToKobo(mCost) : 0,
        track_stock: mType !== 'food' ? mTrack : false,
        stock_qty: editItem ? undefined : Number(mStock) || 0,
        low_stock_at: Number(mLow) || 5,
        available: mAvail,
        initial_barcode: !editItem && mInitialBarcode.trim() ? mInitialBarcode.trim() : undefined,
      });
      setItemSheetOpen(false);
      await onChanged();
      onToast(editItem ? 'Product updated.' : 'Product added to inventory.');
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = async () => {
    try {
      const csv = await api.exportMenuCsv();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `hosila_pos_menu_stock.csv`;
      a.click();
      URL.revokeObjectURL(url);
      onToast('CSV exported.');
    } catch (e) {
      onToast(extractError(e), 'error');
    }
  };

  const handleImportCsvFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const res = await api.importMenuCsv(text);
      await onChanged();
      onToast(`CSV imported: ${res.imported} new, ${res.updated} updated.`);
    } catch (err) {
      onToast(extractError(err), 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleSaveCategory = async () => {
    if (!catName.trim()) return;
    setBusy(true);
    try {
      await api.saveCategory({ name: catName.trim(), type: catType });
      setCatName('');
      await onChanged();
      onToast('Category added.');
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSupplier = async () => {
    setBusy(true);
    try {
      await api.saveSupplier({
        id: editSup?.id ?? null,
        name: supName.trim(),
        phone: supPhone.trim(),
        notes: supNotes.trim(),
      });
      setSupSheetOpen(false);
      await loadSuppliers();
      onToast('Supplier saved.');
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full w-full flex flex-col bg-canvas">
      {/* Top Bar */}
      <div className="px-6 py-4 border-b border-hairline flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-5">
          <h1 className="text-[28px] font-semibold text-ink">
            {businessMode === 'retail' ? 'Inventory' : 'Inventory & Menu'}
          </h1>
          <Segmented
            value={subTab}
            onChange={(v) => {
              setSubTab(v);
              setCountMode(false);
            }}
            options={[
              { value: 'stock', label: businessMode === 'restaurant' ? 'Drinks Stock' : 'Stock' },
              { value: 'menu', label: businessMode === 'retail' ? 'Catalogue' : 'Menu' },
              { value: 'movements', label: 'Stock Movements' },
              { value: 'suppliers', label: 'Suppliers' },
            ]}
          />
        </div>

        <div className="flex items-center gap-2">
          <input
            ref={csvInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={handleImportCsvFile}
          />
          {businessMode !== 'restaurant' && (
            <Button variant="secondary" onClick={() => setWeighOpen(true)}>
              <Scale className="w-4 h-4" />
              Weigh & Label
            </Button>
          )}
          {canMenu && (
            <Button variant="secondary" onClick={() => csvInputRef.current?.click()}>
              <Upload className="w-4 h-4" />
              Import CSV
            </Button>
          )}
          <Button variant="secondary" onClick={() => void handleExportCsv()}>
            <Download className="w-4 h-4" />
            Export CSV
          </Button>
        </div>
      </div>

      {/* Sub-tab Content */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {subTab === 'stock' && (
          <>
            <div className="px-6 py-3 border-b border-hairline flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3">
                <div className="relative w-80">
                  <Search className="w-4 h-4 text-ink-3 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={
                      businessMode === 'restaurant'
                        ? 'Search drinks...'
                        : 'Search or scan barcode to restock/add...'
                    }
                    className="pos-input pl-11"
                  />
                </div>
                {businessMode !== 'restaurant' && (
                  <span className="text-[13px] text-ink-2 inline-flex items-center gap-1.5">
                    <Barcode className="w-4 h-4 text-ink-3" />
                    Scan any barcode to restock or add
                  </span>
                )}
              </div>

              {canStock && (
                <div className="flex items-center gap-3">
                  {countMode ? (
                    <>
                      <input
                        type="text"
                        value={countNotes}
                        onChange={(e) => setCountNotes(e.target.value)}
                        placeholder="Count notes (optional)"
                        className="pos-input w-56"
                      />
                      <Button variant="secondary" onClick={() => setCountMode(false)}>
                        Cancel
                      </Button>
                      <Button variant="primary" disabled={busy} onClick={() => void handlePostCount()}>
                        Post Stock Count
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setCountedMap({});
                        setCountMode(true);
                      }}
                    >
                      <ClipboardCheck className="w-4 h-4" />
                      Stock Count Mode
                    </Button>
                  )}
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto px-6">
              <table className="w-full border-collapse">
                <thead className="sticky top-0 bg-canvas border-b border-hairline">
                  <tr className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                    <th className="py-3 text-left">Item</th>
                    <th className="py-3 text-left">Category</th>
                    <th className="py-3 text-left">Unit</th>
                    <th className="py-3 text-right">In Stock</th>
                    <th className="py-3 text-right">{countMode ? 'Counted' : 'Low Level'}</th>
                    <th className="py-3 text-right">{countMode ? 'Variance' : 'Cost'}</th>
                    {!countMode && <th className="py-3 text-right">Price</th>}
                    {!countMode && <th className="py-3 text-right">Stock Value</th>}
                    {!countMode && canStock && <th className="py-3 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {trackedDrinks.map((d) => {
                    const low = d.stock_qty <= d.low_stock_at;
                    const stockVal = Math.round(Math.max(0, d.stock_qty) * d.cost);
                    const countedVal = countedMap[d.id];
                    const hasCount = countedVal !== undefined && countedVal.trim() !== '';
                    const variance = hasCount ? Number(countedVal) - d.stock_qty : 0;

                    return (
                      <tr key={d.id} className="hover:bg-fill">
                        <td className="py-3.5 text-[16px] font-medium text-ink">{d.name}</td>
                        <td className="py-3.5 text-[14px] text-ink-2">{d.category_name}</td>
                        <td className="py-3.5 text-[14px] text-ink-2">{d.unit}</td>
                        <td
                          className={`py-3.5 text-right text-[16px] font-semibold tabular-nums ${
                            low ? 'text-danger-ink' : 'text-ink'
                          }`}
                        >
                          {formatQty(d.stock_qty)}
                        </td>
                        {countMode ? (
                          <>
                            <td className="py-2 text-right">
                              <input
                                type="number"
                                min="0"
                                step="any"
                                value={countedVal ?? ''}
                                onChange={(e) =>
                                  setCountedMap((p) => ({ ...p, [d.id]: e.target.value }))
                                }
                                placeholder={formatQty(d.stock_qty)}
                                className="pos-input w-28 ml-auto text-right tabular-nums"
                              />
                            </td>
                            <td
                              className={`py-3.5 text-right text-[15px] font-semibold tabular-nums ${
                                !hasCount
                                  ? 'text-ink-3'
                                  : variance < 0
                                    ? 'text-danger-ink'
                                    : variance > 0
                                      ? 'text-accent-ink'
                                      : 'text-ink-2'
                              }`}
                            >
                              {hasCount ? `${variance > 0 ? '+' : ''}${formatQty(variance)}` : '—'}
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="py-3.5 text-right text-[14px] text-ink-2 tabular-nums">
                              {formatQty(d.low_stock_at)}
                            </td>
                            <td className="py-3.5 text-right text-[15px] text-ink tabular-nums">
                              {formatMoney(d.cost)}
                            </td>
                            <td className="py-3.5 text-right text-[15px] text-ink tabular-nums">
                              {formatMoney(d.price)}
                            </td>
                            <td className="py-3.5 text-right text-[15px] font-medium text-ink tabular-nums">
                              {formatMoney(stockVal, currency)}
                            </td>
                            {canStock && (
                              <td className="py-2 text-right">
                                <div className="inline-flex gap-2">
                                  <Button variant="primary" onClick={() => openRestock(d)}>
                                    Restock
                                  </Button>
                                  <Button variant="secondary" onClick={() => openAdjust(d)}>
                                    Adjust
                                  </Button>
                                </div>
                              </td>
                            )}
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {trackedDrinks.length === 0 && (
                <div className="py-16 text-center text-ink-2 text-[15px]">
                  No stock-tracked drinks yet. Add drinks in the Menu tab.
                </div>
              )}
            </div>
          </>
        )}

        {subTab === 'menu' && (
          <>
            <div className="px-6 py-3 border-b border-hairline flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3">
                <Segmented
                  value={menuFilterType}
                  onChange={setMenuFilterType}
                  options={
                    businessMode === 'restaurant'
                      ? [
                          { value: 'drink', label: 'Drinks' },
                          { value: 'food', label: 'Food' },
                        ]
                      : businessMode === 'retail'
                        ? [
                            { value: 'retail', label: 'Products' },
                            { value: 'drink', label: 'Drinks' },
                          ]
                        : [
                            { value: 'retail', label: 'Retail' },
                            { value: 'drink', label: 'Drinks' },
                            { value: 'food', label: 'Food' },
                          ]
                  }
                />
                <div className="relative w-72">
                  <Search className="w-4 h-4 text-ink-3 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search name, SKU, barcode..."
                    className="pos-input pl-11"
                  />
                </div>
              </div>
              {canMenu && (
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setCatType(menuFilterType);
                      setCatSheetOpen(true);
                    }}
                  >
                    Categories
                  </Button>
                  <Button variant="primary" onClick={() => openItemEditor(null)}>
                    <Plus className="w-4 h-4" />
                    Add{' '}
                    {menuFilterType === 'retail'
                      ? 'Product'
                      : menuFilterType === 'drink'
                        ? 'Drink'
                        : 'Food Item'}
                  </Button>
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto px-6">
              <table className="w-full border-collapse">
                <thead className="sticky top-0 bg-canvas border-b border-hairline">
                  <tr className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                    <th className="py-3 text-left">Name</th>
                    <th className="py-3 text-left">Category</th>
                    <th className="py-3 text-left">Unit</th>
                    <th className="py-3 text-right">Price</th>
                    {menuFilterType !== 'food' && <th className="py-3 text-right">Cost</th>}
                    {menuFilterType !== 'food' && <th className="py-3 text-right">Stock</th>}
                    <th className="py-3 text-center">Available</th>
                    {canMenu && <th className="py-3 text-right">Edit</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {filteredMenu.map((m) => (
                    <tr key={m.id} className="hover:bg-fill">
                      <td className="py-3.5">
                        <div className="text-[16px] font-medium text-ink">{m.name}</div>
                        {(m.barcodes.length > 0 || m.plu || m.sku) && (
                          <div className="text-[12px] font-mono text-ink-2 mt-0.5">
                            {m.sold_by === 'weight' && m.plu ? `PLU ${m.plu}` : ''}
                            {m.barcodes.length > 0
                              ? `${m.sold_by === 'weight' && m.plu ? ' · ' : ''}${m.barcodes[0].barcode}${
                                  m.barcodes.length > 1 ? ` (+${m.barcodes.length - 1})` : ''
                                }`
                              : ''}
                            {m.sku ? ` · ${m.sku}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 text-[14px] text-ink-2">{m.category_name}</td>
                      <td className="py-3.5 text-[14px] text-ink-2">
                        {m.sold_by === 'weight' ? 'kg (Weighed)' : m.unit}
                      </td>
                      <td className="py-3.5 text-right text-[16px] font-medium tabular-nums text-ink">
                        {formatMoney(m.price, currency)}
                        {m.sold_by === 'weight' ? '/kg' : ''}
                      </td>
                      {menuFilterType !== 'food' && (
                        <td className="py-3.5 text-right text-[14px] tabular-nums text-ink-2">
                          {formatMoney(m.cost)}
                        </td>
                      )}
                      {menuFilterType !== 'food' && (
                        <td className="py-3.5 text-right text-[14px] tabular-nums text-ink">
                          {m.track_stock ? formatQty(m.stock_qty) : 'Untracked'}
                        </td>
                      )}
                      <td className="py-2 text-center">
                        <button
                          type="button"
                          disabled={!canMenu}
                          onClick={async () => {
                            try {
                              await api.toggleMenuItemAvailable(m.id, !m.available);
                              await onChanged();
                            } catch (e) {
                              onToast(extractError(e), 'error');
                            }
                          }}
                          className={`h-9 px-3 rounded-[8px] text-[13px] font-semibold cursor-pointer ${
                            m.available
                              ? 'bg-accent text-on-accent'
                              : 'bg-fill text-ink-2'
                          }`}
                        >
                          {m.available ? 'Active' : 'Hidden'}
                        </button>
                      </td>
                      {canMenu && (
                        <td className="py-2 text-right">
                          <Button variant="ghost" onClick={() => openItemEditor(m)}>
                            Edit
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {subTab === 'movements' && (
          <>
            <div className="px-6 py-3 border-b border-hairline flex items-center gap-2 shrink-0">
              {[
                { v: '', l: 'All' },
                { v: 'sale', l: 'Sales' },
                { v: 'restock', l: 'Restocks' },
                { v: 'adjust', l: 'Adjustments' },
                { v: 'count', l: 'Counts' },
                { v: 'void_return', l: 'Void Returns' },
                { v: 'refund_return', l: 'Refund Returns' },
              ].map((opt) => (
                <button
                  key={opt.v}
                  type="button"
                  onClick={() => setMovementKind(opt.v)}
                  className={`h-10 px-3.5 rounded-[8px] text-[14px] font-medium cursor-pointer ${
                    movementKind === opt.v ? 'bg-accent text-on-accent' : 'bg-fill text-ink-2'
                  }`}
                >
                  {opt.l}
                </button>
              ))}
            </div>
            <div className="flex-1 overflow-y-auto px-6">
              <table className="w-full border-collapse">
                <thead className="sticky top-0 bg-canvas border-b border-hairline">
                  <tr className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                    <th className="py-3 text-left">Time</th>
                    <th className="py-3 text-left">Item</th>
                    <th className="py-3 text-left">Type</th>
                    <th className="py-3 text-right">Qty</th>
                    <th className="py-3 text-right">Unit Cost</th>
                    <th className="py-3 text-left pl-4">Ref / Reason</th>
                    <th className="py-3 text-left">Staff</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {movements.map((mv) => (
                    <tr key={mv.id} className="hover:bg-fill">
                      <td className="py-3 text-[14px] text-ink-2 tabular-nums">
                        {formatDateTimeShort(mv.created_at)}
                      </td>
                      <td className="py-3 text-[15px] font-medium text-ink">{mv.item_name}</td>
                      <td className="py-3 text-[13px] uppercase font-semibold text-ink-2">
                        {mv.kind.replace('_', ' ')}
                      </td>
                      <td
                        className={`py-3 text-right text-[15px] font-semibold tabular-nums ${
                          mv.qty_delta < 0 ? 'text-danger-ink' : 'text-accent-ink'
                        }`}
                      >
                        {mv.qty_delta > 0 ? '+' : ''}
                        {formatQty(mv.qty_delta)} {mv.unit}
                      </td>
                      <td className="py-3 text-right text-[14px] tabular-nums text-ink-2">
                        {formatMoney(mv.unit_cost)}
                      </td>
                      <td className="py-3 pl-4 text-[14px] text-ink-2">
                        {mv.ref_order_number || mv.supplier_name || mv.reason}
                      </td>
                      <td className="py-3 text-[14px] text-ink">{mv.by_name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {subTab === 'suppliers' && (
          <>
            <div className="px-6 py-3 border-b border-hairline flex justify-end shrink-0">
              {canStock && (
                <Button
                  variant="primary"
                  onClick={() => {
                    setEditSup(null);
                    setSupName('');
                    setSupPhone('');
                    setSupNotes('');
                    setSupSheetOpen(true);
                  }}
                >
                  <Plus className="w-4 h-4" />
                  Add Supplier
                </Button>
              )}
            </div>
            <div className="flex-1 overflow-y-auto px-6">
              <table className="w-full border-collapse">
                <thead className="sticky top-0 bg-canvas border-b border-hairline">
                  <tr className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                    <th className="py-3 text-left">Supplier</th>
                    <th className="py-3 text-left">Phone</th>
                    <th className="py-3 text-left">Notes</th>
                    {canStock && <th className="py-3 text-right">Edit</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {suppliers.map((s) => (
                    <tr key={s.id} className="hover:bg-fill">
                      <td className="py-3.5 text-[16px] font-medium text-ink">{s.name}</td>
                      <td className="py-3.5 text-[15px] text-ink-2 tabular-nums">{s.phone || '—'}</td>
                      <td className="py-3.5 text-[14px] text-ink-2">{s.notes || '—'}</td>
                      {canStock && (
                        <td className="py-2 text-right">
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setEditSup(s);
                              setSupName(s.name);
                              setSupPhone(s.phone);
                              setSupNotes(s.notes);
                              setSupSheetOpen(true);
                            }}
                          >
                            Edit
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Restock Sheet */}
      <Sheet
        open={restockItem !== null}
        title={`Restock ${restockItem?.name ?? ''}`}
        subtitle={`Current stock: ${restockItem ? formatQty(restockItem.stock_qty) : 0} ${restockItem?.unit ?? ''}`}
        onClose={() => setRestockItem(null)}
        footer={
          <div className="flex gap-3">
            {restockItem && canMenu && (
              <Button
                variant="secondary"
                onClick={() => {
                  const target = restockItem;
                  setRestockItem(null);
                  openItemEditor(target);
                }}
              >
                Edit Details
              </Button>
            )}
            <Button variant="primary" size="lg" fullWidth disabled={busy} onClick={() => void handleRestock()}>
              Confirm Restock
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <Segmented
            fullWidth
            value={restockMode}
            onChange={setRestockMode}
            options={[
              { value: 'units', label: `Single ${restockItem?.unit ?? 'Units'}` },
              { value: 'packs', label: 'Crates / Packs' },
            ]}
          />
          {restockMode === 'units' ? (
            <div>
              <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                Quantity to Add
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={restockQty}
                onChange={(e) => setRestockQty(e.target.value)}
                className="pos-input tabular-nums"
                placeholder="e.g. 24"
              />
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  Number of Packs/Crates
                </label>
                <input
                  type="number"
                  min="0"
                  value={restockPacks}
                  onChange={(e) => setRestockPacks(e.target.value)}
                  className="pos-input tabular-nums"
                  placeholder="e.g. 2"
                />
              </div>
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  Units per Pack
                </label>
                <input
                  type="number"
                  min="1"
                  value={restockPackSize}
                  onChange={(e) => setRestockPackSize(e.target.value)}
                  className="pos-input tabular-nums"
                  placeholder="24"
                />
              </div>
              <div className="col-span-2 text-[14px] text-accent-ink font-medium tabular-nums">
                Total units to add: {((Number(restockPacks) || 0) * (Number(restockPackSize) || 0))} {restockItem?.unit}
              </div>
            </div>
          )}

          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Cost per Unit ({currency})
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={restockCost}
              onChange={(e) => setRestockCost(e.target.value)}
              className="pos-input tabular-nums"
            />
          </div>

          <SelectSheet
            label="Supplier (Optional)"
            placeholder="Select supplier"
            sheetTitle="Select Supplier"
            options={suppliers.map((s) => ({ value: s.id, label: s.name, subtitle: s.phone }))}
            value={restockSupplierId}
            onChange={setRestockSupplierId}
            allowClear
            onClear={() => setRestockSupplierId(null)}
          />

          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Reference / Notes
            </label>
            <input
              type="text"
              value={restockReason}
              onChange={(e) => setRestockReason(e.target.value)}
              placeholder="Invoice # or delivery note"
              className="pos-input"
            />
          </div>
        </div>
      </Sheet>

      {/* Adjust Sheet */}
      <Sheet
        open={adjustItem !== null}
        title={`Adjust ${adjustItem?.name ?? ''}`}
        subtitle={`Current stock: ${adjustItem ? formatQty(adjustItem.stock_qty) : 0}`}
        onClose={() => setAdjustItem(null)}
        footer={
          <Button variant="primary" size="lg" fullWidth disabled={busy} onClick={() => void handleAdjust()}>
            Post Adjustment
          </Button>
        }
      >
        <div className="space-y-4">
          <Segmented
            fullWidth
            value={adjustSign}
            onChange={setAdjustSign}
            options={[
              { value: '-', label: 'Remove (Wastage / Breakage)' },
              { value: '+', label: 'Add (Correction)' },
            ]}
          />
          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Quantity
            </label>
            <input
              type="number"
              min="0"
              step="any"
              value={adjustQty}
              onChange={(e) => setAdjustQty(e.target.value)}
              className="pos-input tabular-nums"
              placeholder="1"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Reason *
            </label>
            <input
              type="text"
              value={adjustReason}
              onChange={(e) => setAdjustReason(e.target.value)}
              className="pos-input"
            />
          </div>
        </div>
      </Sheet>

      {/* Menu Item Editor Sheet */}
      <Sheet
        open={itemSheetOpen}
        title={editItem ? `Edit ${editItem.name}` : 'New Menu Item'}
        onClose={() => setItemSheetOpen(false)}
        footer={
          <div className="flex gap-3">
            {editItem && (
              <Button
                variant="danger"
                onClick={async () => {
                  try {
                    await api.deleteMenuItem(editItem.id);
                    setItemSheetOpen(false);
                    await onChanged();
                    onToast('Item archived (stock history preserved).');
                  } catch (e) {
                    onToast(extractError(e), 'error');
                  }
                }}
              >
                Archive
              </Button>
            )}
            <Button variant="primary" size="lg" fullWidth disabled={busy} onClick={() => void handleSaveItem()}>
              Save Item
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <Segmented
            fullWidth
            value={mType}
            onChange={(t) => {
              setMType(t);
              setMTrack(t !== 'food');
              if (!editItem) {
                setMUnit(t === 'drink' ? 'Bottle' : t === 'retail' ? 'Pcs' : 'Portion');
              }
            }}
            options={[
              { value: 'retail', label: 'Retail Product' },
              { value: 'drink', label: 'Drink' },
              { value: 'food', label: 'Food' },
            ]}
          />
          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Product / Item Name *
            </label>
            <input type="text" value={mName} onChange={(e) => setMName(e.target.value)} className="pos-input" />
          </div>
          <SelectSheet
            label="Category"
            placeholder="Select category"
            sheetTitle="Select Category"
            options={categories
              .filter((c) => c.type === mType)
              .map((c) => ({ value: c.id, label: c.name }))}
            value={mCatId}
            onChange={setMCatId}
          />
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                Sold By
              </label>
              <Segmented
                fullWidth
                value={mSoldBy}
                onChange={(v) => {
                  setMSoldBy(v);
                  if (v === 'weight') setMUnit('kg');
                }}
                options={[
                  { value: 'unit', label: 'Unit' },
                  { value: 'weight', label: 'Weight (kg)' },
                ]}
              />
            </div>
            <div>
              <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                {mSoldBy === 'weight' ? 'PLU (Auto 5-digit)' : 'SKU (Optional)'}
              </label>
              {mSoldBy === 'weight' ? (
                <input
                  type="text"
                  value={mPlu}
                  onChange={(e) => setMPlu(e.target.value.replace(/\D/g, '').slice(0, 5))}
                  placeholder="Auto-assigned"
                  className="pos-input font-mono tabular-nums"
                />
              ) : (
                <input
                  type="text"
                  value={mSku}
                  onChange={(e) => setMSku(e.target.value)}
                  placeholder="e.g. MILK-400"
                  className="pos-input font-mono"
                />
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                {mSoldBy === 'weight' ? `Price per kg (${currency}) *` : `Selling Price (${currency}) *`}
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={mPrice}
                onChange={(e) => setMPrice(e.target.value)}
                className="pos-input tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                Unit
              </label>
              <input type="text" value={mUnit} onChange={(e) => setMUnit(e.target.value)} className="pos-input" />
            </div>
          </div>

          {!editItem && mSoldBy === 'unit' && (
            <div>
              <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                Barcode (Scan or Type — Optional)
              </label>
              <input
                type="text"
                value={mInitialBarcode}
                onChange={(e) => setMInitialBarcode(e.target.value)}
                placeholder="e.g. 5449000000996"
                className="pos-input font-mono"
              />
            </div>
          )}

          {mType !== 'food' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                    Cost Price ({currency})
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={mCost}
                    onChange={(e) => setMCost(e.target.value)}
                    className="pos-input tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                    Low Stock Alert At
                  </label>
                  <input
                    type="number"
                    value={mLow}
                    onChange={(e) => setMLow(e.target.value)}
                    className="pos-input tabular-nums"
                  />
                </div>
              </div>
              {!editItem && (
                <div>
                  <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                    Opening Stock Quantity
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={mStock}
                    onChange={(e) => setMStock(e.target.value)}
                    className="pos-input tabular-nums"
                  />
                </div>
              )}
              <label className="flex items-center gap-3 h-12 cursor-pointer">
                <input
                  type="checkbox"
                  checked={mTrack}
                  onChange={(e) => setMTrack(e.target.checked)}
                  className="w-5 h-5 accent-[#6AD4B0]"
                />
                <span className="text-[15px] text-ink">Deduct from inventory on sale</span>
              </label>
            </>
          )}

          {/* Barcodes & Pack Sizes Manager (for existing items) */}
          {liveEditItem && (
            <div className="pt-4 border-t border-hairline space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                  Barcodes & Label Printing
                </span>
                <div className="flex items-center gap-2">
                  {liveEditItem.sold_by === 'unit' && (
                    <Button
                      variant="secondary"
                      onClick={async () => {
                        try {
                          const created = await api.generateItemBarcode(liveEditItem.id);
                          await onChanged();
                          onToast(`Generated barcode ${created.barcode}.`);
                        } catch (e) {
                          onToast(extractError(e), 'error');
                        }
                      }}
                      className="h-9 px-3 text-[13px]"
                    >
                      Generate EAN-13
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    onClick={async () => {
                      if (liveEditItem.sold_by === 'weight') {
                        setItemSheetOpen(false);
                        setWeighOpen(true);
                        return;
                      }
                      try {
                        const res = await api.printItemBarcodeLabel(liveEditItem.id, null, 1);
                        onToast(`Label printed (${res.barcode}).`);
                      } catch (e) {
                        onToast(extractError(e), 'error');
                      }
                    }}
                    className="h-9 px-3 text-[13px]"
                  >
                    <Printer className="w-4 h-4" />
                    Print Label
                  </Button>
                </div>
              </div>

              {liveEditItem.barcodes.length > 0 && (
                <div className="divide-y divide-hairline border-y border-hairline">
                  {liveEditItem.barcodes.map((bc) => (
                    <div key={bc.id} className="py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[14px] font-mono font-medium text-ink truncate">
                          {bc.barcode}
                        </div>
                        <div className="text-[12px] text-ink-2">
                          {bc.label} · {formatQty(bc.pack_qty)} {liveEditItem.unit}
                          {bc.pack_price !== null ? ` · Pack ${formatMoney(bc.pack_price, currency)}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          title="Print label for this barcode"
                          onClick={async () => {
                            try {
                              await api.printItemBarcodeLabel(liveEditItem.id, bc.barcode, 1);
                              onToast(`Printed label for ${bc.barcode}.`);
                            } catch (e) {
                              onToast(extractError(e), 'error');
                            }
                          }}
                          className="w-9 h-9 rounded-[8px] hover:bg-fill inline-flex items-center justify-center text-ink cursor-pointer"
                        >
                          <Printer className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          title="Delete barcode"
                          onClick={async () => {
                            try {
                              await api.deleteItemBarcode(bc.id);
                              await onChanged();
                            } catch (e) {
                              onToast(extractError(e), 'error');
                            }
                          }}
                          className="w-9 h-9 rounded-[8px] hover:bg-fill inline-flex items-center justify-center text-danger-ink cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {liveEditItem.sold_by === 'unit' && (
                <div className="space-y-2 pt-1">
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={newBcCode}
                      onChange={(e) => setNewBcCode(e.target.value)}
                      placeholder="Add barcode..."
                      className="pos-input font-mono text-[14px]"
                    />
                    <input
                      type="text"
                      value={newBcLabel}
                      onChange={(e) => setNewBcLabel(e.target.value)}
                      placeholder="Label (e.g. 6-Pack)"
                      className="pos-input text-[14px]"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="number"
                      min="1"
                      step="any"
                      value={newBcPackQty}
                      onChange={(e) => setNewBcPackQty(e.target.value)}
                      placeholder="Pack qty (1)"
                      className="pos-input tabular-nums text-[14px]"
                    />
                    <input
                      type="text"
                      inputMode="decimal"
                      value={newBcPackPrice}
                      onChange={(e) => setNewBcPackPrice(e.target.value)}
                      placeholder="Pack price (opt)"
                      className="pos-input tabular-nums text-[14px]"
                    />
                    <Button
                      variant="secondary"
                      disabled={!newBcCode.trim()}
                      onClick={async () => {
                        try {
                          await api.saveItemBarcode({
                            menu_item_id: liveEditItem.id,
                            barcode: newBcCode.trim(),
                            pack_qty: Number(newBcPackQty) || 1,
                            pack_price: newBcPackPrice.trim()
                              ? parseMoneyToKobo(newBcPackPrice)
                              : null,
                            label: newBcLabel.trim() || undefined,
                          });
                          setNewBcCode('');
                          setNewBcPackQty('1');
                          setNewBcPackPrice('');
                          setNewBcLabel('');
                          await onChanged();
                          onToast('Barcode added.');
                        } catch (e) {
                          onToast(extractError(e), 'error');
                        }
                      }}
                    >
                      Add
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          <label className="flex items-center gap-3 h-12 cursor-pointer">
            <input
              type="checkbox"
              checked={mAvail}
              onChange={(e) => setMAvail(e.target.checked)}
              className="w-5 h-5 accent-[#6AD4B0]"
            />
            <span className="text-[15px] text-ink">Available for sale</span>
          </label>
        </div>
      </Sheet>

      {/* Categories Sheet */}
      <Sheet open={catSheetOpen} title="Manage Categories" onClose={() => setCatSheetOpen(false)}>
        <div className="space-y-5">
          <div className="space-y-3 pb-4 border-b border-hairline">
            <Segmented
              fullWidth
              value={catType}
              onChange={setCatType}
              options={[
                { value: 'retail', label: 'Retail' },
                { value: 'drink', label: 'Drinks' },
                { value: 'food', label: 'Food' },
              ]}
            />
            <div className="flex gap-2">
              <input
                type="text"
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                placeholder="New category name"
                className="pos-input flex-1"
              />
              <Button variant="primary" disabled={busy} onClick={() => void handleSaveCategory()}>
                Add
              </Button>
            </div>
          </div>
          <div className="divide-y divide-hairline">
            {categories
              .filter((c) => c.type === catType)
              .map((c) => (
                <div key={c.id} className="py-3 flex items-center justify-between">
                  <span className="text-[16px] text-ink">{c.name}</span>
                  <Button
                    variant="ghost"
                    onClick={async () => {
                      await api.deleteCategory(c.id);
                      await onChanged();
                    }}
                  >
                    Delete
                  </Button>
                </div>
              ))}
          </div>
        </div>
      </Sheet>

      {/* Supplier Sheet */}
      <Sheet
        open={supSheetOpen}
        title={editSup ? 'Edit Supplier' : 'New Supplier'}
        onClose={() => setSupSheetOpen(false)}
        footer={
          <Button variant="primary" size="lg" fullWidth disabled={busy} onClick={() => void handleSaveSupplier()}>
            Save Supplier
          </Button>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Supplier Name *
            </label>
            <input type="text" value={supName} onChange={(e) => setSupName(e.target.value)} className="pos-input" />
          </div>
          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Phone
            </label>
            <input type="text" value={supPhone} onChange={(e) => setSupPhone(e.target.value)} className="pos-input" />
          </div>
          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Notes
            </label>
            <input type="text" value={supNotes} onChange={(e) => setSupNotes(e.target.value)} className="pos-input" />
          </div>
        </div>
      </Sheet>
      {/* Weigh & Print Barcode Label Sheet */}
      <WeighLabelSheet
        open={weighOpen}
        onClose={() => setWeighOpen(false)}
        menuItems={menuItems}
        currency={currency}
        onToast={onToast}
      />
    </div>
  );
};
