import { invoke } from '@tauri-apps/api/core';
import type {
  AnalysisReport,
  AppBootstrap,
  AuditLogEntry,
  BackupFileInfo,
  BarcodeLookupResult,
  CashDropRecord,
  Category,
  ClientLaneConfig,
  ItemBarcode,
  LanStatusInfo,
  LicenseStatus,
  MenuItem,
  OrderDetail,
  OrderSummary,
  PaymentMethod,
  PrintedLabelResult,
  PrintJobInfo,
  RoleWithPerms,
  SalesReport,
  ShiftRecord,
  ShiftReport,
  StaffUser,
  StockMovement,
  StockReconciliationReport,
  Supplier,
  TaxRule,
  WindowsPrinterInfo,
} from './types';

const CLIENT_CFG_KEY = 'hosila_client_lane_config';
const CLIENT_SESSION_KEY = 'hosila_client_lane_session';

export function getClientLaneConfig(): ClientLaneConfig | null {
  try {
    const raw = localStorage.getItem(CLIENT_CFG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ClientLaneConfig;
    if (parsed && parsed.hostUrl && parsed.pairingCode) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveClientLaneConfig(cfg: ClientLaneConfig): void {
  const normalized: ClientLaneConfig = {
    hostUrl: cfg.hostUrl.trim().replace(/\/+$/, ''),
    pairingCode: cfg.pairingCode.trim(),
    laneName: cfg.laneName.trim() || 'Lane 2',
    labelPrinterMode: cfg.labelPrinterMode || 'escpos_80mm',
  };
  localStorage.setItem(CLIENT_CFG_KEY, JSON.stringify(normalized));
}

export function clearClientLaneConfig(): void {
  localStorage.removeItem(CLIENT_CFG_KEY);
  sessionStorage.removeItem(CLIENT_SESSION_KEY);
}

export function isClientLaneMode(): boolean {
  return getClientLaneConfig() !== null;
}

export async function pingLanHost(hostUrl: string): Promise<{
  ok: boolean;
  restaurant_name: string;
  business_mode: string;
  version: string;
}> {
  const base = hostUrl.trim().replace(/\/+$/, '');
  const resp = await fetch(`${base}/api/ping`, { method: 'GET' });
  if (!resp.ok) {
    throw new Error(`Host returned HTTP ${resp.status}`);
  }
  return (await resp.json()) as {
    ok: boolean;
    restaurant_name: string;
    business_mode: string;
    version: string;
  };
}

interface LanInvokeEnvelope<T> {
  data: T;
  local_prints?: Array<{ kind: string; target: string; data_b64: string }>;
}

async function callBackend<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const cfg = getClientLaneConfig();
  if (!cfg) {
    return invoke<T>(cmd, args);
  }

  const sessionToken = sessionStorage.getItem(CLIENT_SESSION_KEY) || '';
  const resp = await fetch(`${cfg.hostUrl}/api/invoke/${cmd}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hosila-Lan-Key': cfg.pairingCode,
      'X-Hosila-Session': sessionToken,
      'X-Hosila-Lane': cfg.laneName || 'Lane 2',
      'X-Hosila-Label-Mode': cfg.labelPrinterMode || 'escpos_80mm',
    },
    body: JSON.stringify(args ?? {}),
  });

  const payload = (await resp.json().catch(() => ({}))) as LanInvokeEnvelope<T> & {
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(payload.error || `Host error (HTTP ${resp.status})`);
  }

  // Forward any receipt/label bytes returned by the Host to this Client Lane's local USB printer
  if (payload.local_prints && payload.local_prints.length > 0) {
    for (const pj of payload.local_prints) {
      try {
        await invoke('print_raw_bytes_local', {
          kind: pj.kind,
          dataB64: pj.data_b64,
          target: pj.target,
        });
      } catch {
        // Local print queue will report or fail cleanly without aborting the committed Host sale
      }
    }
  }

  return payload.data;
}

export const api = {
  // Auth & bootstrap
  getBootstrap: () => callBackend<AppBootstrap>('get_bootstrap'),
  completeFirstRun: (input: {
    restaurant_name: string;
    restaurant_address?: string;
    restaurant_phone?: string;
    business_mode?: 'restaurant' | 'retail' | 'hybrid';
    lane_name?: string;
    owner_name: string;
    owner_pin: string;
    waiter_names?: string[];
    printer_mode: string;
    printer_name?: string;
    printer_ip?: string;
    printer_port?: string;
  }) => invoke<StaffUser>('complete_first_run', { input }),
  loginPin: async (staffId: number | null, pin: string): Promise<StaffUser> => {
    if (isClientLaneMode()) {
      const res = await callBackend<{ user: StaffUser; session_token: string }>('login_pin', {
        staffId,
        pin,
      });
      if (res.session_token) {
        sessionStorage.setItem(CLIENT_SESSION_KEY, res.session_token);
      }
      return res.user;
    }
    return invoke<StaffUser>('login_pin', { staffId, pin });
  },
  logout: async (): Promise<void> => {
    try {
      await callBackend<void>('logout');
    } finally {
      sessionStorage.removeItem(CLIENT_SESSION_KEY);
    }
  },
  getCurrentUser: () => callBackend<StaffUser | null>('get_current_user'),
  checkApproverPin: (pin: string, perm: string) =>
    callBackend<StaffUser>('check_approver_pin', { pin, perm }),

  // Offline licensing
  getLicenseStatus: () => callBackend<LicenseStatus>('get_license_status'),
  startOfflineTrial: () => invoke<LicenseStatus>('start_offline_trial'),
  activateLicense: (key: string) => invoke<LicenseStatus>('activate_license', { key }),

  // Barcodes & labels
  lookupBarcode: (code: string) => callBackend<BarcodeLookupResult>('lookup_barcode', { code }),
  saveItemBarcode: (input: {
    id?: number | null;
    menu_item_id: number;
    barcode: string;
    pack_qty?: number;
    pack_price?: number | null;
    label?: string;
  }) => callBackend<ItemBarcode>('save_item_barcode', { input }),
  deleteItemBarcode: (id: number) => callBackend<void>('delete_item_barcode', { id }),
  generateItemBarcode: (menuItemId: number) =>
    callBackend<ItemBarcode>('generate_item_barcode', { menuItemId }),
  printWeighedLabel: (menuItemId: number, weightKg: number, copies?: number) =>
    callBackend<PrintedLabelResult>('print_weighed_label', {
      menuItemId,
      weightKg,
      copies: copies ?? 1,
    }),
  printItemBarcodeLabel: (menuItemId: number, barcode?: string | null, copies?: number) =>
    callBackend<PrintedLabelResult>('print_item_barcode_label', {
      menuItemId,
      barcode: barcode ?? null,
      copies: copies ?? 1,
    }),
  testLabelPrint: () => invoke<void>('test_label_print'),
  openCashDrawerLocal: () => invoke<void>('open_cash_drawer_local'),

  // Menu & categories
  saveCategory: (input: {
    id?: number | null;
    name: string;
    type: 'drink' | 'food' | 'retail';
    sort?: number;
    active?: boolean;
  }) => callBackend<Category>('save_category', { input }),
  deleteCategory: (id: number) => callBackend<void>('delete_category', { id }),
  saveMenuItem: (input: {
    id?: number | null;
    category_id?: number | null;
    type: 'drink' | 'food' | 'retail';
    name: string;
    sku?: string;
    plu?: string;
    sold_by?: 'unit' | 'weight';
    unit?: string;
    price: number;
    cost?: number;
    track_stock?: boolean;
    stock_qty?: number;
    low_stock_at?: number;
    available?: boolean;
    sort?: number;
    initial_barcode?: string;
  }) => callBackend<MenuItem>('save_menu_item', { input }),
  toggleMenuItemAvailable: (id: number, available: boolean) =>
    callBackend<void>('toggle_menu_item_available', { id, available }),
  deleteMenuItem: (id: number) => callBackend<void>('delete_menu_item', { id }),
  exportMenuCsv: () => invoke<string>('export_menu_csv'),
  importMenuCsv: (csvText: string) =>
    invoke<{ imported: number; updated: number; skipped: number }>('import_menu_csv', {
      csvText,
    }),

  // Orders
  placeOrder: (input: {
    kind: 'quick' | 'tab' | 'hold';
    waiter_id?: number | null;
    lane_name?: string;
    table_no?: string;
    customer_name?: string;
    items: Array<{
      menu_item_id: number;
      qty: number;
      notes?: string;
      barcode_id?: number | null;
    }>;
    payments?: Array<{ method_id: number; amount: number; tendered?: number }>;
    discount_total?: number;
    discount_reason?: string;
    approver_pin?: string;
    skip_docket?: boolean;
  }) => callBackend<OrderDetail>('place_order', { input }),
  addRoundToTab: (input: {
    order_id: number;
    waiter_id: number;
    items: Array<{
      menu_item_id: number;
      qty: number;
      notes?: string;
      barcode_id?: number | null;
    }>;
  }) => callBackend<OrderDetail>('add_round_to_tab', { input }),

  // Tabs, holds & history
  listOpenTabs: () => callBackend<OrderSummary[]>('list_open_tabs'),
  listHeldOrders: () => callBackend<OrderSummary[]>('list_held_orders'),
  recallHeldOrder: (orderId: number) =>
    callBackend<OrderDetail>('recall_held_order', { orderId }),
  discardHeldOrder: (orderId: number) =>
    callBackend<void>('discard_held_order', { orderId }),
  listOrderHistory: (filter: {
    date_from?: string;
    date_to?: string;
    search?: string;
    waiter_id?: number | null;
    method_id?: number | null;
  }) => callBackend<OrderSummary[]>('list_order_history', { filter }),
  getOrderDetail: (orderId: number) => callBackend<OrderDetail>('get_order_detail', { orderId }),
  printTabBill: (orderId: number) => callBackend<void>('print_tab_bill', { orderId }),
  reprintReceipt: (orderId: number) => callBackend<void>('reprint_receipt', { orderId }),
  reprintDocket: (orderId: number, roundId?: number | null) =>
    invoke<void>('reprint_docket', { orderId, roundId: roundId ?? null }),
  settleTab: (input: {
    order_id: number;
    payments: Array<{ method_id: number; amount: number; tendered?: number }>;
    discount_total?: number;
    discount_reason?: string;
    approver_pin?: string;
    lane_name?: string;
  }) => callBackend<OrderDetail>('settle_tab', { input }),
  transferTab: (input: {
    order_id: number;
    table_no?: string;
    customer_name?: string;
    waiter_id?: number;
  }) => callBackend<OrderDetail>('transfer_tab', { input }),
  mergeTabs: (targetOrderId: number, sourceOrderId: number) =>
    callBackend<OrderDetail>('merge_tabs', { targetOrderId, sourceOrderId }),
  splitTab: (input: {
    source_order_id: number;
    selections: Array<{ order_item_id: number; qty: number }>;
    new_table_no?: string;
    new_customer_name?: string;
  }) => callBackend<OrderDetail>('split_tab', { input }),
  voidOrderItem: (input: {
    order_id: number;
    order_item_id: number;
    reason: string;
    approver_pin: string;
  }) => callBackend<OrderDetail>('void_order_item', { input }),
  refundSettledOrder: (input: {
    order_id: number;
    reason: string;
    approver_pin: string;
  }) => callBackend<OrderDetail>('refund_settled_order', { input }),

  // Stock & suppliers
  restockDrink: (input: {
    menu_item_id: number;
    qty: number;
    packs?: number;
    units_per_pack?: number;
    unit_cost: number;
    supplier_id?: number | null;
    reason?: string;
  }) => callBackend<number>('restock_drink', { input }),
  adjustStock: (input: { menu_item_id: number; qty_delta: number; reason: string }) =>
    callBackend<number>('adjust_stock', { input }),
  postStockCount: (
    lines: Array<{ menu_item_id: number; counted_qty: number }>,
    notes?: string,
  ) => invoke<number>('post_stock_count', { lines, notes: notes ?? null }),
  listStockMovements: (filter: {
    menu_item_id?: number | null;
    kind?: string | null;
    date_from?: string;
    date_to?: string;
  }) => callBackend<StockMovement[]>('list_stock_movements', { filter }),
  listSuppliers: () => callBackend<Supplier[]>('list_suppliers'),
  saveSupplier: (input: { id?: number | null; name: string; phone?: string; notes?: string }) =>
    invoke<Supplier>('save_supplier', { input }),
  deleteSupplier: (id: number) => invoke<void>('delete_supplier', { id }),

  // Reports
  getSalesReport: (input: { date_from: string; date_to: string; shift_id?: number | null }) =>
    callBackend<SalesReport>('get_sales_report', { input }),
  getAnalysisReport: (input: { date_from: string; date_to: string; shift_id?: number | null }) =>
    callBackend<AnalysisReport>('get_analysis_report', { input }),
  getStockReconciliation: (input: {
    date_from: string;
    date_to: string;
    scope?: 'drink' | 'all';
  }) => callBackend<StockReconciliationReport>('get_stock_reconciliation', { input }),
  exportSalesExcel: (input: { date_from: string; date_to: string; shift_id?: number | null }) =>
    invoke<string>('export_sales_excel', { input }),
  exportStockReconciliationExcel: (input: {
    date_from: string;
    date_to: string;
    scope?: 'drink' | 'all';
  }) => invoke<string>('export_stock_reconciliation_excel', { input }),
  exportSalesPdf: (input: { date_from: string; date_to: string; shift_id?: number | null }) =>
    invoke<string>('export_sales_pdf', { input }),
  printSalesSummary: (input: { date_from: string; date_to: string; shift_id?: number | null }) =>
    invoke<void>('print_sales_summary', { input }),
  openExportsFolder: () => invoke<void>('open_exports_folder'),

  // Shifts
  openShift: (openingFloat: number, laneName?: string) =>
    callBackend<ShiftRecord>('open_shift', { openingFloat, laneName: laneName ?? null }),
  recordCashDrop: (input: {
    shift_id: number;
    kind: 'safe_drop' | 'payout';
    amount: number;
    reason: string;
  }) => callBackend<CashDropRecord>('record_cash_drop', { input }),
  getShiftReport: (shiftId: number) => callBackend<ShiftReport>('get_shift_report', { shiftId }),
  closeShift: (input: {
    shift_id: number;
    counted_cash: number;
    notes?: string;
    force_with_open_tabs?: boolean;
    print_z_report?: boolean;
  }) => callBackend<ShiftReport>('close_shift', { input }),
  listShifts: () => callBackend<ShiftRecord[]>('list_shifts'),
  printShiftReport: (shiftId: number) => callBackend<void>('print_shift_report', { shiftId }),

  // Settings & audit
  saveSettings: (entries: Record<string, string>) =>
    callBackend<void>('save_settings', { entries }),
  saveLocalPrinterSettings: (entries: Record<string, string>) =>
    invoke<void>('save_local_printer_settings', { entries }),
  saveStaff: (input: {
    id?: number | null;
    name: string;
    role_id: number;
    pin?: string | null;
    can_login: boolean;
    active: boolean;
  }) => callBackend<StaffUser>('save_staff', { input }),
  updateRolePermissions: (roleId: number, permissions: string[]) =>
    callBackend<RoleWithPerms[]>('update_role_permissions', { roleId, permissions }),
  savePaymentMethod: (input: {
    id?: number | null;
    name: string;
    type: 'cash' | 'card' | 'transfer' | 'other';
    active: boolean;
    sort: number;
  }) => callBackend<PaymentMethod>('save_payment_method', { input }),
  saveTax: (input: {
    id?: number | null;
    name: string;
    rate_bp: number;
    inclusive: boolean;
    active: boolean;
  }) => callBackend<TaxRule>('save_tax', { input }),
  deleteTax: (id: number) => callBackend<void>('delete_tax', { id }),
  listAuditLog: (action?: string | null, limit?: number) =>
    invoke<AuditLogEntry[]>('list_audit_log', { action: action ?? null, limit: limit ?? 200 }),

  // Printing (always local to this PC)
  listPrinters: () => invoke<WindowsPrinterInfo[]>('list_printers'),
  testPrint: () => invoke<number>('test_print'),
  listFailedPrintJobs: () => invoke<PrintJobInfo[]>('list_failed_print_jobs'),
  retryPrintJob: (jobId: number) => invoke<void>('retry_print_job', { jobId }),
  dismissPrintJob: (jobId: number) => invoke<void>('dismiss_print_job', { jobId }),

  // LAN Host server (always local to this PC)
  getLanStatus: () => invoke<LanStatusInfo>('get_lan_status'),
  restartLanServer: () => invoke<LanStatusInfo>('restart_lan_server'),

  // Backup (always local to Host PC)
  backupNow: () => invoke<BackupFileInfo>('backup_now'),
  listBackups: () => invoke<BackupFileInfo[]>('list_backups'),
  restoreBackup: (backupPath: string, ownerPin: string) =>
    invoke<void>('restore_backup', { backupPath, ownerPin }),
};

export function hasPerm(user: StaffUser | null, perm: string): boolean {
  if (!user) return false;
  if (user.role_name === 'Owner') return true;
  return user.permissions.includes(perm);
}

export function extractError(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return 'Unexpected error occurred.';
}
