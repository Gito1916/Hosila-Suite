import React, { useEffect, useMemo, useState } from 'react';
import { Printer, Scale, Search } from 'lucide-react';
import { MenuItem } from '../lib/types';
import { api, extractError } from '../lib/api';
import { formatMoney } from '../lib/money';
import { Sheet } from './Sheet';
import { Button } from './Button';
import { Keypad } from './Keypad';

interface WeighLabelSheetProps {
  open: boolean;
  onClose: () => void;
  menuItems: MenuItem[];
  initialItem?: MenuItem | null;
  currency: string;
  onToast: (msg: string, kind?: 'info' | 'error') => void;
  onPrinted?: (item: MenuItem, weightKg: number, barcode: string) => void;
}

function previewWeighedEan13(plu: string, weightKg: number): string {
  const digits = plu.replace(/\D/g, '').padStart(5, '0').slice(-5);
  const grams = Math.round(weightKg * 1000);
  if (!Number.isFinite(grams) || grams <= 0 || grams > 99999) return '—';
  const base12 = `29${digits}${String(grams).padStart(5, '0')}`;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(base12[i]) * (i % 2 === 0 ? 1 : 3);
  }
  const check = (10 - (sum % 10)) % 10;
  return `${base12}${check}`;
}

export const WeighLabelSheet: React.FC<WeighLabelSheetProps> = ({
  open,
  onClose,
  menuItems,
  initialItem,
  currency,
  onToast,
  onPrinted,
}) => {
  const weighedItems = useMemo(
    () => menuItems.filter((m) => m.sold_by === 'weight' && m.available),
    [menuItems],
  );

  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [weightStr, setWeightStr] = useState('');
  const [copies, setCopies] = useState(1);
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setWeightStr('');
    setCopies(1);
    if (initialItem && initialItem.sold_by === 'weight') {
      setSelectedId(initialItem.id);
    } else if (weighedItems.length > 0) {
      setSelectedId(weighedItems[0].id);
    } else {
      setSelectedId(null);
    }
  }, [open, initialItem, weighedItems]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return weighedItems;
    return weighedItems.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.plu.toLowerCase().includes(q) ||
        m.category_name.toLowerCase().includes(q),
    );
  }, [weighedItems, search]);

  const selectedItem = weighedItems.find((m) => m.id === selectedId) ?? null;
  const weightKg = Number(weightStr) || 0;
  const computedKobo = selectedItem && weightKg > 0 ? Math.round(selectedItem.price * weightKg) : 0;
  const barcodePreview =
    selectedItem && weightKg > 0 ? previewWeighedEan13(selectedItem.plu || '00001', weightKg) : '—';

  const handlePrint = async () => {
    if (!selectedItem || weightKg <= 0) return;
    setPrinting(true);
    try {
      const res = await api.printWeighedLabel(selectedItem.id, weightKg, copies);
      onToast(
        `Printed ${res.copies} barcode label(s) for ${selectedItem.name} (${weightKg.toFixed(3)} kg · ${res.barcode}).`,
      );
      onPrinted?.(selectedItem, weightKg, res.barcode);
      setWeightStr('');
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setPrinting(false);
    }
  };

  return (
    <Sheet
      open={open}
      title="Weigh & Print Barcode Label"
      subtitle="Weigh item on scale, enter weight in kg, and print a scannable EAN-13 label"
      onClose={onClose}
      width={540}
      footer={
        <Button
          variant="primary"
          size="lg"
          fullWidth
          disabled={!selectedItem || weightKg <= 0 || printing}
          onClick={() => void handlePrint()}
        >
          <Printer className="w-5 h-5" />
          {printing
            ? 'Printing Label...'
            : selectedItem && weightKg > 0
              ? `Print Barcode Label · ${formatMoney(computedKobo, currency)}`
              : 'Enter Weight to Print Label'}
        </Button>
      }
    >
      {weighedItems.length === 0 ? (
        <div className="py-12 text-center space-y-2">
          <Scale className="w-8 h-8 text-ink-3 mx-auto" />
          <div className="text-[16px] font-medium text-ink">No weighed items configured yet</div>
          <p className="text-[14px] text-ink-2">
            Go to Inventory → Catalogue, create or edit a product, and set <strong>Sold By</strong> to{' '}
            <strong>Weight (kg)</strong>.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Item picker */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="w-4 h-4 text-ink-3 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search weighed item or PLU..."
                className="pos-input pl-11"
              />
            </div>
            <div className="divide-y divide-hairline border-y border-hairline max-h-44 overflow-y-auto">
              {filteredItems.map((m) => {
                const active = m.id === selectedId;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectedId(m.id)}
                    className={`w-full h-12 px-3 flex items-center justify-between gap-3 text-left cursor-pointer ${
                      active ? 'bg-fill border-l-[3px] border-l-accent font-semibold' : 'hover:bg-fill'
                    }`}
                  >
                    <div className="min-w-0 truncate">
                      <span className="text-[15px] text-ink">{m.name}</span>
                      <span className="ml-2 text-[12px] font-mono text-ink-2">PLU {m.plu || 'auto'}</span>
                    </div>
                    <span className="text-[14px] text-ink-2 tabular-nums shrink-0">
                      {formatMoney(m.price, currency)}/kg
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Weight input + live computed preview */}
          {selectedItem && (
            <>
              <div className="grid grid-cols-3 gap-3 items-end">
                <div className="col-span-2">
                  <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                    Weight on Scale (kg)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={weightStr}
                    onChange={(e) => setWeightStr(e.target.value.replace(/[^0-9.]/g, ''))}
                    placeholder="e.g. 1.250"
                    className="pos-input text-[22px] font-bold tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                    Copies
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={copies}
                    onChange={(e) => setCopies(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
                    className="pos-input text-center font-semibold tabular-nums"
                  />
                </div>
              </div>

              {/* Label preview summary */}
              <div className="py-3 px-4 border border-hairline rounded-[10px] space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[15px] font-semibold text-ink">{selectedItem.name}</span>
                  <span className="text-[22px] font-bold text-ink tabular-nums">
                    {formatMoney(computedKobo, currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[13px] text-ink-2 tabular-nums">
                  <span>
                    {weightKg > 0 ? `${weightKg.toFixed(3)} kg` : '0.000 kg'} @{' '}
                    {formatMoney(selectedItem.price, currency)}/kg
                  </span>
                  <span className="font-mono text-ink">EAN-13: {barcodePreview}</span>
                </div>
              </div>

              <Keypad
                value={weightStr}
                onChange={setWeightStr}
                allowDecimal
                quickValues={[
                  { label: '0.25 kg', value: '0.25' },
                  { label: '0.5 kg', value: '0.5' },
                  { label: '1.0 kg', value: '1' },
                  { label: '1.5 kg', value: '1.5' },
                  { label: '2.0 kg', value: '2' },
                ]}
              />
            </>
          )}
        </div>
      )}
    </Sheet>
  );
};
