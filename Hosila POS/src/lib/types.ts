export type StaffUser = {
  id: number;
  name: string;
  role_id: number;
  role_name: string;
  can_login: boolean;
  active: boolean;
  permissions: string[];
  created_at: string;
};

export type RoleWithPerms = {
  id: number;
  name: string;
  permissions: string[];
};

export type PaymentMethod = {
  id: number;
  name: string;
  type: 'cash' | 'card' | 'transfer' | 'other';
  active: boolean;
  sort: number;
};

export type TaxRule = {
  id: number;
  name: string;
  rate_bp: number;
  inclusive: boolean;
  active: boolean;
};

export type TaxLine = {
  name: string;
  rate_bp: number;
  inclusive: boolean;
  amount: number;
};

export type Category = {
  id: number;
  name: string;
  type: 'drink' | 'food' | 'retail';
  sort: number;
  active: boolean;
};

export type ItemBarcode = {
  id: number;
  menu_item_id: number;
  barcode: string;
  pack_qty: number;
  pack_price: number | null;
  label: string;
};

export type MenuItem = {
  id: number;
  category_id: number | null;
  category_name: string;
  type: 'drink' | 'food' | 'retail';
  name: string;
  sku: string;
  plu: string;
  sold_by: 'unit' | 'weight';
  unit: string;
  price: number; // kobo (per unit or per kg)
  cost: number; // kobo
  track_stock: boolean;
  stock_qty: number;
  low_stock_at: number;
  available: boolean;
  sort: number;
  barcodes: ItemBarcode[];
};

export type BarcodeLookupResult =
  | {
      kind: 'weighed';
      item: MenuItem;
      weight_kg: number;
      computed_price: number;
      barcode: string;
    }
  | {
      kind: 'item';
      item: MenuItem;
      barcode_entry: ItemBarcode;
      unit_price: number;
      qty: number;
    }
  | {
      kind: 'receipt';
      order_id: number;
      order_number: string;
      status: string;
    }
  | {
      kind: 'not_found';
      barcode: string;
    };

export type PrintedLabelResult = {
  barcode: string;
  computed_price: number;
  copies: number;
};

export type LanStatusInfo = {
  running: boolean;
  port: number | null;
  local_ips: string[];
};

export type ClientLaneConfig = {
  hostUrl: string;
  pairingCode: string;
  laneName: string;
  labelPrinterMode?: string;
};

export type CartItem = {
  menu_item_id: number;
  name: string;
  type: 'drink' | 'food' | 'retail';
  unit: string;
  unit_price: number; // kobo
  qty: number;
  notes: string;
  barcode_id?: number | null;
  line_key?: string;
};

export type OrderItemRecord = {
  id: number;
  order_id: number;
  round_id: number;
  round_no: number;
  menu_item_id: number | null;
  name: string;
  type: 'drink' | 'food' | 'retail';
  unit: string;
  unit_price: number;
  qty: number;
  line_total: number;
  notes: string;
  voided: boolean;
  void_reason: string;
  voided_by_name: string;
  approved_by_name: string;
};

export type OrderRoundRecord = {
  id: number;
  round_no: number;
  waiter_id: number | null;
  waiter_name: string;
  placed_by_id: number;
  placed_by_name: string;
  placed_at: string;
  items: OrderItemRecord[];
};

export type PaymentRecord = {
  id: number;
  order_id: number;
  method_id: number;
  method_name: string;
  method_type: string;
  amount: number;
  tendered: number;
  change: number;
  received_by_id: number;
  received_by_name: string;
  created_at: string;
  refunded: boolean;
};

export type OrderSummary = {
  id: number;
  number: string;
  kind: 'quick' | 'tab' | 'hold';
  status: 'open' | 'settled' | 'void' | 'refunded' | 'merged';
  lane_name: string;
  table_no: string;
  customer_name: string;
  waiter_id: number | null;
  waiter_name: string;
  cashier_id: number;
  cashier_name: string;
  opened_at: string;
  settled_at: string | null;
  subtotal: number;
  tax_total: number;
  discount_total: number;
  discount_reason: string;
  total: number;
  tax_lines: TaxLine[];
  item_count: number;
  round_count: number;
  payment_summary: string;
};

export type AuditLogEntry = {
  id: number;
  action: string;
  entity: string;
  entity_id: string;
  by_name: string;
  approved_by_name: string;
  details_json: string;
  created_at: string;
};

export type OrderDetail = {
  order: OrderSummary;
  rounds: OrderRoundRecord[];
  payments: PaymentRecord[];
  audit_entries: AuditLogEntry[];
};

export type Supplier = {
  id: number;
  name: string;
  phone: string;
  notes: string;
};

export type StockMovement = {
  id: number;
  menu_item_id: number;
  item_name: string;
  unit: string;
  qty_delta: number;
  kind: string;
  unit_cost: number;
  supplier_id: number | null;
  supplier_name: string;
  ref_order_id: number | null;
  ref_order_number: string;
  reason: string;
  by_id: number;
  by_name: string;
  created_at: string;
};

export type ShiftRecord = {
  id: number;
  lane_name: string;
  opened_by_id: number;
  opened_by_name: string;
  opened_at: string;
  opening_float: number;
  closed_by_id: number | null;
  closed_by_name: string;
  closed_at: string | null;
  counted_cash: number | null;
  expected_cash: number | null;
  notes: string;
};

export type CashDropRecord = {
  id: number;
  shift_id: number;
  kind: 'safe_drop' | 'payout';
  amount: number;
  reason: string;
  by_id: number;
  by_name: string;
  created_at: string;
};

export type NamedAmount = {
  name: string;
  amount: number;
  count: number;
};

export type ShiftReport = {
  report_type: string;
  shift: ShiftRecord;
  method_totals: NamedAmount[];
  cash_sales: number;
  total_safe_drops: number;
  total_payouts: number;
  expected_cash: number;
  counted_cash: number | null;
  cash_variance: number | null;
  total_sales: number;
  orders_count: number;
  open_tabs_count: number;
  voided_items_count: number;
  voided_items_value: number;
  discount_total: number;
  cash_drops: CashDropRecord[];
};

export type PrintJobInfo = {
  id: number;
  kind: string;
  status: string;
  attempts: number;
  error: string;
  created_at: string;
};

export type WindowsPrinterInfo = {
  name: string;
  port: string;
  is_default: boolean;
};

export type SalesReportItemRow = {
  item_name: string;
  category_name: string;
  item_type: 'drink' | 'food' | 'retail';
  unit_price: number;
  units_sold: number;
  gross: number;
  discounts: number;
  net: number;
};

export type SalesReport = {
  date_from: string;
  date_to: string;
  drinks: SalesReportItemRow[];
  food: SalesReportItemRow[];
  retail: SalesReportItemRow[];
  drinks_subtotal: number;
  food_subtotal: number;
  retail_subtotal: number;
  discount_total: number;
  tax_total: number;
  grand_total: number;
  orders_count: number;
  by_payment_method: NamedAmount[];
  by_waiter: NamedAmount[];
  by_lane: NamedAmount[];
};

export type AnalysisReport = {
  date_from: string;
  date_to: string;
  total_revenue: number;
  drink_revenue: number;
  food_revenue: number;
  orders_count: number;
  avg_bill: number;
  top_drinks: NamedAmount[];
  top_food: NamedAmount[];
  revenue_by_hour: NamedAmount[];
  inventory_value_cost: number;
  inventory_value_retail: number;
  inventory_consumed_qty: number;
  inventory_consumed_cost: number;
  drink_gross_margin_bp: number;
  voids_count: number;
  voids_value: number;
  discounts_total: number;
};

export type StockReconciliationRow = {
  menu_item_id: number;
  item_name: string;
  category_name: string;
  item_type: 'drink' | 'food' | 'retail';
  unit: string;
  unit_cost: number;
  unit_price: number;
  opening_qty: number;
  restocked_qty: number;
  sold_qty: number;
  adjusted_qty: number;
  expected_closing_qty: number;
  actual_closing_qty: number;
  variance_qty: number;
  has_physical_count: boolean;
  sold_retail_value: number;
  actual_sales_net: number;
  variance_cost_value: number;
  variance_retail_value: number;
  closing_cost_value: number;
};

export type StockReconciliationReport = {
  date_from: string;
  date_to: string;
  scope: 'drink' | 'all';
  rows: StockReconciliationRow[];
  items_count: number;
  counted_items_count: number;
  shortage_items_count: number;
  total_opening_qty: number;
  total_restocked_qty: number;
  total_sold_qty: number;
  total_expected_closing_qty: number;
  total_actual_closing_qty: number;
  total_variance_qty: number;
  total_sold_retail_value: number;
  total_actual_sales_net: number;
  total_variance_cost_value: number;
  total_variance_retail_value: number;
  total_closing_cost_value: number;
};

export type BackupFileInfo = {
  filename: string;
  path: string;
  size_bytes: number;
  created_at: string;
};

export type LicenseStatus = {
  status: 'active' | 'grace' | 'trial' | 'unlicensed' | 'trial_expired' | 'expired' | 'invalid';
  read_only: boolean;
  machine_id: string;
  trial_available: boolean;
  serial: string | null;
  license_type: string | null;
  customer_name: string | null;
  edition: string | null;
  issued_at: string | null;
  expires_at: string | null;
  activated_at: string | null;
  days_remaining: number | null;
  message: string;
};

export type AppBootstrap = {
  setup_completed: boolean;
  license: LicenseStatus;
  settings: Record<string, string>;
  staff: StaffUser[];
  roles: RoleWithPerms[];
  payment_methods: PaymentMethod[];
  taxes: TaxRule[];
  categories: Category[];
  menu_items: MenuItem[];
  active_shift: ShiftRecord | null;
  failed_print_jobs: PrintJobInfo[];
};

export type NavPage =
  | 'checkout'
  | 'pos'
  | 'tabs'
  | 'history'
  | 'inventory'
  | 'finance'
  | 'settings';
