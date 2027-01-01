use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StaffUser {
    pub id: i64,
    pub name: String,
    pub role_id: i64,
    pub role_name: String,
    pub can_login: bool,
    pub active: bool,
    pub permissions: Vec<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoleWithPerms {
    pub id: i64,
    pub name: String,
    pub permissions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaymentMethod {
    pub id: i64,
    pub name: String,
    pub r#type: String,
    pub active: bool,
    pub sort: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaxRule {
    pub id: i64,
    pub name: String,
    pub rate_bp: i64,
    pub inclusive: bool,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaxLine {
    pub name: String,
    pub rate_bp: i64,
    pub inclusive: bool,
    pub amount: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Category {
    pub id: i64,
    pub name: String,
    pub r#type: String,
    pub sort: i64,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ItemBarcode {
    pub id: i64,
    pub menu_item_id: i64,
    pub barcode: String,
    pub pack_qty: f64,
    pub pack_price: Option<i64>,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MenuItem {
    pub id: i64,
    pub category_id: Option<i64>,
    pub category_name: String,
    pub r#type: String,
    pub name: String,
    pub sku: String,
    pub plu: String,
    pub sold_by: String, // "unit" | "weight"
    pub unit: String,
    pub price: i64,
    pub cost: i64,
    pub track_stock: bool,
    pub stock_qty: f64,
    pub low_stock_at: f64,
    pub available: bool,
    pub sort: i64,
    pub barcodes: Vec<ItemBarcode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrderItemRecord {
    pub id: i64,
    pub order_id: i64,
    pub round_id: i64,
    pub round_no: i64,
    pub menu_item_id: Option<i64>,
    pub name: String,
    pub r#type: String,
    pub unit: String,
    pub unit_price: i64,
    pub qty: f64,
    pub line_total: i64,
    pub notes: String,
    pub voided: bool,
    pub void_reason: String,
    pub voided_by_name: String,
    pub approved_by_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrderRoundRecord {
    pub id: i64,
    pub round_no: i64,
    pub waiter_id: Option<i64>,
    pub waiter_name: String,
    pub placed_by_id: i64,
    pub placed_by_name: String,
    pub placed_at: String,
    pub items: Vec<OrderItemRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaymentRecord {
    pub id: i64,
    pub order_id: i64,
    pub method_id: i64,
    pub method_name: String,
    pub method_type: String,
    pub amount: i64,
    pub tendered: i64,
    pub change: i64,
    pub received_by_id: i64,
    pub received_by_name: String,
    pub created_at: String,
    pub refunded: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrderSummary {
    pub id: i64,
    pub number: String,
    pub kind: String,
    pub status: String,
    pub lane_name: String,
    pub table_no: String,
    pub customer_name: String,
    pub waiter_id: Option<i64>,
    pub waiter_name: String,
    pub cashier_id: i64,
    pub cashier_name: String,
    pub opened_at: String,
    pub settled_at: Option<String>,
    pub subtotal: i64,
    pub tax_total: i64,
    pub discount_total: i64,
    pub discount_reason: String,
    pub total: i64,
    pub tax_lines: Vec<TaxLine>,
    pub item_count: i64,
    pub round_count: i64,
    pub payment_summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrderDetail {
    pub order: OrderSummary,
    pub rounds: Vec<OrderRoundRecord>,
    pub payments: Vec<PaymentRecord>,
    pub audit_entries: Vec<AuditLogEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Supplier {
    pub id: i64,
    pub name: String,
    pub phone: String,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockMovement {
    pub id: i64,
    pub menu_item_id: i64,
    pub item_name: String,
    pub unit: String,
    pub qty_delta: f64,
    pub kind: String,
    pub unit_cost: i64,
    pub supplier_id: Option<i64>,
    pub supplier_name: String,
    pub ref_order_id: Option<i64>,
    pub ref_order_number: String,
    pub reason: String,
    pub by_id: i64,
    pub by_name: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShiftRecord {
    pub id: i64,
    pub lane_name: String,
    pub opened_by_id: i64,
    pub opened_by_name: String,
    pub opened_at: String,
    pub opening_float: i64,
    pub closed_by_id: Option<i64>,
    pub closed_by_name: String,
    pub closed_at: Option<String>,
    pub counted_cash: Option<i64>,
    pub expected_cash: Option<i64>,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CashDropRecord {
    pub id: i64,
    pub shift_id: i64,
    pub kind: String,
    pub amount: i64,
    pub reason: String,
    pub by_id: i64,
    pub by_name: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShiftReport {
    pub report_type: String,
    pub shift: ShiftRecord,
    pub method_totals: Vec<NamedAmount>,
    pub cash_sales: i64,
    pub total_safe_drops: i64,
    pub total_payouts: i64,
    pub expected_cash: i64,
    pub counted_cash: Option<i64>,
    pub cash_variance: Option<i64>,
    pub total_sales: i64,
    pub orders_count: i64,
    pub open_tabs_count: i64,
    pub voided_items_count: i64,
    pub voided_items_value: i64,
    pub discount_total: i64,
    pub cash_drops: Vec<CashDropRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NamedAmount {
    pub name: String,
    pub amount: i64,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrintJobInfo {
    pub id: i64,
    pub kind: String,
    pub status: String,
    pub attempts: i64,
    pub error: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditLogEntry {
    pub id: i64,
    pub action: String,
    pub entity: String,
    pub entity_id: String,
    pub by_name: String,
    pub approved_by_name: String,
    pub details_json: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowsPrinterInfo {
    pub name: String,
    pub port: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SalesReportItemRow {
    pub item_name: String,
    pub category_name: String,
    pub item_type: String,
    pub unit_price: i64,
    pub units_sold: f64,
    pub gross: i64,
    pub discounts: i64,
    pub net: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SalesReport {
    pub date_from: String,
    pub date_to: String,
    pub drinks: Vec<SalesReportItemRow>,
    pub food: Vec<SalesReportItemRow>,
    pub retail: Vec<SalesReportItemRow>,
    pub drinks_subtotal: i64,
    pub food_subtotal: i64,
    pub retail_subtotal: i64,
    pub discount_total: i64,
    pub tax_total: i64,
    pub grand_total: i64,
    pub orders_count: i64,
    pub by_payment_method: Vec<NamedAmount>,
    pub by_waiter: Vec<NamedAmount>,
    pub by_lane: Vec<NamedAmount>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnalysisReport {
    pub date_from: String,
    pub date_to: String,
    pub total_revenue: i64,
    pub drink_revenue: i64,
    pub food_revenue: i64,
    pub orders_count: i64,
    pub avg_bill: i64,
    pub top_drinks: Vec<NamedAmount>,
    pub top_food: Vec<NamedAmount>,
    pub revenue_by_hour: Vec<NamedAmount>,
    pub inventory_value_cost: i64,
    pub inventory_value_retail: i64,
    pub inventory_consumed_qty: f64,
    pub inventory_consumed_cost: i64,
    pub drink_gross_margin_bp: i64,
    pub voids_count: i64,
    pub voids_value: i64,
    pub discounts_total: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockReconciliationRow {
    pub menu_item_id: i64,
    pub item_name: String,
    pub category_name: String,
    pub item_type: String,
    pub unit: String,
    pub unit_cost: i64,
    pub unit_price: i64,
    pub opening_qty: f64,
    pub restocked_qty: f64,
    pub sold_qty: f64,
    pub adjusted_qty: f64,
    pub expected_closing_qty: f64,
    pub actual_closing_qty: f64,
    pub variance_qty: f64,
    pub has_physical_count: bool,
    pub sold_retail_value: i64,
    pub actual_sales_net: i64,
    pub variance_cost_value: i64,
    pub variance_retail_value: i64,
    pub closing_cost_value: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockReconciliationReport {
    pub date_from: String,
    pub date_to: String,
    pub scope: String, // "drink" | "all"
    pub rows: Vec<StockReconciliationRow>,
    pub items_count: usize,
    pub counted_items_count: usize,
    pub shortage_items_count: usize,
    pub total_opening_qty: f64,
    pub total_restocked_qty: f64,
    pub total_sold_qty: f64,
    pub total_expected_closing_qty: f64,
    pub total_actual_closing_qty: f64,
    pub total_variance_qty: f64,
    pub total_sold_retail_value: i64,
    pub total_actual_sales_net: i64,
    pub total_variance_cost_value: i64,
    pub total_variance_retail_value: i64,
    pub total_closing_cost_value: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LicenseStatus {
    pub status: String, // "active" | "grace" | "trial" | "unlicensed" | "trial_expired" | "expired" | "invalid"
    pub read_only: bool,
    pub machine_id: String,
    pub trial_available: bool,
    pub serial: Option<String>,
    pub license_type: Option<String>,
    pub customer_name: Option<String>,
    pub edition: Option<String>,
    pub issued_at: Option<String>,
    pub expires_at: Option<String>,
    pub activated_at: Option<String>,
    pub days_remaining: Option<i64>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppBootstrap {
    pub setup_completed: bool,
    pub license: LicenseStatus,
    pub settings: std::collections::HashMap<String, String>,
    pub staff: Vec<StaffUser>,
    pub roles: Vec<RoleWithPerms>,
    pub payment_methods: Vec<PaymentMethod>,
    pub taxes: Vec<TaxRule>,
    pub categories: Vec<Category>,
    pub menu_items: Vec<MenuItem>,
    pub active_shift: Option<ShiftRecord>,
    pub failed_print_jobs: Vec<PrintJobInfo>,
}
