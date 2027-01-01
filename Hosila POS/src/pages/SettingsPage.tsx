import React, { useEffect, useState } from 'react';
import { Check, Copy, HardDrive, KeyRound, Network, Plus, Printer, RefreshCw, Tag } from 'lucide-react';
import {
  AuditLogEntry,
  BackupFileInfo,
  LanStatusInfo,
  LicenseStatus,
  PaymentMethod,
  RoleWithPerms,
  StaffUser,
  TaxRule,
  WindowsPrinterInfo,
} from '../lib/types';
import {
  api,
  clearClientLaneConfig,
  extractError,
  getClientLaneConfig,
  isClientLaneMode,
  pingLanHost,
  saveClientLaneConfig,
} from '../lib/api';
import { formatDateTimeShort } from '../lib/format';

declare const __HOSILA_POS_VERSION__: string;
import { Button } from '../components/Button';
import { Segmented } from '../components/Segmented';
import { Sheet } from '../components/Sheet';
import { SelectSheet } from '../components/SelectSheet';
import { ApproverPinModal } from '../components/ApproverPinModal';

interface SettingsPageProps {
  settings: Record<string, string>;
  license: LicenseStatus;
  initialSection?: SettingsSection;
  staff: StaffUser[];
  roles: RoleWithPerms[];
  paymentMethods: PaymentMethod[];
  taxes: TaxRule[];
  onChanged: () => Promise<void>;
  onToast: (msg: string, kind?: 'info' | 'error') => void;
}

export type SettingsSection =
  | 'restaurant'
  | 'staff'
  | 'roles'
  | 'payments'
  | 'taxes'
  | 'printer'
  | 'network'
  | 'behaviour'
  | 'backup'
  | 'audit'
  | 'license';

const SECTIONS: Array<{ id: SettingsSection; label: string }> = [
  { id: 'restaurant', label: 'Business Info' },
  { id: 'staff', label: 'Staff & Waiters' },
  { id: 'roles', label: 'Roles & Permissions' },
  { id: 'payments', label: 'Payment Methods' },
  { id: 'taxes', label: 'Taxes' },
  { id: 'printer', label: 'Printers & Labels' },
  { id: 'network', label: 'Network & Lanes' },
  { id: 'behaviour', label: 'Mode & Behaviour' },
  { id: 'backup', label: 'Backup & Restore' },
  { id: 'audit', label: 'Audit Log' },
  { id: 'license', label: 'License & Activation' },
];

const PERM_LABELS: Array<{ key: string; label: string }> = [
  { key: 'sell', label: 'Sell / Place Orders / Add to Tab' },
  { key: 'settle', label: 'Settle Bills & Close Shift' },
  { key: 'print_bill', label: 'Print Bill / Docket' },
  { key: 'tab_manage', label: 'Transfer / Merge / Split Tabs' },
  { key: 'approve_void', label: 'Void Item / Refund Bill (Approver)' },
  { key: 'discount', label: 'Discount / Complimentary' },
  { key: 'inventory_stock', label: 'Inventory: Restock & Adjust' },
  { key: 'menu_edit', label: 'Menu Edit & Prices' },
  { key: 'finance_reports', label: 'Finance Reports & Analysis' },
  { key: 'x_report', label: 'Mid-Shift X-Report' },
  { key: 'settings', label: 'Settings & Backups' },
];

export const SettingsPage: React.FC<SettingsPageProps> = ({
  settings,
  license,
  initialSection,
  staff,
  roles,
  paymentMethods,
  taxes,
  onChanged,
  onToast,
}) => {
  const [section, setSection] = useState<SettingsSection>(initialSection ?? 'restaurant');
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [copiedMid, setCopiedMid] = useState(false);
  const [form, setForm] = useState<Record<string, string>>(settings);

  useEffect(() => {
    if (initialSection) setSection(initialSection);
  }, [initialSection]);
  const [printers, setPrinters] = useState<WindowsPrinterInfo[]>([]);
  const [lanStatus, setLanStatus] = useState<LanStatusInfo | null>(null);
  const [clientHostUrl, setClientHostUrl] = useState('');
  const [clientPairing, setClientPairing] = useState('');
  const [clientLaneName, setClientLaneName] = useState('Lane 2');
  const [pingResult, setPingResult] = useState<string | null>(null);
  const [backups, setBackups] = useState<BackupFileInfo[]>([]);
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);
  const [restoreTarget, setRestoreTarget] = useState<BackupFileInfo | null>(null);
  const clientMode = isClientLaneMode();
  const clientCfg = getClientLaneConfig();

  // Staff Sheet
  const [staffSheetOpen, setStaffSheetOpen] = useState(false);
  const [editStaff, setEditStaff] = useState<StaffUser | null>(null);
  const [stName, setStName] = useState('');
  const [stRoleId, setStRoleId] = useState<number>(roles[0]?.id ?? 1);
  const [stPin, setStPin] = useState('');
  const [stCanLogin, setStCanLogin] = useState(true);
  const [stActive, setStActive] = useState(true);

  // Payment Method Sheet
  const [pmSheetOpen, setPmSheetOpen] = useState(false);
  const [editPm, setEditPm] = useState<PaymentMethod | null>(null);
  const [pmName, setPmName] = useState('');
  const [pmType, setPmType] = useState<'cash' | 'card' | 'transfer' | 'other'>('card');
  const [pmActive, setPmActive] = useState(true);
  const [pmSort, setPmSort] = useState('1');

  // Tax Sheet
  const [taxSheetOpen, setTaxSheetOpen] = useState(false);
  const [editTax, setEditTax] = useState<TaxRule | null>(null);
  const [txName, setTxName] = useState('');
  const [txRatePct, setTxRatePct] = useState('7.5');
  const [txIncl, setTxIncl] = useState(false);
  const [txActive, setTxActive] = useState(true);

  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  useEffect(() => {
    if (section === 'printer') {
      api.listPrinters().then(setPrinters).catch(() => {});
    } else if (section === 'network') {
      api.getLanStatus().then(setLanStatus).catch(() => {});
    } else if (section === 'backup') {
      api.listBackups().then(setBackups).catch(() => {});
    } else if (section === 'audit') {
      api.listAuditLog(null, 200).then(setAuditEntries).catch(() => {});
    }
  }, [section]);

  const saveFormKeys = async (keys: string[]) => {
    setBusy(true);
    try {
      const payload: Record<string, string> = {};
      for (const k of keys) {
        payload[k] = form[k] ?? '';
      }
      await api.saveSettings(payload);
      await onChanged();
      onToast('Settings saved.');
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const openStaffEditor = (s: StaffUser | null) => {
    setEditStaff(s);
    if (s) {
      setStName(s.name);
      setStRoleId(s.role_id);
      setStPin('');
      setStCanLogin(s.can_login);
      setStActive(s.active);
    } else {
      const waiterRole = roles.find((r) => r.name === 'Waiter') ?? roles[0];
      setStName('');
      setStRoleId(waiterRole?.id ?? 1);
      setStPin('');
      setStCanLogin(waiterRole?.name !== 'Waiter');
      setStActive(true);
    }
    setStaffSheetOpen(true);
  };

  const handleSaveStaff = async () => {
    setBusy(true);
    try {
      await api.saveStaff({
        id: editStaff?.id ?? null,
        name: stName.trim(),
        role_id: stRoleId,
        pin: stPin.trim() || null,
        can_login: stCanLogin,
        active: stActive,
      });
      setStaffSheetOpen(false);
      await onChanged();
      onToast('Staff member saved.');
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleRolePerm = async (role: RoleWithPerms, perm: string) => {
    if (role.name === 'Owner') return;
    const exists = role.permissions.includes(perm);
    const next = exists
      ? role.permissions.filter((p) => p !== perm)
      : [...role.permissions, perm];
    try {
      await api.updateRolePermissions(role.id, next);
      await onChanged();
    } catch (e) {
      onToast(extractError(e), 'error');
    }
  };

  const openPmEditor = (pm: PaymentMethod | null) => {
    setEditPm(pm);
    if (pm) {
      setPmName(pm.name);
      setPmType(pm.type);
      setPmActive(pm.active);
      setPmSort(String(pm.sort));
    } else {
      setPmName('');
      setPmType('card');
      setPmActive(true);
      setPmSort(String(paymentMethods.length + 1));
    }
    setPmSheetOpen(true);
  };

  const handleSavePm = async () => {
    setBusy(true);
    try {
      await api.savePaymentMethod({
        id: editPm?.id ?? null,
        name: pmName.trim(),
        type: pmType,
        active: pmActive,
        sort: Number(pmSort) || 0,
      });
      setPmSheetOpen(false);
      await onChanged();
      onToast('Payment method saved.');
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const openTaxEditor = (t: TaxRule | null) => {
    setEditTax(t);
    if (t) {
      setTxName(t.name);
      setTxRatePct(String(t.rate_bp / 100));
      setTxIncl(t.inclusive);
      setTxActive(t.active);
    } else {
      setTxName('');
      setTxRatePct('7.5');
      setTxIncl(false);
      setTxActive(true);
    }
    setTaxSheetOpen(true);
  };

  const handleSaveTax = async () => {
    setBusy(true);
    try {
      const rateBp = Math.round((Number(txRatePct) || 0) * 100);
      await api.saveTax({
        id: editTax?.id ?? null,
        name: txName.trim(),
        rate_bp: rateBp,
        inclusive: txIncl,
        active: txActive,
      });
      setTaxSheetOpen(false);
      await onChanged();
      onToast('Tax rule saved.');
    } catch (e) {
      onToast(extractError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full w-full flex bg-canvas">
      {/* Left plain text section list inside page */}
      <div className="w-64 shrink-0 border-r border-hairline px-4 py-5 overflow-y-auto">
        <h1 className="text-[28px] font-semibold text-ink px-3 mb-4">Settings</h1>
        <div className="divide-y divide-hairline">
          {SECTIONS.map((s) => {
            const active = s.id === section;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setSection(s.id)}
                className={`w-full h-12 px-3 text-left text-[15px] font-medium cursor-pointer press-feedback ${
                  active
                    ? 'bg-fill border-l-[3px] border-l-accent text-ink'
                    : 'text-ink-2 hover:bg-fill hover:text-ink'
                }`}
              >
                {s.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Right Content Area */}
      <div className="flex-1 overflow-y-auto px-10 py-7">
        <div className="max-w-3xl">
          {section === 'restaurant' && (
            <div className="space-y-5">
              <h2 className="text-[20px] font-semibold text-ink">Restaurant Information</h2>
              <Field label="Restaurant Name">
                <input
                  type="text"
                  value={form.restaurant_name ?? ''}
                  onChange={(e) => setForm({ ...form, restaurant_name: e.target.value })}
                  className="pos-input"
                />
              </Field>
              <Field label="Address">
                <input
                  type="text"
                  value={form.restaurant_address ?? ''}
                  onChange={(e) => setForm({ ...form, restaurant_address: e.target.value })}
                  className="pos-input"
                />
              </Field>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Phone">
                  <input
                    type="text"
                    value={form.restaurant_phone ?? ''}
                    onChange={(e) => setForm({ ...form, restaurant_phone: e.target.value })}
                    className="pos-input"
                  />
                </Field>
                <Field label="Email">
                  <input
                    type="email"
                    value={form.restaurant_email ?? ''}
                    onChange={(e) => setForm({ ...form, restaurant_email: e.target.value })}
                    className="pos-input"
                  />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <Field label="TIN / VAT Number">
                  <input
                    type="text"
                    value={form.restaurant_tin ?? ''}
                    onChange={(e) => setForm({ ...form, restaurant_tin: e.target.value })}
                    className="pos-input"
                  />
                </Field>
                <Field label="Currency Code">
                  <input
                    type="text"
                    value={form.currency ?? 'NGN'}
                    onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })}
                    className="pos-input"
                  />
                </Field>
              </div>
              <Field label="Receipt Header (Optional)">
                <input
                  type="text"
                  value={form.receipt_header ?? ''}
                  onChange={(e) => setForm({ ...form, receipt_header: e.target.value })}
                  className="pos-input"
                />
              </Field>
              <Field label="Receipt Footer">
                <input
                  type="text"
                  value={form.receipt_footer ?? ''}
                  onChange={(e) => setForm({ ...form, receipt_footer: e.target.value })}
                  className="pos-input"
                />
              </Field>
              <div className="pt-2">
                <Button
                  variant="primary"
                  size="lg"
                  disabled={busy}
                  onClick={() =>
                    void saveFormKeys([
                      'restaurant_name',
                      'restaurant_address',
                      'restaurant_phone',
                      'restaurant_email',
                      'restaurant_tin',
                      'currency',
                      'receipt_header',
                      'receipt_footer',
                    ])
                  }
                >
                  Save Restaurant Info
                </Button>
              </div>
            </div>
          )}

          {section === 'staff' && (
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-[20px] font-semibold text-ink">Staff & Waiters</h2>
                  <p className="text-[14px] text-ink-2 mt-0.5">
                    Staff assigned the Waiter role appear in the POS cart dropdown. Waiters do not need login rights unless they operate the till.
                  </p>
                </div>
                <Button variant="primary" onClick={() => openStaffEditor(null)}>
                  <Plus className="w-4 h-4" />
                  Add Staff
                </Button>
              </div>

              <div className="divide-y divide-hairline border-y border-hairline">
                {staff.map((s) => (
                  <div key={s.id} className="py-3.5 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-[16px] font-medium text-ink">
                        {s.name}{' '}
                        {!s.active && (
                          <span className="text-[13px] text-danger-ink ml-2">Inactive</span>
                        )}
                      </div>
                      <div className="text-[14px] text-ink-2">
                        {s.role_name} · {s.can_login ? 'Can log in with PIN' : 'Dropdown only (no login)'}
                      </div>
                    </div>
                    <Button variant="ghost" onClick={() => openStaffEditor(s)}>
                      Edit
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'roles' && (
            <div className="space-y-4">
              <div>
                <h2 className="text-[20px] font-semibold text-ink">Roles & Permissions</h2>
                <p className="text-[14px] text-ink-2 mt-0.5">
                  Owner always holds full access. Toggle permissions for Manager, Cashier, and Waiter below.
                </p>
              </div>
              <table className="w-full border-collapse">
                <thead className="border-y border-hairline">
                  <tr className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                    <th className="py-3 text-left">Permission</th>
                    {roles.map((r) => (
                      <th key={r.id} className="py-3 text-center w-24">
                        {r.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {PERM_LABELS.map((p) => (
                    <tr key={p.key}>
                      <td className="py-3 text-[15px] text-ink">{p.label}</td>
                      {roles.map((r) => {
                        const checked = r.name === 'Owner' || r.permissions.includes(p.key);
                        return (
                          <td key={r.id} className="py-3 text-center">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={r.name === 'Owner'}
                              onChange={() => void toggleRolePerm(r, p.key)}
                              className="w-5 h-5 accent-[#6AD4B0] cursor-pointer disabled:opacity-50"
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {section === 'payments' && (
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-[20px] font-semibold text-ink">Payment Methods</h2>
                  <p className="text-[14px] text-ink-2 mt-0.5">
                    Methods with type "cash" drive Z-Report expected cash and trigger the cash drawer kick.
                  </p>
                </div>
                <Button variant="primary" onClick={() => openPmEditor(null)}>
                  <Plus className="w-4 h-4" />
                  Add Method
                </Button>
              </div>
              <div className="divide-y divide-hairline border-y border-hairline">
                {paymentMethods.map((pm) => (
                  <div key={pm.id} className="py-3.5 flex items-center justify-between">
                    <div>
                      <div className="text-[16px] font-medium text-ink">
                        {pm.name}{' '}
                        {!pm.active && <span className="text-[13px] text-ink-3 ml-2">Disabled</span>}
                      </div>
                      <div className="text-[14px] text-ink-2 capitalize">
                        Type: {pm.type} · Order: {pm.sort}
                      </div>
                    </div>
                    <Button variant="ghost" onClick={() => openPmEditor(pm)}>
                      Edit
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'taxes' && (
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-[20px] font-semibold text-ink">Taxes</h2>
                  <p className="text-[14px] text-ink-2 mt-0.5">
                    Configure VAT or other levies as inclusive or exclusive.
                  </p>
                </div>
                <Button variant="primary" onClick={() => openTaxEditor(null)}>
                  <Plus className="w-4 h-4" />
                  Add Tax
                </Button>
              </div>
              <div className="divide-y divide-hairline border-y border-hairline">
                {taxes.map((t) => (
                  <div key={t.id} className="py-3.5 flex items-center justify-between">
                    <div>
                      <div className="text-[16px] font-medium text-ink">
                        {t.name}{' '}
                        <span className="tabular-nums text-ink-2">({(t.rate_bp / 100).toFixed(2)}%)</span>
                        {!t.active && <span className="text-[13px] text-ink-3 ml-2">Inactive</span>}
                      </div>
                      <div className="text-[14px] text-ink-2">
                        {t.inclusive ? 'Tax Inclusive (built into menu prices)' : 'Tax Exclusive (added at checkout)'}
                      </div>
                    </div>
                    <Button variant="ghost" onClick={() => openTaxEditor(t)}>
                      Edit
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'printer' && (
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-[20px] font-semibold text-ink">80mm Thermal Printer</h2>
                  <p className="text-[14px] text-ink-2 mt-0.5">
                    Direct ESC/POS RAW printing (48 columns, auto-cut).
                  </p>
                </div>
                <Button
                  variant="secondary"
                  onClick={() => api.listPrinters().then(setPrinters).catch(() => {})}
                >
                  <RefreshCw className="w-4 h-4" />
                  Refresh Printers
                </Button>
              </div>

              <Segmented
                value={
                  (form.printer_mode === 'lan'
                    ? 'lan'
                    : form.printer_mode === 'none'
                      ? 'none'
                      : 'windows') as 'windows' | 'lan' | 'none'
                }
                onChange={(v) => setForm({ ...form, printer_mode: v })}
                options={[
                  { value: 'windows', label: 'Windows / USB' },
                  { value: 'lan', label: 'Network LAN (TCP:9100)' },
                  { value: 'none', label: 'No Printer' },
                ]}
              />

              {form.printer_mode === 'none' ? (
                <p className="text-[14px] text-ink-2">
                  No printer mode is active. Dockets and receipts will not be queued, avoiding failed print alerts until a thermal printer is connected.
                </p>
              ) : form.printer_mode === 'lan' ? (
                <div className="grid grid-cols-3 gap-4">
                  <div className="col-span-2">
                    <Field label="Printer IP Address">
                      <input
                        type="text"
                        value={form.printer_ip ?? ''}
                        onChange={(e) => setForm({ ...form, printer_ip: e.target.value })}
                        placeholder="192.168.1.100"
                        className="pos-input tabular-nums"
                      />
                    </Field>
                  </div>
                  <Field label="Port">
                    <input
                      type="text"
                      value={form.printer_port ?? '9100'}
                      onChange={(e) => setForm({ ...form, printer_port: e.target.value.replace(/\D/g, '') })}
                      className="pos-input tabular-nums"
                    />
                  </Field>
                </div>
              ) : (
                <SelectSheet
                  label="Windows Printer"
                  placeholder="Select installed thermal printer"
                  sheetTitle="Select Windows Printer"
                  options={printers.map((p) => ({
                    value: p.name,
                    label: p.name,
                    subtitle: p.is_default ? `Default · ${p.port}` : p.port,
                  }))}
                  value={form.printer_name || null}
                  onChange={(name) => setForm({ ...form, printer_name: name })}
                  emptyText="No Windows printers found."
                />
              )}

              <div>
                <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  Auto-Cut Mode
                </div>
                <Segmented
                  value={(form.printer_cut_mode === 'full' ? 'full' : 'partial') as 'partial' | 'full'}
                  onChange={(v) => setForm({ ...form, printer_cut_mode: v })}
                  options={[
                    { value: 'partial', label: 'Partial Cut (Recommended)' },
                    { value: 'full', label: 'Full Cut' },
                  ]}
                />
              </div>

              <label className="flex items-center gap-3 h-12 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.printer_drawer_kick === '1'}
                  onChange={(e) => setForm({ ...form, printer_drawer_kick: e.target.checked ? '1' : '0' })}
                  className="w-5 h-5 accent-[#6AD4B0]"
                />
                <span className="text-[15px] text-ink">Kick cash drawer (RJ11) on cash tenders</span>
              </label>

              <div className="flex items-center gap-3 pt-2 pb-6 border-b border-hairline">
                <Button
                  variant="primary"
                  size="lg"
                  disabled={busy}
                  onClick={async () => {
                    const keys = [
                      'printer_mode',
                      'printer_name',
                      'printer_ip',
                      'printer_port',
                      'printer_cut_mode',
                      'printer_drawer_kick',
                    ];
                    if (clientMode) {
                      const payload: Record<string, string> = {};
                      for (const k of keys) payload[k] = form[k] ?? '';
                      await api.saveLocalPrinterSettings(payload);
                      onToast('Local lane receipt printer saved.');
                    } else {
                      await saveFormKeys(keys);
                    }
                  }}
                >
                  Save Receipt Printer
                </Button>
                <Button
                  variant="secondary"
                  size="lg"
                  onClick={async () => {
                    try {
                      const keys = [
                        'printer_mode',
                        'printer_name',
                        'printer_ip',
                        'printer_port',
                        'printer_cut_mode',
                        'printer_drawer_kick',
                      ];
                      if (clientMode) {
                        const payload: Record<string, string> = {};
                        for (const k of keys) payload[k] = form[k] ?? '';
                        await api.saveLocalPrinterSettings(payload);
                      } else {
                        await saveFormKeys(keys);
                      }
                      await api.testPrint();
                      onToast('Test print sent to printer.');
                    } catch (e) {
                      onToast(extractError(e), 'error');
                    }
                  }}
                >
                  <Printer className="w-4 h-4" />
                  Test Receipt Print
                </Button>
              </div>

              {/* Barcode Label Printer Subsection */}
              <div className="space-y-4 pt-2">
                <div>
                  <h3 className="text-[18px] font-semibold text-ink">Barcode Label Printer</h3>
                  <p className="text-[14px] text-ink-2 mt-0.5">
                    Used for weighed produce/meat labels (EAN-13) and shelf/product barcode stickers. Works with TSPL (Xprinter/TSC), ZPL (Zebra), or falls back to your 80mm thermal printer.
                  </p>
                </div>

                <Segmented
                  value={
                    ((form.label_printer_mode === 'tspl' ||
                    form.label_printer_mode === 'zpl' ||
                    form.label_printer_mode === 'none'
                      ? form.label_printer_mode
                      : 'escpos_80mm') as 'tspl' | 'zpl' | 'escpos_80mm' | 'none')
                  }
                  onChange={(v) => setForm({ ...form, label_printer_mode: v })}
                  options={[
                    { value: 'tspl', label: 'TSPL (Xprinter/TSC)' },
                    { value: 'zpl', label: 'ZPL (Zebra)' },
                    { value: 'escpos_80mm', label: '80mm Fallback' },
                    { value: 'none', label: 'Disabled' },
                  ]}
                />

                {(form.label_printer_mode === 'tspl' || form.label_printer_mode === 'zpl') && (
                  <>
                    <SelectSheet
                      label="Windows Barcode Label Printer"
                      placeholder="Select installed label printer"
                      sheetTitle="Select Label Printer"
                      options={printers.map((p) => ({
                        value: p.name,
                        label: p.name,
                        subtitle: p.is_default ? `Default · ${p.port}` : p.port,
                      }))}
                      value={form.label_printer_name || null}
                      onChange={(name) => setForm({ ...form, label_printer_name: name })}
                      emptyText="No Windows printers found."
                    />
                    <div className="grid grid-cols-2 gap-4">
                      <Field label="Label Width (mm)">
                        <input
                          type="number"
                          min="25"
                          max="110"
                          value={form.label_width_mm ?? '50'}
                          onChange={(e) => setForm({ ...form, label_width_mm: e.target.value })}
                          className="pos-input tabular-nums"
                        />
                      </Field>
                      <Field label="Label Height (mm)">
                        <input
                          type="number"
                          min="15"
                          max="100"
                          value={form.label_height_mm ?? '30'}
                          onChange={(e) => setForm({ ...form, label_height_mm: e.target.value })}
                          className="pos-input tabular-nums"
                        />
                      </Field>
                    </div>
                  </>
                )}

                <div className="flex items-center gap-3 pt-1">
                  <Button
                    variant="primary"
                    disabled={busy}
                    onClick={async () => {
                      const keys = [
                        'label_printer_mode',
                        'label_printer_name',
                        'label_width_mm',
                        'label_height_mm',
                      ];
                      if (clientMode && clientCfg) {
                        const payload: Record<string, string> = {};
                        for (const k of keys) payload[k] = form[k] ?? '';
                        await api.saveLocalPrinterSettings(payload);
                        saveClientLaneConfig({
                          ...clientCfg,
                          labelPrinterMode: form.label_printer_mode || 'escpos_80mm',
                        });
                        onToast('Local label printer settings saved.');
                      } else {
                        await saveFormKeys(keys);
                      }
                    }}
                  >
                    Save Label Printer
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={async () => {
                      try {
                        const keys = [
                          'label_printer_mode',
                          'label_printer_name',
                          'label_width_mm',
                          'label_height_mm',
                        ];
                        if (clientMode) {
                          const payload: Record<string, string> = {};
                          for (const k of keys) payload[k] = form[k] ?? '';
                          await api.saveLocalPrinterSettings(payload);
                        } else {
                          await saveFormKeys(keys);
                        }
                        await api.testLabelPrint();
                        onToast('Test barcode label sent to printer.');
                      } catch (e) {
                        onToast(extractError(e), 'error');
                      }
                    }}
                  >
                    <Tag className="w-4 h-4" />
                    Test Label Print
                  </Button>
                </div>
              </div>
            </div>
          )}

          {section === 'network' && (
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-[20px] font-semibold text-ink">Network & Checkout Lanes</h2>
                  <p className="text-[14px] text-ink-2 mt-0.5">
                    Run multiple checkout lanes over local Wi-Fi or Ethernet. One Host PC holds the database and license; Client Lane PCs connect to it and print to their own local USB printers.
                  </p>
                </div>
                <Network className="w-6 h-6 text-ink-3 shrink-0" />
              </div>

              {clientMode && clientCfg ? (
                <div className="space-y-4">
                  <div className="divide-y divide-hairline border-y border-hairline text-[15px]">
                    <div className="py-3 flex justify-between">
                      <span className="text-ink-2">This PC Role</span>
                      <span className="font-semibold text-accent-ink">Checkout Lane (Client)</span>
                    </div>
                    <div className="py-3 flex justify-between">
                      <span className="text-ink-2">Lane Name</span>
                      <span className="font-medium text-ink">{clientCfg.laneName}</span>
                    </div>
                    <div className="py-3 flex justify-between">
                      <span className="text-ink-2">Connected Host PC</span>
                      <span className="font-mono text-ink">{clientCfg.hostUrl}</span>
                    </div>
                  </div>
                  <Button
                    variant="danger"
                    onClick={() => {
                      clearClientLaneConfig();
                      window.location.reload();
                    }}
                  >
                    Disconnect & Return to Standalone Mode
                  </Button>
                </div>
              ) : (
                <>
                  <div className="divide-y divide-hairline border-y border-hairline text-[15px]">
                    <div className="py-3 flex justify-between items-center">
                      <span className="text-ink-2">Host LAN Server</span>
                      <span
                        className={`font-semibold text-[13px] uppercase ${
                          lanStatus?.running ? 'text-accent-ink' : 'text-ink-2'
                        }`}
                      >
                        {lanStatus?.running
                          ? `Running on port ${lanStatus.port}`
                          : 'Stopped (Standalone)'}
                      </span>
                    </div>
                    {lanStatus && lanStatus.local_ips.length > 0 && (
                      <div className="py-3 flex justify-between items-center">
                        <span className="text-ink-2">Connect Client Lanes To</span>
                        <span className="font-mono font-semibold text-ink">
                          http://{lanStatus.local_ips[0]}:{form.lan_port || '4782'}
                        </span>
                      </div>
                    )}
                  </div>

                  <label className="flex items-center gap-3 h-12 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.lan_server_enabled === '1'}
                      onChange={(e) =>
                        setForm({ ...form, lan_server_enabled: e.target.checked ? '1' : '0' })
                      }
                      className="w-5 h-5 accent-[#6AD4B0]"
                    />
                    <span className="text-[15px] text-ink">
                      Enable Multi-Lane Host Server (allow Client Lane PCs on this LAN)
                    </span>
                  </label>

                  <div className="grid grid-cols-3 gap-4">
                    <Field label="This PC Lane Name">
                      <input
                        type="text"
                        value={form.lane_name ?? 'Main Till'}
                        onChange={(e) => setForm({ ...form, lane_name: e.target.value })}
                        className="pos-input"
                      />
                    </Field>
                    <Field label="LAN Port">
                      <input
                        type="text"
                        value={form.lan_port ?? '4782'}
                        onChange={(e) =>
                          setForm({ ...form, lan_port: e.target.value.replace(/\D/g, '') })
                        }
                        className="pos-input tabular-nums font-mono"
                      />
                    </Field>
                    <Field label="Pairing Code">
                      <input
                        type="text"
                        value={form.lan_pairing_code ?? ''}
                        onChange={(e) => setForm({ ...form, lan_pairing_code: e.target.value })}
                        className="pos-input tabular-nums font-mono"
                      />
                    </Field>
                  </div>

                  <div className="flex items-center gap-3 pb-6 border-b border-hairline">
                    <Button
                      variant="primary"
                      size="lg"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await api.saveSettings({
                            lane_name: form.lane_name ?? 'Main Till',
                            lan_server_enabled: form.lan_server_enabled ?? '0',
                            lan_port: form.lan_port || '4782',
                            lan_pairing_code: form.lan_pairing_code || '482910',
                          });
                          const st = await api.restartLanServer();
                          setLanStatus(st);
                          await onChanged();
                          onToast(
                            st.running
                              ? `LAN Host Server running on port ${st.port}.`
                              : 'LAN Host Server stopped.',
                          );
                        } catch (e) {
                          onToast(extractError(e), 'error');
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Save & Apply Network Settings
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => {
                        const code = String(Math.floor(100000 + Math.random() * 900000));
                        setForm({ ...form, lan_pairing_code: code });
                      }}
                    >
                      New Code
                    </Button>
                  </div>

                  {/* Option to switch this PC into Client Lane mode */}
                  <div className="space-y-3 pt-1">
                    <h3 className="text-[16px] font-semibold text-ink">
                      Or Connect This PC as a Client Lane
                    </h3>
                    <div className="grid grid-cols-3 gap-3">
                      <Field label="Host PC Address">
                        <input
                          type="text"
                          value={clientHostUrl}
                          onChange={(e) => setClientHostUrl(e.target.value)}
                          placeholder="http://192.168.1.50:4782"
                          className="pos-input font-mono text-[14px]"
                        />
                      </Field>
                      <Field label="Pairing Code">
                        <input
                          type="text"
                          value={clientPairing}
                          onChange={(e) => setClientPairing(e.target.value)}
                          placeholder="6-digit code"
                          className="pos-input font-mono text-[14px]"
                        />
                      </Field>
                      <Field label="Lane Name">
                        <input
                          type="text"
                          value={clientLaneName}
                          onChange={(e) => setClientLaneName(e.target.value)}
                          placeholder="Lane 2"
                          className="pos-input text-[14px]"
                        />
                      </Field>
                    </div>
                    {pingResult && <div className="text-[14px] text-accent-ink">{pingResult}</div>}
                    <div className="flex gap-2">
                      <Button
                        variant="secondary"
                        disabled={!clientHostUrl.trim()}
                        onClick={async () => {
                          setPingResult(null);
                          try {
                            const info = await pingLanHost(clientHostUrl);
                            setPingResult(
                              `Connected to "${info.restaurant_name}" (${info.business_mode} mode)`,
                            );
                          } catch (e) {
                            onToast(extractError(e), 'error');
                          }
                        }}
                      >
                        Test Connection
                      </Button>
                      <Button
                        variant="secondary"
                        disabled={!clientHostUrl.trim() || !clientPairing.trim()}
                        onClick={() => {
                          saveClientLaneConfig({
                            hostUrl: clientHostUrl,
                            pairingCode: clientPairing,
                            laneName: clientLaneName || 'Lane 2',
                          });
                          window.location.reload();
                        }}
                      >
                        Switch to Client Lane
                      </Button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {section === 'behaviour' && (
            <div className="space-y-5">
              <h2 className="text-[20px] font-semibold text-ink">Business Mode & Behaviour</h2>

              <div className="space-y-2 pb-4 border-b border-hairline">
                <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                  Business Mode
                </div>
                <Segmented
                  value={
                    ((form.business_mode === 'retail' || form.business_mode === 'hybrid'
                      ? form.business_mode
                      : 'restaurant') as 'restaurant' | 'retail' | 'hybrid')
                  }
                  onChange={(v) => setForm({ ...form, business_mode: v })}
                  options={[
                    { value: 'restaurant', label: 'Restaurant / Bar' },
                    { value: 'retail', label: 'Retail / Supermarket' },
                    { value: 'hybrid', label: 'Hybrid (Both)' },
                  ]}
                />
                <p className="text-[13px] text-ink-2">
                  Restaurant shows POS & Open Tabs. Retail shows the scan-first Checkout screen. Hybrid enables both tabs side by side.
                </p>
              </div>
              <label className="flex items-center gap-3 h-12 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.require_shift === '1'}
                  onChange={(e) => setForm({ ...form, require_shift: e.target.checked ? '1' : '0' })}
                  className="w-5 h-5 accent-[#6AD4B0]"
                />
                <span className="text-[15px] text-ink">Require an open shift before placing orders</span>
              </label>

              <label className="flex items-center gap-3 h-12 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.allow_negative_stock === '1'}
                  onChange={(e) =>
                    setForm({ ...form, allow_negative_stock: e.target.checked ? '1' : '0' })
                  }
                  className="w-5 h-5 accent-[#6AD4B0]"
                />
                <span className="text-[15px] text-ink">Allow selling drinks with 0 stock</span>
              </label>

              <label className="flex items-center gap-3 h-12 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.show_onscreen_keyboard === '1'}
                  onChange={(e) =>
                    setForm({ ...form, show_onscreen_keyboard: e.target.checked ? '1' : '0' })
                  }
                  className="w-5 h-5 accent-[#6AD4B0]"
                />
                <span className="text-[15px] text-ink">Show on-screen touch keyboard on POS inputs</span>
              </label>

              <div className="grid grid-cols-3 gap-4">
                <Field label="Order # Prefix">
                  <input
                    type="text"
                    value={form.order_prefix ?? 'POS'}
                    onChange={(e) => setForm({ ...form, order_prefix: e.target.value })}
                    className="pos-input"
                  />
                </Field>
                <Field label="Tab Age Warning (mins)">
                  <input
                    type="number"
                    min="5"
                    value={form.tab_age_warning_minutes ?? '90'}
                    onChange={(e) => setForm({ ...form, tab_age_warning_minutes: e.target.value })}
                    className="pos-input tabular-nums"
                  />
                </Field>
                <Field label="Idle Auto-Lock (mins, 0=off)">
                  <input
                    type="number"
                    min="0"
                    value={form.idle_auto_lock_minutes ?? '15'}
                    onChange={(e) => setForm({ ...form, idle_auto_lock_minutes: e.target.value })}
                    className="pos-input tabular-nums"
                  />
                </Field>
              </div>

              <Button
                variant="primary"
                size="lg"
                disabled={busy}
                onClick={() =>
                  void saveFormKeys([
                    'business_mode',
                    'require_shift',
                    'allow_negative_stock',
                    'show_onscreen_keyboard',
                    'order_prefix',
                    'tab_age_warning_minutes',
                    'idle_auto_lock_minutes',
                  ])
                }
              >
                Save Mode & Behaviour
              </Button>
            </div>
          )}

          {section === 'backup' && (
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-[20px] font-semibold text-ink">Backup & Restore</h2>
                  <p className="text-[14px] text-ink-2 mt-0.5">
                    Automatic backups run daily and on app close. You can also set a USB drive folder.
                  </p>
                </div>
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const info = await api.backupNow();
                      setBackups(await api.listBackups());
                      onToast(`Backup created: ${info.filename}`);
                    } catch (e) {
                      onToast(extractError(e), 'error');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <HardDrive className="w-4 h-4" />
                  Backup Now
                </Button>
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div className="col-span-2">
                  <Field label="Backup Folder Path">
                    <input
                      type="text"
                      value={form.backup_dir ?? ''}
                      onChange={(e) => setForm({ ...form, backup_dir: e.target.value })}
                      className="pos-input"
                    />
                  </Field>
                </div>
                <Field label="Keep Last N Backups">
                  <input
                    type="number"
                    min="1"
                    value={form.backup_keep_count ?? '14'}
                    onChange={(e) => setForm({ ...form, backup_keep_count: e.target.value })}
                    className="pos-input tabular-nums"
                  />
                </Field>
              </div>

              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => void saveFormKeys(['backup_dir', 'backup_keep_count'])}
              >
                Save Backup Folder
              </Button>

              <div className="pt-4">
                <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-2">
                  Available Backups
                </div>
                <div className="divide-y divide-hairline border-y border-hairline">
                  {backups.length === 0 ? (
                    <div className="py-8 text-[14px] text-ink-2">No backup files yet.</div>
                  ) : (
                    backups.map((b) => (
                      <div key={b.path} className="py-3 flex items-center justify-between gap-4">
                        <div className="min-w-0">
                          <div className="text-[15px] font-medium text-ink truncate">{b.filename}</div>
                          <div className="text-[13px] text-ink-2 tabular-nums">
                            {formatDateTimeShort(b.created_at)} · {(b.size_bytes / 1024).toFixed(1)} KB
                          </div>
                        </div>
                        <Button variant="secondary" onClick={() => setRestoreTarget(b)}>
                          Restore
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {section === 'audit' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-[20px] font-semibold text-ink">Audit Log</h2>
                <Button
                  variant="secondary"
                  onClick={() => api.listAuditLog(null, 200).then(setAuditEntries).catch(() => {})}
                >
                  Refresh
                </Button>
              </div>
              <div className="divide-y divide-hairline border-y border-hairline">
                {auditEntries.map((a) => (
                  <div key={a.id} className="py-3 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-[15px] font-medium text-ink">
                        {a.action}{' '}
                        <span className="text-ink-2 font-normal">
                          · {a.entity} #{a.entity_id}
                        </span>
                      </div>
                      <div className="text-[13px] text-ink-2">
                        By {a.by_name || 'System'}
                        {a.approved_by_name ? ` · Approved by ${a.approved_by_name}` : ''}
                      </div>
                      <div className="text-[12px] text-ink-3 truncate max-w-xl mt-0.5">
                        {a.details_json}
                      </div>
                    </div>
                    <span className="text-[13px] text-ink-2 tabular-nums shrink-0">
                      {formatDateTimeShort(a.created_at)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'license' && (
            <div className="space-y-6">
              <div className="flex items-center gap-3">
                <img src="/hosila-logo.png" alt="Hosila POS" className="w-10 h-10 object-contain" />
                <div>
                  <h2 className="text-[20px] font-semibold text-ink">License & Activation</h2>
                  <p className="text-[14px] text-ink-2">
                    Hosila POS v{__HOSILA_POS_VERSION__} · Product ID: <span className="font-mono text-ink">hosila-pos</span>
                  </p>
                </div>
              </div>

              {/* Current License Summary */}
              <div className="divide-y divide-hairline border-y border-hairline text-[15px]">
                <div className="py-3 flex items-center justify-between gap-4">
                  <span className="text-ink-2">Status</span>
                  <span
                    className={`font-semibold uppercase text-[13px] tracking-[0.04em] ${
                      license.status === 'active' || license.status === 'trial'
                        ? 'text-accent-ink'
                        : 'text-danger-ink'
                    }`}
                  >
                    {license.status.replace('_', ' ')} {license.read_only ? '· READ-ONLY' : '· FULL ACCESS'}
                  </span>
                </div>

                <div className="py-3 flex items-center justify-between gap-4">
                  <span className="text-ink-2">Host PC Machine ID</span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-ink tabular-nums">
                      {license.machine_id}
                    </span>
                    <Button
                      variant="secondary"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(license.machine_id);
                          setCopiedMid(true);
                          window.setTimeout(() => setCopiedMid(false), 1800);
                        } catch {}
                      }}
                    >
                      {copiedMid ? <Check className="w-4 h-4 text-accent-ink" /> : <Copy className="w-4 h-4" />}
                      {copiedMid ? 'Copied' : 'Copy'}
                    </Button>
                  </div>
                </div>

                {license.customer_name && (
                  <div className="py-3 flex items-center justify-between gap-4">
                    <span className="text-ink-2">Licensed To</span>
                    <span className="font-medium text-ink">{license.customer_name}</span>
                  </div>
                )}

                {license.edition && (
                  <div className="py-3 flex items-center justify-between gap-4">
                    <span className="text-ink-2">Edition</span>
                    <span className="text-ink">{license.edition}</span>
                  </div>
                )}

                {license.serial && (
                  <div className="py-3 flex items-center justify-between gap-4">
                    <span className="text-ink-2">Key Serial</span>
                    <span className="font-mono text-ink">{license.serial}</span>
                  </div>
                )}

                <div className="py-3 flex items-center justify-between gap-4">
                  <span className="text-ink-2">Expiry</span>
                  <span className="tabular-nums text-ink">
                    {license.expires_at
                      ? `${license.expires_at.slice(0, 10)}${
                          license.days_remaining !== null ? ` (${license.days_remaining}d left)` : ''
                        }`
                      : license.status === 'active'
                        ? 'Lifetime'
                        : '—'}
                  </span>
                </div>

                <div className="py-3 text-[14px] text-ink-2">{license.message}</div>
              </div>

              {/* Apply / Renew Key Form */}
              <div className="space-y-3">
                <Field label="Apply / Renew Activation Key (HSL1...)">
                  <textarea
                    value={licenseKeyInput}
                    onChange={(e) => setLicenseKeyInput(e.target.value)}
                    placeholder="Paste official HSL1 activation key generated by Hosila KeyGen..."
                    rows={4}
                    spellCheck={false}
                    className="w-full p-3.5 rounded-[10px] bg-fill text-ink text-[14px] font-mono border-none outline-none focus:ring-2 focus:ring-accent resize-none"
                  />
                </Field>
                <Button
                  variant="primary"
                  size="lg"
                  disabled={busy || !licenseKeyInput.trim()}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const updated = await api.activateLicense(licenseKeyInput);
                      setLicenseKeyInput('');
                      await onChanged();
                      onToast(`License activated: ${updated.message}`);
                    } catch (e) {
                      onToast(extractError(e), 'error');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <KeyRound className="w-5 h-5" />
                  {busy ? 'Verifying...' : 'Activate / Renew Key'}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Staff Editor Sheet */}
      <Sheet
        open={staffSheetOpen}
        title={editStaff ? `Edit ${editStaff.name}` : 'Add Staff Member'}
        onClose={() => setStaffSheetOpen(false)}
        footer={
          <Button variant="primary" size="lg" fullWidth disabled={busy} onClick={() => void handleSaveStaff()}>
            Save Staff
          </Button>
        }
      >
        <div className="space-y-4">
          <Field label="Full Name *">
            <input type="text" value={stName} onChange={(e) => setStName(e.target.value)} className="pos-input" />
          </Field>
          <SelectSheet
            label="Role"
            placeholder="Select role"
            sheetTitle="Select Staff Role"
            options={roles.map((r) => ({ value: r.id, label: r.name }))}
            value={stRoleId}
            onChange={(id) => {
              setStRoleId(id);
              const r = roles.find((x) => x.id === id);
              if (!editStaff && r?.name === 'Waiter') setStCanLogin(false);
            }}
          />
          <label className="flex items-center gap-3 h-12 cursor-pointer">
            <input
              type="checkbox"
              checked={stCanLogin}
              onChange={(e) => setStCanLogin(e.target.checked)}
              className="w-5 h-5 accent-[#6AD4B0]"
            />
            <span className="text-[15px] text-ink">Can log in to POS terminal with PIN</span>
          </label>
          {stCanLogin && (
            <Field label={editStaff ? 'New PIN (leave blank to keep current)' : 'PIN (4–6 digits) *'}>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={stPin}
                onChange={(e) => setStPin(e.target.value.replace(/\D/g, ''))}
                placeholder="••••"
                className="pos-input tabular-nums"
              />
            </Field>
          )}
          <label className="flex items-center gap-3 h-12 cursor-pointer">
            <input
              type="checkbox"
              checked={stActive}
              onChange={(e) => setStActive(e.target.checked)}
              className="w-5 h-5 accent-[#6AD4B0]"
            />
            <span className="text-[15px] text-ink">Active</span>
          </label>
        </div>
      </Sheet>

      {/* Payment Method Sheet */}
      <Sheet
        open={pmSheetOpen}
        title={editPm ? `Edit ${editPm.name}` : 'Add Payment Method'}
        onClose={() => setPmSheetOpen(false)}
        footer={
          <Button variant="primary" size="lg" fullWidth disabled={busy} onClick={() => void handleSavePm()}>
            Save Payment Method
          </Button>
        }
      >
        <div className="space-y-4">
          <Field label="Name *">
            <input
              type="text"
              value={pmName}
              onChange={(e) => setPmName(e.target.value)}
              placeholder="e.g. Cash, Moniepoint POS, Bank Transfer"
              className="pos-input"
            />
          </Field>
          <div>
            <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Tender Type
            </div>
            <Segmented
              fullWidth
              value={pmType}
              onChange={setPmType}
              options={[
                { value: 'cash', label: 'Cash' },
                { value: 'card', label: 'Card' },
                { value: 'transfer', label: 'Transfer' },
                { value: 'other', label: 'Other' },
              ]}
            />
          </div>
          <Field label="Display Order">
            <input
              type="number"
              value={pmSort}
              onChange={(e) => setPmSort(e.target.value)}
              className="pos-input tabular-nums"
            />
          </Field>
          <label className="flex items-center gap-3 h-12 cursor-pointer">
            <input
              type="checkbox"
              checked={pmActive}
              onChange={(e) => setPmActive(e.target.checked)}
              className="w-5 h-5 accent-[#6AD4B0]"
            />
            <span className="text-[15px] text-ink">Enabled at checkout</span>
          </label>
        </div>
      </Sheet>

      {/* Tax Sheet */}
      <Sheet
        open={taxSheetOpen}
        title={editTax ? `Edit ${editTax.name}` : 'Add Tax Rule'}
        onClose={() => setTaxSheetOpen(false)}
        footer={
          <div className="flex gap-3">
            {editTax && (
              <Button
                variant="danger"
                onClick={async () => {
                  await api.deleteTax(editTax.id);
                  setTaxSheetOpen(false);
                  await onChanged();
                  onToast('Tax deleted.');
                }}
              >
                Delete
              </Button>
            )}
            <Button variant="primary" size="lg" fullWidth disabled={busy} onClick={() => void handleSaveTax()}>
              Save Tax
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <Field label="Tax Name *">
            <input
              type="text"
              value={txName}
              onChange={(e) => setTxName(e.target.value)}
              placeholder="e.g. VAT 7.5%"
              className="pos-input"
            />
          </Field>
          <Field label="Rate (%) *">
            <input
              type="number"
              step="0.01"
              min="0"
              max="100"
              value={txRatePct}
              onChange={(e) => setTxRatePct(e.target.value)}
              className="pos-input tabular-nums"
            />
          </Field>
          <label className="flex items-center gap-3 h-12 cursor-pointer">
            <input
              type="checkbox"
              checked={txIncl}
              onChange={(e) => setTxIncl(e.target.checked)}
              className="w-5 h-5 accent-[#6AD4B0]"
            />
            <span className="text-[15px] text-ink">Tax Inclusive (already inside menu price)</span>
          </label>
          <label className="flex items-center gap-3 h-12 cursor-pointer">
            <input
              type="checkbox"
              checked={txActive}
              onChange={(e) => setTxActive(e.target.checked)}
              className="w-5 h-5 accent-[#6AD4B0]"
            />
            <span className="text-[15px] text-ink">Active</span>
          </label>
        </div>
      </Sheet>

      {/* Restore Backup Owner PIN Modal */}
      <ApproverPinModal
        open={restoreTarget !== null}
        title="Restore Database Backup"
        subtitle={`Owner PIN required. Restoring ${restoreTarget?.filename ?? ''} will replace current data (a safety backup is taken first).`}
        onClose={() => setRestoreTarget(null)}
        onConfirm={async (pin) => {
          if (!restoreTarget) return;
          await api.restoreBackup(restoreTarget.path, pin);
          await onChanged();
          onToast('Backup restored successfully.');
        }}
      />
    </div>
  );
};

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div>
    <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
      {label}
    </label>
    {children}
  </div>
);
