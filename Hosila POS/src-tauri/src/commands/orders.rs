use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use tauri::State;

use crate::commands::auth::{
    load_active_shift_for_lane, require_perm, verify_approver_pin_conn, SessionState,
};
use crate::commands::tabs::load_order_detail_conn;
use crate::db::{get_setting, get_setting_bool, next_order_number, now_iso, write_audit, DbState};
use crate::error::{AppError, AppResult};
use crate::models::{OrderDetail, PaymentRecord, StaffUser, TaxLine, TaxRule};
use crate::print::escpos::{
    build_escpos_docket, build_escpos_receipt, DocketItem, DocketPayload, ReceiptItem,
    ReceiptPayload, ReceiptStatus,
};
use crate::print::queue::{enqueue_print_job, PrintQueue};
use crate::print::{is_drawer_kick_enabled, is_full_cut, load_restaurant_profile};

#[derive(Debug, Clone, Deserialize)]
pub struct OrderItemInput {
    pub menu_item_id: i64,
    pub qty: f64,
    pub notes: Option<String>,
    pub barcode_id: Option<i64>, // optional pack barcode id for authoritative pack pricing
}

#[derive(Debug, Clone, Deserialize)]
pub struct PaymentInput {
    pub method_id: i64,
    pub amount: i64,
    pub tendered: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct PlaceOrderInput {
    pub kind: String, // "quick" | "tab" | "hold"
    pub waiter_id: Option<i64>,
    pub lane_name: Option<String>,
    pub table_no: Option<String>,
    pub customer_name: Option<String>,
    pub items: Vec<OrderItemInput>,
    pub payments: Option<Vec<PaymentInput>>,
    pub discount_total: Option<i64>,
    pub discount_reason: Option<String>,
    pub approver_pin: Option<String>,
    pub skip_docket: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct AddRoundInput {
    pub order_id: i64,
    pub waiter_id: i64,
    pub items: Vec<OrderItemInput>,
}

/// Pure integer kobo tax calculation.
pub fn compute_taxes_for_rules(
    rules: &[TaxRule],
    subtotal: i64,
    discount_total: i64,
) -> (Vec<TaxLine>, i64, i64) {
    let taxable = (subtotal - discount_total).max(0);
    let mut lines = Vec::new();
    let mut exclusive_sum = 0i64;
    let mut inclusive_sum = 0i64;

    for r in rules.iter().filter(|t| t.active && t.rate_bp > 0) {
        let amt = if r.inclusive {
            let denom = 10_000i128 + r.rate_bp as i128;
            let num = (taxable as i128) * (r.rate_bp as i128) + (denom / 2);
            (num / denom) as i64
        } else {
            let num = (taxable as i128) * (r.rate_bp as i128) + 5_000i128;
            (num / 10_000i128) as i64
        };
        if r.inclusive {
            inclusive_sum += amt;
        } else {
            exclusive_sum += amt;
        }
        lines.push(TaxLine {
            name: r.name.clone(),
            rate_bp: r.rate_bp,
            inclusive: r.inclusive,
            amount: amt,
        });
    }

    let total = taxable + exclusive_sum;
    let tax_total = exclusive_sum + inclusive_sum;
    (lines, tax_total, total)
}

pub fn load_active_taxes(conn: &Connection) -> AppResult<Vec<TaxRule>> {
    let mut stmt = conn.prepare("SELECT id, name, rate_bp, inclusive, active FROM taxes WHERE active = 1 ORDER BY id ASC")?;
    let rows = stmt
        .query_map([], |r| {
            Ok(TaxRule {
                id: r.get(0)?,
                name: r.get(1)?,
                rate_bp: r.get(2)?,
                inclusive: r.get::<_, i64>(3)? != 0,
                active: r.get::<_, i64>(4)? != 0,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();
    Ok(rows)
}

pub fn recalc_order_totals(conn: &Connection, order_id: i64) -> AppResult<()> {
    let subtotal: i64 = conn.query_row(
        "SELECT COALESCE(SUM(line_total), 0) FROM order_items WHERE order_id = ?1 AND voided = 0",
        params![order_id],
        |r| r.get(0),
    )?;
    let discount_total: i64 = conn.query_row(
        "SELECT discount_total FROM orders WHERE id = ?1",
        params![order_id],
        |r| r.get(0),
    )?;
    let clamped_discount = discount_total.min(subtotal).max(0);
    let taxes = load_active_taxes(conn)?;
    let (tax_lines, tax_total, total) = compute_taxes_for_rules(&taxes, subtotal, clamped_discount);
    let tax_json = serde_json::to_string(&tax_lines)?;

    conn.execute(
        "UPDATE orders SET subtotal = ?1, discount_total = ?2, tax_total = ?3, total = ?4, tax_json = ?5 WHERE id = ?6",
        params![subtotal, clamped_discount, tax_total, total, tax_json, order_id],
    )?;
    Ok(())
}

pub fn calc_line_total(unit_price: i64, qty: f64) -> i64 {
    ((unit_price as f64) * qty).round() as i64
}

pub struct ValidatedPayment {
    pub method_id: i64,
    pub method_name: String,
    pub method_type: String,
    pub amount: i64,
    pub tendered: i64,
    pub change: i64,
}

/// H3: Strictly validate payment lines so revenue & Z-reports cannot be inflated.
/// - Sum of applied amounts must equal `total` exactly.
/// - Only `cash` tenders may have `tendered > amount` (difference = change).
/// - Non-cash methods must have `tendered == amount` (no overpayment).
pub fn validate_payments_exact(
    conn: &Connection,
    pay_inputs: &[PaymentInput],
    total: i64,
) -> AppResult<Vec<ValidatedPayment>> {
    if total == 0 {
        if pay_inputs.iter().any(|p| p.amount > 0) {
            return Err(AppError::Validation(
                "Complimentary / zero-total orders cannot have positive payments.".into(),
            ));
        }
        return Ok(Vec::new());
    }
    if pay_inputs.is_empty() {
        return Err(AppError::Validation("Select a payment method.".into()));
    }

    let mut validated = Vec::with_capacity(pay_inputs.len());
    let mut sum_amount: i64 = 0;

    for p in pay_inputs {
        if p.amount <= 0 {
            return Err(AppError::Validation("Each payment amount must be greater than zero.".into()));
        }
        let row: Option<(String, String, bool)> = conn
            .query_row(
                "SELECT name, type, active FROM payment_methods WHERE id = ?1",
                params![p.method_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0)),
            )
            .optional()?;
        let Some((mname, mtype, active)) = row else {
            return Err(AppError::Validation("Selected payment method was not found.".into()));
        };
        if !active {
            return Err(AppError::Validation(format!("Payment method '{}' is disabled.", mname)));
        }

        let tendered = p.tendered.unwrap_or(p.amount);
        if tendered < p.amount {
            return Err(AppError::Validation(format!(
                "Tendered amount for '{}' cannot be less than applied amount.",
                mname
            )));
        }
        if mtype != "cash" && tendered > p.amount {
            return Err(AppError::Validation(format!(
                "Overpayment / change is only allowed on cash tenders, not '{}'.",
                mname
            )));
        }
        let change = if mtype == "cash" {
            (tendered - p.amount).max(0)
        } else {
            0
        };
        sum_amount = sum_amount
            .checked_add(p.amount)
            .ok_or_else(|| AppError::Validation("Payment total overflow.".into()))?;
        validated.push(ValidatedPayment {
            method_id: p.method_id,
            method_name: mname,
            method_type: mtype,
            amount: p.amount,
            tendered,
            change,
        });
    }

    if sum_amount != total {
        return Err(AppError::Validation(format!(
            "Payment amounts ({:.2}) must equal the payable total ({:.2}) exactly.",
            sum_amount as f64 / 100.0,
            total as f64 / 100.0
        )));
    }

    Ok(validated)
}

fn validate_waiter(conn: &Connection, waiter_id: i64) -> AppResult<String> {
    let waiter = conn
        .query_row(
            "SELECT s.name, s.active FROM staff s WHERE s.id = ?1",
            params![waiter_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? != 0)),
        )
        .optional()?;
    let Some((name, active)) = waiter else {
        return Err(AppError::Validation("Selected waiter was not found.".into()));
    };
    if !active {
        return Err(AppError::Validation("Selected waiter is inactive.".into()));
    }
    Ok(name)
}

struct PreparedItem {
    menu_item_id: i64,
    name: String,
    item_type: String,
    unit: String,
    unit_price: i64,
    cost: i64,
    track_stock: bool,
    qty: f64,
    line_total: i64,
    notes: String,
}

fn prepare_items(conn: &Connection, inputs: &[OrderItemInput], allow_negative: bool) -> AppResult<Vec<PreparedItem>> {
    if inputs.is_empty() {
        return Err(AppError::Validation("Cart is empty.".into()));
    }

    let mut requested_by_item: std::collections::HashMap<i64, f64> = std::collections::HashMap::new();
    for inp in inputs {
        if inp.qty <= 0.0 || !inp.qty.is_finite() {
            return Err(AppError::Validation("Item quantity must be greater than zero.".into()));
        }
        *requested_by_item.entry(inp.menu_item_id).or_insert(0.0) += inp.qty;
    }

    let mut prepared = Vec::with_capacity(inputs.len());
    for inp in inputs {
        let row = conn
            .query_row(
                "SELECT name, type, unit, price, cost, track_stock, stock_qty, available, archived
                 FROM menu_items WHERE id = ?1",
                params![inp.menu_item_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, i64>(5)? != 0,
                        r.get::<_, f64>(6)?,
                        r.get::<_, i64>(7)? != 0,
                        r.get::<_, i64>(8)? != 0,
                    ))
                },
            )
            .optional()?;
        let Some((name, item_type, unit, unit_price, cost, track_stock, stock_qty, available, archived)) = row else {
            return Err(AppError::NotFound(format!("Menu item #{} not found.", inp.menu_item_id)));
        };
        if !available || archived {
            return Err(AppError::Validation(format!("'{}' is currently unavailable.", name)));
        }
        if track_stock && !allow_negative {
            let total_req = requested_by_item.get(&inp.menu_item_id).copied().unwrap_or(inp.qty);
            if stock_qty + 1e-9 < total_req {
                return Err(AppError::Conflict(format!(
                    "Insufficient stock for '{}': {} available, {} requested.",
                    name, stock_qty, total_req
                )));
            }
        }
        // Resolve authoritative unit price: check pack barcode override if provided
        let mut effective_unit_price = unit_price;
        if let Some(bid) = inp.barcode_id {
            if bid > 0 {
                let pack_row: Option<(f64, Option<i64>)> = conn
                    .query_row(
                        "SELECT pack_qty, pack_price FROM item_barcodes WHERE id = ?1 AND menu_item_id = ?2",
                        params![bid, inp.menu_item_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                if let Some((pq, Some(pp))) = pack_row {
                    if pq > 0.0 {
                        effective_unit_price = ((pp as f64) / pq).round() as i64;
                    }
                }
            }
        }
        let line_total = calc_line_total(effective_unit_price, inp.qty);
        prepared.push(PreparedItem {
            menu_item_id: inp.menu_item_id,
            name,
            item_type,
            unit,
            unit_price: effective_unit_price,
            cost,
            track_stock,
            qty: inp.qty,
            line_total,
            notes: inp.notes.as_deref().unwrap_or("").trim().to_string(),
        });
    }
    Ok(prepared)
}

fn deduct_drink_stock(
    conn: &Connection,
    items: &[PreparedItem],
    order_id: i64,
    by_id: i64,
    now: &str,
) -> AppResult<()> {
    for it in items {
        if it.track_stock {
            conn.execute(
                "UPDATE menu_items SET stock_qty = stock_qty - ?1 WHERE id = ?2",
                params![it.qty, it.menu_item_id],
            )?;
            conn.execute(
                "INSERT INTO stock_movements(menu_item_id, qty_delta, kind, unit_cost, ref_order_id, reason, by_id, created_at)
                 VALUES (?1, ?2, 'sale', ?3, ?4, 'POS sale', ?5, ?6)",
                params![it.menu_item_id, -it.qty, it.cost, order_id, by_id, now],
            )?;
        }
    }
    Ok(())
}

pub fn place_order_conn(
    conn: &mut Connection,
    cashier: &StaffUser,
    input: &PlaceOrderInput,
    session: Option<&SessionState>,
) -> AppResult<OrderDetail> {
    let kind = match input.kind.trim().to_lowercase().as_str() {
        "quick" => "quick",
        "tab" => "tab",
        "hold" => "hold",
        _ => return Err(AppError::Validation("Order kind must be 'quick', 'tab', or 'hold'.".into())),
    };

    if kind == "quick"
        && cashier.role_name != "Owner"
        && !cashier.permissions.iter().any(|p| p == "settle")
    {
        return Err(AppError::Forbidden("You do not have permission 'settle'.".into()));
    }

    let lane = input
        .lane_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            let s = get_setting(conn, "lane_name");
            if s.trim().is_empty() { "Main Till".into() } else { s }
        });

    let active_shift = load_active_shift_for_lane(conn, &lane)?;
    if kind != "hold" && get_setting_bool(conn, "require_shift") && active_shift.is_none() {
        return Err(AppError::Conflict(format!(
            "An open shift on '{}' is required before placing orders. Open a shift first.",
            lane
        )));
    }

    let table_no = input.table_no.as_deref().unwrap_or("").trim().to_string();
    let customer_name = input.customer_name.as_deref().unwrap_or("").trim().to_string();
    if kind == "tab" && table_no.is_empty() && customer_name.is_empty() {
        return Err(AppError::Validation(
            "Enter a table number or customer name to open a tab.".into(),
        ));
    }

    let bmode = get_setting(conn, "business_mode").trim().to_lowercase();
    let waiter_name = if let Some(wid) = input.waiter_id {
        validate_waiter(conn, wid)?
    } else if kind == "tab" || bmode == "restaurant" {
        return Err(AppError::Validation("Waiter selection is required.".into()));
    } else {
        String::new()
    };

    let allow_neg = kind == "hold" || get_setting_bool(conn, "allow_negative_stock");
    let prepared = prepare_items(conn, &input.items, allow_neg)?;

    let subtotal: i64 = prepared.iter().map(|i| i.line_total).sum();
    let discount_total = input.discount_total.unwrap_or(0).max(0).min(subtotal);
    let discount_reason = input.discount_reason.as_deref().unwrap_or("").trim().to_string();

    let mut discount_approver_id: Option<i64> = None;
    if discount_total > 0 {
        let can_discount = cashier.role_name == "Owner"
            || cashier.permissions.iter().any(|p| p == "discount");
        if !can_discount {
            let pin = input.approver_pin.as_deref().unwrap_or("");
            let approver = verify_approver_pin_conn(conn, pin, "discount", Some(cashier.id), session)?;
            discount_approver_id = Some(approver.id);
        }
    }

    let taxes = load_active_taxes(conn)?;
    let (tax_lines, tax_total, total) = compute_taxes_for_rules(&taxes, subtotal, discount_total);
    let tax_json = serde_json::to_string(&tax_lines)?;

    let validated_payments = if kind == "quick" {
        validate_payments_exact(conn, input.payments.as_deref().unwrap_or(&[]), total)?
    } else {
        Vec::new()
    };

    let restaurant = load_restaurant_profile(conn);
    let full_cut = is_full_cut(conn);
    let drawer_kick_setting = is_drawer_kick_enabled(conn);
    let now = now_iso();

    let tx = conn.transaction()?;
    let order_number = next_order_number(&tx)?;
    let status = if kind == "quick" { "settled" } else { "open" };
    let settled_at = if kind == "quick" { Some(now.clone()) } else { None };
    let shift_id = active_shift.as_ref().map(|s| s.id);

    tx.execute(
        "INSERT INTO orders(number, kind, status, lane_name, table_no, customer_name, waiter_id, cashier_id,
                            opened_at, settled_at, subtotal, tax_total, discount_total, discount_reason,
                            total, tax_json, shift_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        params![
            order_number,
            kind,
            status,
            lane,
            table_no,
            customer_name,
            input.waiter_id,
            cashier.id,
            now,
            settled_at,
            subtotal,
            tax_total,
            discount_total,
            discount_reason,
            total,
            tax_json,
            shift_id,
        ],
    )?;
    let order_id = tx.last_insert_rowid();

    tx.execute(
        "INSERT INTO order_rounds(order_id, round_no, waiter_id, placed_by_id, placed_at)
         VALUES (?1, 1, ?2, ?3, ?4)",
        params![order_id, input.waiter_id, cashier.id, now],
    )?;
    let round_id = tx.last_insert_rowid();

    for it in &prepared {
        tx.execute(
            "INSERT INTO order_items(order_id, round_id, menu_item_id, name, type, unit, unit_price, unit_cost, qty, line_total, notes)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                order_id,
                round_id,
                it.menu_item_id,
                it.name,
                it.item_type,
                it.unit,
                it.unit_price,
                it.cost,
                it.qty,
                it.line_total,
                it.notes,
            ],
        )?;
    }

    // Deduct stock on placement for quick sales & open tabs (parked 'hold' baskets deduct when recalled & paid)
    if kind != "hold" {
        deduct_drink_stock(&tx, &prepared, order_id, cashier.id, &now)?;
    }

    if discount_total > 0 {
        write_audit(
            &tx,
            "discount",
            "order",
            &order_id.to_string(),
            Some(cashier.id),
            discount_approver_id,
            &serde_json::json!({
                "order_number": order_number,
                "discount_total": discount_total,
                "reason": discount_reason,
            }),
        )?;
    }

    let mut payment_records = Vec::new();
    let mut has_cash_tender = false;
    if kind == "quick" {
        for vp in &validated_payments {
            if vp.method_type == "cash" {
                has_cash_tender = true;
            }
            tx.execute(
                "INSERT INTO payments(order_id, method_id, amount, tendered, change, received_by_id, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![order_id, vp.method_id, vp.amount, vp.tendered, vp.change, cashier.id, now],
            )?;
            let pid = tx.last_insert_rowid();
            payment_records.push(PaymentRecord {
                id: pid,
                order_id,
                method_id: vp.method_id,
                method_name: vp.method_name.clone(),
                method_type: vp.method_type.clone(),
                amount: vp.amount,
                tendered: vp.tendered,
                change: vp.change,
                received_by_id: cashier.id,
                received_by_name: cashier.name.clone(),
                created_at: now.clone(),
                refunded: false,
            });
        }
    }

    // Print docket for restaurant orders (skip for retail quick sales & parked holds)
    let should_print_docket = kind != "hold"
        && !input.skip_docket.unwrap_or(false)
        && (kind == "tab" || bmode != "retail");
    if should_print_docket {
        let docket_bytes = build_escpos_docket(&DocketPayload {
            order_number: order_number.clone(),
            round_no: 1,
            is_additional_round: false,
            table_no: table_no.clone(),
            customer_name: customer_name.clone(),
            order_type: if kind == "quick" { "Quick Sale".into() } else { "Dine In".into() },
            waiter_name: waiter_name.clone(),
            cashier_name: cashier.name.clone(),
            placed_at: now.clone(),
            items: prepared
                .iter()
                .map(|i| DocketItem {
                    name: i.name.clone(),
                    unit: i.unit.clone(),
                    qty: i.qty,
                    line_total: i.line_total,
                    notes: i.notes.clone(),
                })
                .collect(),
            full_cut,
        });
        enqueue_print_job(&tx, &format!("Docket {}", order_number), &docket_bytes)?;
    }

    if kind == "quick" {
        let receipt_bytes = build_escpos_receipt(&ReceiptPayload {
            restaurant,
            order_number: order_number.clone(),
            table_no,
            customer_name,
            order_type: if bmode == "retail" { "Retail".into() } else { "Quick Sale".into() },
            waiter_name,
            cashier_name: cashier.name.clone(),
            created_at: now,
            items: prepared
                .iter()
                .map(|i| ReceiptItem {
                    name: i.name.clone(),
                    unit: i.unit.clone(),
                    qty: i.qty,
                    line_total: i.line_total,
                })
                .collect(),
            subtotal,
            discount_total,
            tax_lines,
            total,
            status: ReceiptStatus::Paid,
            payments: payment_records,
            full_cut,
            kick_drawer: drawer_kick_setting && has_cash_tender,
        });
        enqueue_print_job(&tx, &format!("Receipt {}", order_number), &receipt_bytes)?;
    }

    tx.commit()?;
    load_order_detail_conn(conn, order_id)
}

#[tauri::command]
pub fn place_order(
    input: PlaceOrderInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<OrderDetail> {
    let mut conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let cashier = require_perm(&conn, &session, "sell")?;
    let detail = place_order_conn(&mut conn, &cashier, &input, Some(&session))?;
    print_queue.notify();
    Ok(detail)
}

pub fn add_round_to_tab_conn(
    conn: &mut Connection,
    cashier: &StaffUser,
    input: &AddRoundInput,
) -> AppResult<OrderDetail> {
    let tab_row = conn
        .query_row(
            "SELECT number, status, table_no, customer_name FROM orders WHERE id = ?1",
            params![input.order_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
        .optional()?;
    let Some((order_number, status, table_no, customer_name)) = tab_row else {
        return Err(AppError::NotFound("Open tab not found.".into()));
    };
    if status != "open" {
        return Err(AppError::Conflict("Only open tabs can receive new rounds.".into()));
    }

    let waiter_name = validate_waiter(conn, input.waiter_id)?;
    let allow_neg = get_setting_bool(conn, "allow_negative_stock");
    let prepared = prepare_items(conn, &input.items, allow_neg)?;
    let full_cut = is_full_cut(conn);
    let now = now_iso();

    let tx = conn.transaction()?;
    let next_round: i64 = tx.query_row(
        "SELECT COALESCE(MAX(round_no), 0) + 1 FROM order_rounds WHERE order_id = ?1",
        params![input.order_id],
        |r| r.get(0),
    )?;

    tx.execute(
        "INSERT INTO order_rounds(order_id, round_no, waiter_id, placed_by_id, placed_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![input.order_id, next_round, input.waiter_id, cashier.id, now],
    )?;
    let round_id = tx.last_insert_rowid();

    for it in &prepared {
        tx.execute(
            "INSERT INTO order_items(order_id, round_id, menu_item_id, name, type, unit, unit_price, unit_cost, qty, line_total, notes)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                input.order_id,
                round_id,
                it.menu_item_id,
                it.name,
                it.item_type,
                it.unit,
                it.unit_price,
                it.cost,
                it.qty,
                it.line_total,
                it.notes,
            ],
        )?;
    }

    deduct_drink_stock(&tx, &prepared, input.order_id, cashier.id, &now)?;
    recalc_order_totals(&tx, input.order_id)?;

    let docket_bytes = build_escpos_docket(&DocketPayload {
        order_number: order_number.clone(),
        round_no: next_round,
        is_additional_round: true,
        table_no,
        customer_name,
        order_type: "Dine In".into(),
        waiter_name,
        cashier_name: cashier.name.clone(),
        placed_at: now,
        items: prepared
            .iter()
            .map(|i| DocketItem {
                name: i.name.clone(),
                unit: i.unit.clone(),
                qty: i.qty,
                line_total: i.line_total,
                notes: i.notes.clone(),
            })
            .collect(),
        full_cut,
    });
    enqueue_print_job(
        &tx,
        &format!("Docket {} Round {}", order_number, next_round),
        &docket_bytes,
    )?;

    tx.commit()?;
    load_order_detail_conn(conn, input.order_id)
}

#[tauri::command]
pub fn add_round_to_tab(
    input: AddRoundInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<OrderDetail> {
    let mut conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let cashier = require_perm(&conn, &session, "sell")?;
    let detail = add_round_to_tab_conn(&mut conn, &cashier, &input)?;
    print_queue.notify();
    Ok(detail)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exclusive_and_inclusive_tax_integer_math() {
        let excl = vec![TaxRule {
            id: 1,
            name: "VAT 7.5%".into(),
            rate_bp: 750,
            inclusive: false,
            active: true,
        }];
        let (lines, tax_total, total) = compute_taxes_for_rules(&excl, 460_000, 0);
        assert_eq!(lines[0].amount, 34_500);
        assert_eq!(tax_total, 34_500);
        assert_eq!(total, 494_500);

        let incl = vec![TaxRule {
            id: 1,
            name: "VAT 7.5%".into(),
            rate_bp: 750,
            inclusive: true,
            active: true,
        }];
        let (lines2, tax_total2, total2) = compute_taxes_for_rules(&incl, 494_500, 0);
        assert_eq!(lines2[0].amount, 34_500);
        assert_eq!(tax_total2, 34_500);
        assert_eq!(total2, 494_500);
    }
}
