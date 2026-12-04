import { useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Download, FileSpreadsheet, Upload } from 'lucide-react';
import { Modal } from './Modal';

interface MenuImportModalProps {
  open: boolean;
  onClose: () => void;
  currency: string;
  mutate: <T = unknown>(
    url: string,
    method: 'POST' | 'PATCH' | 'DELETE',
    body?: Record<string, unknown>,
    successMessage?: string
  ) => Promise<T | null>;
}

interface ParsedMenuRow {
  lineNumber: number;
  itemCode: string;
  name: string;
  category: string;
  unit: string;
  price: number | null;
  rawPrice: string;
  description: string;
  available: 0 | 1;
  error: string | null;
}

type CanonicalColumn =
  | 'item_code'
  | 'name'
  | 'category'
  | 'unit'
  | 'price'
  | 'description'
  | 'available';

const HEADER_ALIASES: Record<string, CanonicalColumn> = {
  item_code: 'item_code',
  'item code': 'item_code',
  code: 'item_code',
  sku: 'item_code',
  plu: 'item_code',
  ref: 'item_code',
  name: 'name',
  item: 'name',
  item_name: 'name',
  'item name': 'name',
  dish: 'name',
  'dish name': 'name',
  product: 'name',
  'product name': 'name',
  title: 'name',
  category: 'category',
  section: 'category',
  group: 'category',
  type: 'category',
  department: 'category',
  unit: 'unit',
  units: 'unit',
  uom: 'unit',
  measure: 'unit',
  serving: 'unit',
  price: 'price',
  'unit price': 'price',
  unit_price: 'price',
  cost: 'price',
  rate: 'price',
  amount: 'price',
  description: 'description',
  details: 'description',
  notes: 'description',
  desc: 'description',
  available: 'available',
  status: 'available',
  'in stock': 'available',
  in_stock: 'available',
  active: 'available',
};

function parseDelimitedLine(line: string, delimiter: ',' | '\t'): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function splitDelimitedRows(rawText: string): string[][] {
  const cleaned = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === '"') {
      if (inQuotes && cleaned[i + 1] === '"') {
        current += '""';
        i += 1;
      } else {
        inQuotes = !inQuotes;
        current += ch;
      }
    } else if (ch === '\n' && !inQuotes) {
      if (current.trim().length > 0) lines.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) lines.push(current);
  if (lines.length === 0) return [];

  const firstLine = lines[0];
  const commaCount = (firstLine.match(/,/g) ?? []).length;
  const tabCount = (firstLine.match(/\t/g) ?? []).length;
  const delimiter: ',' | '\t' = tabCount > commaCount ? '\t' : ',';

  return lines.map((line) => parseDelimitedLine(line, delimiter));
}

function parsePriceValue(raw: string): number | null {
  const stripped = raw.replace(/[^\d.-]/g, '').trim();
  if (!stripped) return null;
  const n = Number(stripped);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

function parseAvailableValue(raw: string): 0 | 1 {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return 1;
  if (['0', 'false', 'no', 'n', 'unavailable', 'off'].includes(normalized)) return 0;
  return 1;
}

function parseMenuRows(rawText: string): { rows: ParsedMenuRow[]; hasHeader: boolean } {
  const matrix = splitDelimitedRows(rawText);
  if (matrix.length === 0) return { rows: [], hasHeader: false };

  const firstRow = matrix[0];
  const mappedHeader: Partial<Record<CanonicalColumn, number>> = {};
  let headerHits = 0;

  firstRow.forEach((cell, idx) => {
    const key = cell.toLowerCase().replace(/\s+/g, ' ').trim();
    const canonical = HEADER_ALIASES[key];
    if (canonical && mappedHeader[canonical] === undefined) {
      mappedHeader[canonical] = idx;
      headerHits += 1;
    }
  });

  const hasHeader = headerHits >= 2 || mappedHeader.name !== undefined || mappedHeader.price !== undefined;
  const colIndex: Record<CanonicalColumn, number> = {
    item_code: hasHeader ? (mappedHeader.item_code ?? -1) : 0,
    name: hasHeader ? (mappedHeader.name ?? 0) : 1,
    category: hasHeader ? (mappedHeader.category ?? 1) : 2,
    unit: hasHeader ? (mappedHeader.unit ?? -1) : 3,
    price: hasHeader ? (mappedHeader.price ?? 2) : 4,
    description: hasHeader ? (mappedHeader.description ?? 3) : 5,
    available: hasHeader ? (mappedHeader.available ?? 4) : 6,
  };

  const dataRows = hasHeader ? matrix.slice(1) : matrix;
  const parsed: ParsedMenuRow[] = dataRows.map((cells, idx) => {
    const lineNumber = idx + (hasHeader ? 2 : 1);
    const itemCode = colIndex.item_code >= 0 ? (cells[colIndex.item_code] ?? '').trim().slice(0, 32) : '';
    const name = (cells[colIndex.name] ?? '').trim().slice(0, 100);
    const category = (cells[colIndex.category] ?? '').trim().slice(0, 64) || 'General';
    const unit = (colIndex.unit >= 0 ? (cells[colIndex.unit] ?? '').trim().slice(0, 32) : '') || 'Portion';
    const rawPrice = (cells[colIndex.price] ?? '').trim();
    const price = parsePriceValue(rawPrice);
    const description = (cells[colIndex.description] ?? '').trim().slice(0, 180);
    const available = parseAvailableValue(cells[colIndex.available] ?? '');

    let error: string | null = null;
    if (!name) {
      error = 'Missing item name';
    } else if (price === null) {
      error = rawPrice ? `Invalid price "${rawPrice}"` : 'Missing price';
    }

    return {
      lineNumber,
      itemCode,
      name,
      category,
      unit,
      price,
      rawPrice,
      description,
      available,
      error,
    };
  });

  return { rows: parsed, hasHeader };
}

export function MenuImportModal({ open, onClose, currency, mutate }: MenuImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [rawText, setRawText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [duplicateStrategy, setDuplicateStrategy] = useState<'skip' | 'update'>('skip');
  const [submitting, setSubmitting] = useState(false);

  const { rows } = useMemo(() => parseMenuRows(rawText), [rawText]);
  const validRows = useMemo(() => rows.filter((r) => !r.error && r.price !== null), [rows]);
  const invalidRows = useMemo(() => rows.filter((r) => Boolean(r.error)), [rows]);

  function handleDownloadTemplate() {
    const sampleCsv = [
      'item_code,name,category,unit,price,description,available',
      'FD-001,Jollof Rice & Grilled Chicken,Mains,Portion,6500,Smoky party jollof served with plantain and coleslaw,1',
      'FD-002,Pepper Soup (Goat Meat),Starters,Bowl,4500,Hot spiced broth with tender goat meat,1',
      'DR-010,Heineken Lager,Beverages,Bottle,2500,Chilled 330ml bottle,1',
      'DR-015,Jameson Irish Whiskey,Bar,Shot,3500,Single 30ml measure,1',
    ].join('\r\n');

    const blob = new Blob(['\uFEFF' + sampleCsv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'hosila-menu-template.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setRawText(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  async function handleImport() {
    if (validRows.length === 0 || invalidRows.length > 0) return;
    setSubmitting(true);
    try {
      const payloadItems = validRows.map((r) => ({
        item_code: r.itemCode,
        name: r.name,
        category: r.category,
        unit: r.unit,
        price: r.price!,
        description: r.description,
        available: r.available,
      }));
      const res = await mutate<{ imported: number; updated: number; skipped: number }>(
        '/api/menu/import',
        'POST',
        { items: payloadItems, duplicateStrategy },
        `Imported ${payloadItems.length} menu item${payloadItems.length === 1 ? '' : 's'}`
      );
      if (res) {
        setRawText('');
        setFileName(null);
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Bulk Import Restaurant Menu"
      subtitle="Migrate an existing restaurant menu from Excel, Google Sheets, or CSV without typing items one by one."
      maxWidthClass="max-w-3xl"
    >
      <div className="space-y-5">
        {/* Expected Columns Guide */}
        <div className="rounded-xl border border-ink/12 bg-ink/[0.025] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink">
              <FileSpreadsheet className="h-4 w-4 text-accent-ink" />
              <span>Required &amp; Supported Columns</span>
            </div>
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-ink/15 bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-ink/[0.04]"
            >
              <Download className="h-3.5 w-3.5 text-accent-ink" />
              Download CSV Template
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-[11px]">
            <div className="rounded-lg border border-ink/10 bg-surface px-2.5 py-2">
              <div className="font-mono font-semibold text-ink">item_code</div>
              <div className="text-ink/75 font-medium">Optional</div>
              <div className="text-ink/75 mt-0.5">SKU / PLU code</div>
            </div>
            <div className="rounded-lg border border-ink/10 bg-surface px-2.5 py-2">
              <div className="font-mono font-semibold text-ink">name</div>
              <div className="text-accent-ink font-medium">Required</div>
              <div className="text-ink/75 mt-0.5">Dish or drink title</div>
            </div>
            <div className="rounded-lg border border-ink/10 bg-surface px-2.5 py-2">
              <div className="font-mono font-semibold text-ink">category</div>
              <div className="text-ink/75 font-medium">Optional</div>
              <div className="text-ink/75 mt-0.5">Defaults to General</div>
            </div>
            <div className="rounded-lg border border-ink/10 bg-surface px-2.5 py-2">
              <div className="font-mono font-semibold text-ink">unit</div>
              <div className="text-ink/75 font-medium">Optional</div>
              <div className="text-ink/75 mt-0.5">Portion, Bottle, Shot…</div>
            </div>
            <div className="rounded-lg border border-ink/10 bg-surface px-2.5 py-2">
              <div className="font-mono font-semibold text-ink">price</div>
              <div className="text-accent-ink font-medium">Required</div>
              <div className="text-ink/75 mt-0.5">Number (e.g. 6500)</div>
            </div>
            <div className="rounded-lg border border-ink/10 bg-surface px-2.5 py-2">
              <div className="font-mono font-semibold text-ink">description</div>
              <div className="text-ink/75 font-medium">Optional</div>
              <div className="text-ink/75 mt-0.5">Ingredients or notes</div>
            </div>
            <div className="rounded-lg border border-ink/10 bg-surface px-2.5 py-2">
              <div className="font-mono font-semibold text-ink">available</div>
              <div className="text-ink/75 font-medium">Optional</div>
              <div className="text-ink/75 mt-0.5">1 / yes or 0 / no</div>
            </div>
          </div>
          <p className="text-[11px] text-ink/78">
            Tip: Upload a <span className="font-mono text-ink">.csv</span> / <span className="font-mono text-ink">.tsv</span> file or copy cells directly from Excel / Google Sheets and paste them below.
          </p>
        </div>

        {/* File Upload + Paste Area */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-medium text-ink/85">
              Upload CSV / Spreadsheet or Paste Rows
            </label>
            <div className="flex items-center gap-2">
              {fileName && <span className="text-xs font-mono text-ink/78">{fileName}</span>}
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-ink/15 bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-ink/[0.04]"
              >
                <Upload className="h-3.5 w-3.5" />
                Choose CSV File
              </button>
              {rawText && (
                <button
                  type="button"
                  onClick={() => {
                    setRawText('');
                    setFileName(null);
                  }}
                  className="text-xs font-medium text-ink/75 hover:text-ink"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <textarea
            rows={5}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={
              'item_code,name,category,unit,price,description,available\nFD-001,Jollof Rice,Mains,Portion,6500,Served with plantain,1\nDR-010,Heineken Lager,Beverages,Bottle,2500,Chilled 330ml,1'
            }
            className="w-full rounded-xl border border-ink/15 bg-canvas px-3.5 py-2.5 font-mono text-xs text-ink"
          />
        </div>

        {/* Validation Preview */}
        {rows.length > 0 && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-accent-ink">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {validRows.length} valid item{validRows.length === 1 ? '' : 's'} ready
                </span>
                {invalidRows.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 font-medium text-danger-ink">
                    <AlertCircle className="h-3.5 w-3.5" />
                    {invalidRows.length} row{invalidRows.length === 1 ? '' : 's'} need fixing
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 text-xs">
                <span className="text-ink/78">If item already exists:</span>
                <select
                  value={duplicateStrategy}
                  onChange={(e) => setDuplicateStrategy(e.target.value as 'skip' | 'update')}
                  className="rounded-lg border border-ink/15 bg-surface px-2.5 py-1 text-xs text-ink"
                >
                  <option value="skip">Skip duplicates</option>
                  <option value="update">Update price &amp; details</option>
                </select>
              </div>
            </div>

            <div className="max-h-56 overflow-y-auto rounded-xl border border-ink/10">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-surface border-b border-ink/10 text-ink/78">
                  <tr>
                    <th className="py-2 px-3">Row</th>
                    <th className="py-2 px-3">Code</th>
                    <th className="py-2 px-3">Item Name</th>
                    <th className="py-2 px-3">Category</th>
                    <th className="py-2 px-3">Unit</th>
                    <th className="py-2 px-3 text-right">Price</th>
                    <th className="py-2 px-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink/8">
                  {rows.slice(0, 100).map((row) => (
                    <tr key={`${row.lineNumber}-${row.name}`} className={row.error ? 'bg-[#E05252]/[0.06]' : ''}>
                      <td className="py-2 px-3 font-mono text-ink/75">{row.lineNumber}</td>
                      <td className="py-2 px-3 font-mono text-ink/78">{row.itemCode || '—'}</td>
                      <td className="py-2 px-3 font-medium text-ink">
                        <div>{row.name || '—'}</div>
                        {row.description && (
                          <div className="text-[11px] text-ink/75 truncate max-w-[200px]">{row.description}</div>
                        )}
                      </td>
                      <td className="py-2 px-3 text-ink/85">{row.category}</td>
                      <td className="py-2 px-3 text-ink/85">{row.unit}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-ink">
                        {row.price !== null ? `${currency}${row.price.toFixed(2)}` : row.rawPrice || '—'}
                      </td>
                      <td className="py-2 px-3">
                        {row.error ? (
                          <span className="font-medium text-danger-ink">{row.error}</span>
                        ) : (
                          <span className="text-accent-ink font-medium">
                            {row.available === 1 ? 'Ready (Available)' : 'Ready (Unavailable)'}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length > 100 && (
              <div className="text-[11px] text-ink/75">
                Showing first 100 rows in preview; all {rows.length} rows will be imported.
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-ink/8">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl px-4 py-2 text-sm font-medium text-ink/85 hover:bg-ink/[0.05]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting || validRows.length === 0 || invalidRows.length > 0}
            onClick={handleImport}
            className="rounded-xl bg-[#6AD4B0] px-5 py-2 text-sm font-semibold text-[#1D1D1F] hover:bg-[#6AD4B0]/85 disabled:opacity-45"
          >
            {submitting
              ? 'Importing...'
              : `Import ${validRows.length} Menu Item${validRows.length === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
