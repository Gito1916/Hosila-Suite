use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use tauri::State;

use crate::commands::auth::{
    load_active_shift_for_lane, require_perm, require_user, verify_approver_pin_conn, SessionState,
};
use crate::commands::orders::{
    calc_line_total, recalc_order_totals, validate_payments_exact, PaymentInput,
};
use crate::db::{get_setting, next_order_number, now_iso, write_audit, DbState};
use crate::error::{AppError, AppResult};
use crate::models::{
    AuditLogEntry, OrderDetail, OrderItemRecord, OrderRoundRecord, OrderSummary, PaymentRecord,
    StaffUser, TaxLine,
};
use crate::print::escpos::{
    build_escpos_docket, build_escpos_receipt, DocketItem, DocketPayload, ReceiptItem,
    ReceiptPayload, ReceiptStatus,
};
use crate::print::queue::{enqueue_print_job, PrintQueue};
use crate::print::{is_drawer_kick_enabled, is_full_cut, load_restaurant_profile};

fn load_order_summary_conn(conn: &Connection, order_id: i64) -> AppResult<OrderSummary> {
    let row = conn
        .query_row(
            "SELECT o.id, o.number, o.kind, o.status, o.lane_name, o.table_no, o.customer_name,
                    o.waiter_id, COALESCE(sw.name, ''), o.cashier_id, sc.name,
                    o.opened_at, o.settled_at, o.subtotal, o.tax_total, o.discount_total,
                    o.discount_reason, o.total, o.tax_json,
                    (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id AND oi.voided = 0),
                    (SELECT COUNT(*) FROM order_rounds r WHERE r.order_id = o.id)
             FROM orders o
             LEFT JOIN staff sw ON sw.id = o.waiter_id
             JOIN staff sc ON sc.id = o.cashier_id
             WHERE o.id = ?1",
            params![order_id],
            |r| {
                let tax_json: String = r.get(18)?;
                let tax_lines: Vec<TaxLine> = serde_json::from_str(&tax_json).unwrap_or_default();
                Ok(OrderSummary {
                    id: r.get(0)?,
                    number: r.get(1)?,
                    kind: r.get(2)?,
                    status: r.get(3)?,
                    lane_name: r.get(4)?,
                    table_no: r.get(5)?,
                    customer_name: r.get(6)?,
                    waiter_id: r.get(7)?,
                    waiter_name: r.get(8)?,
                    cashier_id: r.get(9)?,
                    cashier_name: r.get(10)?,
                    opened_at: r.get(11)?,
                    settled_at: r.get(12)?,
                    subtotal: r.get(13)?,
                    tax_total: r.get(14)?,
                    discount_total: r.get(15)?,
                    discount_reason: r.get(16)?,
                    total: r.get(17)?,
                    tax_lines,
                    item_count: r.get(19)?,
                    round_count: r.get(20)?,
                    payment_summary: String::new(),
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Order #{} not found.", order_id)))?;

    let mut p_stmt = conn.prepare(
        "SELECT pm.name FROM payments p JOIN payment_methods pm ON pm.id = p.method_id
         WHERE p.order_id = ?1 AND p.refunded = 0 ORDER BY p.id ASC",
    )?;
    let p_names: Vec<String> = p_stmt
        .query_map(params![order_id], |r| r.get(0))?
        .filter_map(|r| r.ok())
        .collect();

    let mut summary = row;
    summary.payment_summary = if p_names.is_empty() {
        String::new()
    } else if p_names.len() == 1 {
        p_names[0].clone()
    } else {
        format!("Split ({})", p_names.join(" + "))
    };
    Ok(summary)
}

pub fn load_order_detail_conn(conn: &Connection, order_id: i64) -> AppResult<OrderDetail> {
    let order = load_order_summary_conn(conn, order_id)?;

    let mut r_stmt = conn.prepare(
        "SELECT r.id, r.round_no, r.waiter_id, COALESCE(sw.name, ''), r.placed_by_id, sp.name, r.placed_at
         FROM order_rounds r
         LEFT JOIN staff sw ON sw.id = r.waiter_id
         JOIN staff sp ON sp.id = r.placed_by_id
         WHERE r.order_id = ?1
         ORDER BY r.round_no ASC, r.id ASC",
    )?;
    let mut rounds: Vec<OrderRoundRecord> = r_stmt
        .query_map(params![order_id], |r| {
            Ok(OrderRoundRecord {
                id: r.get(0)?,
                round_no: r.get(1)?,
                waiter_id: r.get(2)?,
                waiter_name: r.get(3)?,
                placed_by_id: r.get(4)?,
                placed_by_name: r.get(5)?,
                placed_at: r.get(6)?,
                items: Vec::new(),
            })
        })?
        .filter_map(|r| r.ok())
        .collect();

    let mut i_stmt = conn.prepare(
        "SELECT oi.id, oi.order_id, oi.round_id, r.round_no, oi.menu_item_id,
                oi.name, oi.type, oi.unit, oi.unit_price, oi.qty, oi.line_total, oi.notes,
                oi.voided, oi.void_reason, COALESCE(sv.name, ''), COALESCE(sa.name, '')
         FROM order_items oi
         JOIN order_rounds r ON r.id = oi.round_id
         LEFT JOIN staff sv ON sv.id = oi.voided_by_id
         LEFT JOIN staff sa ON sa.id = oi.approved_by_id
         WHERE oi.order_id = ?1
         ORDER BY r.round_no ASC, oi.id ASC",
    )?;
    let items: Vec<OrderItemRecord> = i_stmt
        .query_map(params![order_id], |r| {
            Ok(OrderItemRecord {
                id: r.get(0)?,
                order_id: r.get(1)?,
                round_id: r.get(2)?,
                round_no: r.get(3)?,
                menu_item_id: r.get(4)?,
                name: r.get(5)?,
                r#type: r.get(6)?,
                unit: r.get(7)?,
                unit_price: r.get(8)?,
                qty: r.get(9)?,
                line_total: r.get(10)?,
                notes: r.get(11)?,
                voided: r.get::<_, i64>(12)? != 0,
                void_reason: r.get(13)?,
                voided_by_name: r.get(14)?,
                approved_by_name: r.get(15)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();

    for it in items {
        if let Some(round) = rounds.iter_mut().find(|r| r.id == it.round_id) {
            round.items.push(it);
        }
    }

    let mut p_stmt = conn.prepare(
        "SELECT p.id, p.order_id, p.method_id, pm.name, pm.type, p.amount, p.tendered, p.change,
                p.received_by_id, s.name, p.created_at, p.refunded
         FROM payments p
         JOIN payment_methods pm ON pm.id = p.method_id
         JOIN staff s ON s.id = p.received_by_id
         WHERE p.order_id = ?1
         ORDER BY p.id ASC",
    )?;
    let payments: Vec<PaymentRecord> = p_stmt
        .query_map(params![order_id], |r| {
            Ok(PaymentRecord {
                id: r.get(0)?,
                order_id: r.get(1)?,
                method_id: r.get(2)?,
                method_name: r.get(3)?,
                method_type: r.get(4)?,
                amount: r.get(5)?,
                tendered: r.get(6)?,
                change: r.get(7)?,
                received_by_id: r.get(8)?,
                received_by_name: r.get(9)?,
                created_at: r.get(10)?,
                refunded: r.get::<_, i64>(11)? != 0,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();

    let mut a_stmt = conn.prepare(
        "SELECT a.id, a.action, a.entity, a.entity_id, COALESCE(s1.name, ''), COALESCE(s2.name, ''),
                a.details_json, a.created_at
         FROM audit_log a
         LEFT JOIN staff s1 ON s1.id = a.by_id
         LEFT JOIN staff s2 ON s2.id = a.approved_by_id
         WHERE a.entity = 'order' AND a.entity_id = ?1
         ORDER BY a.id DESC",
    )?;
    let audit_entries: Vec<AuditLogEntry> = a_stmt
        .query_map(params![order_id.to_string()], |r| {
            Ok(AuditLogEntry {
                id: r.get(0)?,
                action: r.get(1)?,
                entity: r.get(2)?,
                entity_id: r.get(3)?,
                by_name: r.get(4)?,
                approved_by_name: r.get(5)?,
                details_json: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();

    Ok(OrderDetail {
        order,
        rounds,
        payments,
        audit_entries,
    })
}

fn aggregate_receipt_items(detail: &OrderDetail) -> Vec<ReceiptItem> {
    let mut out = Vec::new();
    for r in &detail.rounds {
        for it in &r.items {
            if !it.voided {
                out.push(ReceiptItem {
                    name: it.name.clone(),
                    unit: it.unit.clone(),
                    qty: it.qty,
                    line_total: it.line_total,
                });
            }
        }
    }
    out
}

pub fn list_open_tabs_conn(conn: &Connection) -> AppResult<Vec<OrderSummary>> {
    let mut stmt = conn.prepare(
        "SELECT id FROM orders WHERE status = 'open' AND kind = 'tab' ORDER BY opened_at ASC",
    )?;
    let ids: Vec<i64> = stmt
        .query_map([], |r| r.get(0))?
        .filter_map(|r| r.ok())
        .collect();
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        out.push(load_order_summary_conn(conn, id)?);
    }
    Ok(out)
}

#[tauri::command]
pub fn list_open_tabs(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Vec<OrderSummary>> {
    let conn = db.lock_conn()?;
    let _user = require_user(&conn, &session)?;
    list_open_tabs_conn(&conn)
}

pub fn list_held_orders_conn(conn: &Connection) -> AppResult<Vec<OrderSummary>> {
    let mut stmt = conn.prepare(
        "SELECT id FROM orders WHERE status = 'open' AND kind = 'hold' ORDER BY opened_at DESC",
    )?;
    let ids: Vec<i64> = stmt
        .query_map([], |r| r.get(0))?
        .filter_map(|r| r.ok())
        .collect();
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        out.push(load_order_summary_conn(conn, id)?);
    }
    Ok(out)
}

#[tauri::command]
pub fn list_held_orders(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Vec<OrderSummary>> {
    let conn = db.lock_conn()?;
    let _user = require_user(&conn, &session)?;
    list_held_orders_conn(&conn)
}

/// Recalls a parked ('hold') retail basket back into the cashier's cart and marks it 'merged' so it won't linger.
pub fn recall_held_order_conn(conn: &Connection, order_id: i64) -> AppResult<OrderDetail> {
    let (status, kind): (String, String) = conn
        .query_row(
            "SELECT status, kind FROM orders WHERE id = ?1",
            params![order_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("Held sale not found.".into()))?;
    if status != "open" || kind != "hold" {
        return Err(AppError::Conflict("This held sale was already recalled or closed.".into()));
    }
    let detail = load_order_detail_conn(conn, order_id)?;
    conn.execute(
        "UPDATE orders SET status = 'merged' WHERE id = ?1",
        params![order_id],
    )?;
    Ok(detail)
}

#[tauri::command]
pub fn recall_held_order(
    order_id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<OrderDetail> {
    let conn = db.lock_conn()?;
    let _user = require_user(&conn, &session)?;
    recall_held_order_conn(&conn, order_id)
}

pub fn discard_held_order_conn(conn: &Connection, order_id: i64) -> AppResult<()> {
    conn.execute(
        "UPDATE orders SET status = 'merged' WHERE id = ?1 AND kind = 'hold' AND status = 'open'",
        params![order_id],
    )?;
    Ok(())
}

#[tauri::command]
pub fn discard_held_order(
    order_id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    let _user = require_user(&conn, &session)?;
    discard_held_order_conn(&conn, order_id)
}

#[derive(Deserialize)]
pub struct HistoryFilter {
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub search: Option<String>,
    pub waiter_id: Option<i64>,
    pub method_id: Option<i64>,
}

pub fn list_order_history_conn(conn: &Connection, filter: &HistoryFilter) -> AppResult<Vec<OrderSummary>> {
    let dfrom = filter
        .date_from
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| format!("{}T00:00:00", s.trim()))
        .unwrap_or_else(|| "2000-01-01T00:00:00".into());
    let dto = filter
        .date_to
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| format!("{}T23:59:59", s.trim()))
        .unwrap_or_else(|| "2999-12-31T23:59:59".into());
    let search_pat = format!(
        "%{}%",
        filter.search.as_deref().unwrap_or("").trim().to_lowercase()
    );

    // M7: Exclude 'merged' source tabs and parked 'hold' baskets from Order History
    let mut stmt = conn.prepare(
        "SELECT o.id FROM orders o
         WHERE o.status IN ('settled', 'refunded', 'void')
           AND COALESCE(o.settled_at, o.opened_at) >= ?1
           AND COALESCE(o.settled_at, o.opened_at) <= ?2
           AND (?3 = '%%' OR LOWER(o.number) LIKE ?3 OR LOWER(o.table_no) LIKE ?3 OR LOWER(o.customer_name) LIKE ?3 OR LOWER(o.lane_name) LIKE ?3)
           AND (?4 IS NULL OR o.waiter_id = ?4)
           AND (?5 IS NULL OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.method_id = ?5))
         ORDER BY COALESCE(o.settled_at, o.opened_at) DESC
         LIMIT 500",
    )?;
    let ids: Vec<i64> = stmt
        .query_map(
            params![dfrom, dto, search_pat, filter.waiter_id, filter.method_id],
            |r| r.get(0),
        )?
        .filter_map(|r| r.ok())
        .collect();

    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        out.push(load_order_summary_conn(conn, id)?);
    }
    Ok(out)
}

#[tauri::command]
pub fn list_order_history(
    filter: HistoryFilter,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Vec<OrderSummary>> {
    let conn = db.lock_conn()?;
    let _user = require_user(&conn, &session)?;
    list_order_history_conn(&conn, &filter)
}

#[tauri::command]
pub fn get_order_detail(
    order_id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<OrderDetail> {
    let conn = db.lock_conn()?;
    let _user = require_user(&conn, &session)?;
    load_order_detail_conn(&conn, order_id)
}

pub fn print_tab_bill_conn(conn: &Connection, user: &StaffUser, order_id: i64) -> AppResult<()> {
    let detail = load_order_detail_conn(conn, order_id)?;
    let restaurant = load_restaurant_profile(conn);
    let full_cut = is_full_cut(conn);

    let status = if detail.order.status == "open" {
        ReceiptStatus::Unsettled
    } else {
        ReceiptStatus::PaidReprint
    };

    let bytes = build_escpos_receipt(&ReceiptPayload {
        restaurant,
        order_number: detail.order.number.clone(),
        table_no: detail.order.table_no.clone(),
        customer_name: detail.order.customer_name.clone(),
        order_type: if detail.order.kind == "quick" { "Quick Sale".into() } else { "Dine In".into() },
        waiter_name: detail.order.waiter_name.clone(),
        cashier_name: user.name.clone(),
        created_at: detail.order.opened_at.clone(),
        items: aggregate_receipt_items(&detail),
        subtotal: detail.order.subtotal,
        discount_total: detail.order.discount_total,
        tax_lines: detail.order.tax_lines.clone(),
        total: detail.order.total,
        status,
        payments: detail.payments.clone(),
        full_cut,
        kick_drawer: false,
    });
    enqueue_print_job(conn, &format!("Bill {}", detail.order.number), &bytes)?;
    Ok(())
}

#[tauri::command]
pub fn print_tab_bill(
    order_id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    let user = require_perm(&conn, &session, "print_bill")?;
    print_tab_bill_conn(&conn, &user, order_id)?;
    print_queue.notify();
    Ok(())
}

pub fn reprint_receipt_conn(conn: &Connection, user: &StaffUser, order_id: i64) -> AppResult<()> {
    let detail = load_order_detail_conn(conn, order_id)?;
    let restaurant = load_restaurant_profile(conn);
    let full_cut = is_full_cut(conn);

    let status = if detail.order.status == "open" {
        ReceiptStatus::Unsettled
    } else {
        ReceiptStatus::PaidReprint
    };

    let bytes = build_escpos_receipt(&ReceiptPayload {
        restaurant,
        order_number: detail.order.number.clone(),
        table_no: detail.order.table_no.clone(),
        customer_name: detail.order.customer_name.clone(),
        order_type: if detail.order.kind == "quick" { "Quick Sale".into() } else { "Dine In".into() },
        waiter_name: detail.order.waiter_name.clone(),
        cashier_name: detail.order.cashier_name.clone(),
        created_at: detail.order.settled_at.clone().unwrap_or(detail.order.opened_at.clone()),
        items: aggregate_receipt_items(&detail),
        subtotal: detail.order.subtotal,
        discount_total: detail.order.discount_total,
        tax_lines: detail.order.tax_lines.clone(),
        total: detail.order.total,
        status,
        payments: detail.payments.clone(),
        full_cut,
        kick_drawer: false,
    });
    enqueue_print_job(conn, &format!("Receipt Reprint {}", detail.order.number), &bytes)?;
    write_audit(
        conn,
        "reprint",
        "order",
        &order_id.to_string(),
        Some(user.id),
        None,
        &serde_json::json!({ "order_number": detail.order.number, "kind": "receipt" }),
    )?;
    Ok(())
}

#[tauri::command]
pub fn reprint_receipt(
    order_id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    let user = require_perm(&conn, &session, "print_bill")?;
    reprint_receipt_conn(&conn, &user, order_id)?;
    print_queue.notify();
    Ok(())
}

#[tauri::command]
pub fn reprint_docket(
    order_id: i64,
    round_id: Option<i64>,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    let user = require_perm(&conn, &session, "print_bill")?;
    let detail = load_order_detail_conn(&conn, order_id)?;
    let full_cut = is_full_cut(&conn);

    let target_round = if let Some(rid) = round_id {
        detail.rounds.iter().find(|r| r.id == rid)
    } else {
        detail.rounds.last()
    }
    .ok_or_else(|| AppError::NotFound("Order round not found.".into()))?;

    let items: Vec<DocketItem> = target_round
        .items
        .iter()
        .filter(|i| !i.voided)
        .map(|i| DocketItem {
            name: i.name.clone(),
            unit: i.unit.clone(),
            qty: i.qty,
            line_total: i.line_total,
            notes: i.notes.clone(),
        })
        .collect();
    if items.is_empty() {
        return Err(AppError::Validation("Selected round has no active items.".into()));
    }

    let bytes = build_escpos_docket(&DocketPayload {
        order_number: detail.order.number.clone(),
        round_no: target_round.round_no,
        is_additional_round: target_round.round_no > 1,
        table_no: detail.order.table_no.clone(),
        customer_name: detail.order.customer_name.clone(),
        order_type: if detail.order.kind == "quick" { "Quick Sale".into() } else { "Dine In".into() },
        waiter_name: target_round.waiter_name.clone(),
        cashier_name: user.name.clone(),
        placed_at: target_round.placed_at.clone(),
        items,
        full_cut,
    });
    enqueue_print_job(
        &conn,
        &format!("Docket Reprint {} R{}", detail.order.number, target_round.round_no),
        &bytes,
    )?;
    write_audit(
        &conn,
        "reprint",
        "order",
        &order_id.to_string(),
        Some(user.id),
        None,
        &serde_json::json!({ "order_number": detail.order.number, "kind": "docket", "round_no": target_round.round_no }),
    )?;
    print_queue.notify();
    Ok(())
}

#[derive(Deserialize)]
pub struct SettleTabInput {
    pub order_id: i64,
    pub payments: Vec<PaymentInput>,
    pub discount_total: Option<i64>,
    pub discount_reason: Option<String>,
    pub approver_pin: Option<String>,
    pub lane_name: Option<String>,
}

pub fn settle_tab_conn(
    conn: &mut Connection,
    cashier: &StaffUser,
    input: &SettleTabInput,
    session: Option<&SessionState>,
) -> AppResult<OrderDetail> {
    let status: String = conn
        .query_row("SELECT status FROM orders WHERE id = ?1", params![input.order_id], |r| r.get(0))
        .optional()?
        .ok_or_else(|| AppError::NotFound("Tab not found.".into()))?;
    if status != "open" {
        return Err(AppError::Conflict("Tab is already settled or closed.".into()));
    }

    let existing_discount: i64 = conn.query_row(
        "SELECT discount_total FROM orders WHERE id = ?1",
        params![input.order_id],
        |r| r.get(0),
    )?;
    let new_discount = input.discount_total.unwrap_or(existing_discount).max(0);
    let mut discount_approver_id: Option<i64> = None;
    if new_discount != existing_discount && new_discount > 0 {
        let can_discount = cashier.role_name == "Owner"
            || cashier.permissions.iter().any(|p| p == "discount");
        if !can_discount {
            let pin = input.approver_pin.as_deref().unwrap_or("");
            let approver = verify_approver_pin_conn(conn, pin, "discount", Some(cashier.id), session)?;
            discount_approver_id = Some(approver.id);
        }
    }

    let restaurant = load_restaurant_profile(conn);
    let full_cut = is_full_cut(conn);
    let drawer_kick_setting = is_drawer_kick_enabled(conn);
    let now = now_iso();

    let tx = conn.transaction()?;
    if new_discount != existing_discount {
        let reason = input.discount_reason.as_deref().unwrap_or("").trim();
        tx.execute(
            "UPDATE orders SET discount_total = ?1, discount_reason = ?2 WHERE id = ?3",
            params![new_discount, reason, input.order_id],
        )?;
        recalc_order_totals(&tx, input.order_id)?;
        write_audit(
            &tx,
            "discount",
            "order",
            &input.order_id.to_string(),
            Some(cashier.id),
            discount_approver_id,
            &serde_json::json!({ "discount_total": new_discount, "reason": reason }),
        )?;
    }

    let total: i64 = tx.query_row("SELECT total FROM orders WHERE id = ?1", params![input.order_id], |r| r.get(0))?;
    // H3: Strictly validate exact payment reconciliation
    let validated = validate_payments_exact(&tx, &input.payments, total)?;

    let lane = input
        .lane_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            let s = get_setting(&tx, "lane_name");
            if s.trim().is_empty() { "Main Till".into() } else { s }
        });
    let active_shift_id: Option<i64> = load_active_shift_for_lane(&tx, &lane)?.map(|s| s.id);

    let mut has_cash = false;
    for vp in &validated {
        if vp.method_type == "cash" {
            has_cash = true;
        }
        tx.execute(
            "INSERT INTO payments(order_id, method_id, amount, tendered, change, received_by_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![input.order_id, vp.method_id, vp.amount, vp.tendered, vp.change, cashier.id, now],
        )?;
    }

    // Bind settled tab to the currently active shift (if open) so settlement cash appears in the active shift
    tx.execute(
        "UPDATE orders SET status = 'settled', settled_at = ?1, cashier_id = ?2, shift_id = COALESCE(?3, shift_id)
         WHERE id = ?4",
        params![now, cashier.id, active_shift_id, input.order_id],
    )?;

    let detail = load_order_detail_conn(&tx, input.order_id)?;
    let receipt_bytes = build_escpos_receipt(&ReceiptPayload {
        restaurant,
        order_number: detail.order.number.clone(),
        table_no: detail.order.table_no.clone(),
        customer_name: detail.order.customer_name.clone(),
        order_type: "Dine In".into(),
        waiter_name: detail.order.waiter_name.clone(),
        cashier_name: cashier.name.clone(),
        created_at: now,
        items: aggregate_receipt_items(&detail),
        subtotal: detail.order.subtotal,
        discount_total: detail.order.discount_total,
        tax_lines: detail.order.tax_lines.clone(),
        total: detail.order.total,
        status: ReceiptStatus::Paid,
        payments: detail.payments.clone(),
        full_cut,
        kick_drawer: drawer_kick_setting && has_cash,
    });
    enqueue_print_job(&tx, &format!("Receipt {}", detail.order.number), &receipt_bytes)?;
    tx.commit()?;

    load_order_detail_conn(conn, input.order_id)
}

#[tauri::command]
pub fn settle_tab(
    input: SettleTabInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<OrderDetail> {
    let mut conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let cashier = require_perm(&conn, &session, "settle")?;
    let detail = settle_tab_conn(&mut conn, &cashier, &input, Some(&session))?;
    print_queue.notify();
    Ok(detail)
}

#[derive(Deserialize)]
pub struct TransferTabInput {
    pub order_id: i64,
    pub table_no: Option<String>,
    pub customer_name: Option<String>,
    pub waiter_id: Option<i64>,
}

pub fn transfer_tab_conn(conn: &Connection, actor_id: i64, input: &TransferTabInput) -> AppResult<OrderDetail> {
    let (status, old_table, old_cust, old_waiter): (String, String, String, Option<i64>) = conn
        .query_row(
            "SELECT status, table_no, customer_name, waiter_id FROM orders WHERE id = ?1",
            params![input.order_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("Tab not found.".into()))?;
    if status != "open" {
        return Err(AppError::Conflict("Only open tabs can be transferred.".into()));
    }

    let new_table = input.table_no.as_deref().map(str::trim).unwrap_or(&old_table).to_string();
    let new_cust = input.customer_name.as_deref().map(str::trim).unwrap_or(&old_cust).to_string();
    let new_waiter = input.waiter_id.or(old_waiter);
    if new_table.is_empty() && new_cust.is_empty() {
        return Err(AppError::Validation("Table number or customer name is required.".into()));
    }

    conn.execute(
        "UPDATE orders SET table_no = ?1, customer_name = ?2, waiter_id = ?3 WHERE id = ?4",
        params![new_table, new_cust, new_waiter, input.order_id],
    )?;
    write_audit(
        conn,
        "tab_transfer",
        "order",
        &input.order_id.to_string(),
        Some(actor_id),
        None,
        &serde_json::json!({
            "from_table": old_table, "to_table": new_table,
            "from_customer": old_cust, "to_customer": new_cust,
            "from_waiter": old_waiter, "to_waiter": new_waiter,
        }),
    )?;

    load_order_detail_conn(conn, input.order_id)
}

#[tauri::command]
pub fn transfer_tab(
    input: TransferTabInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<OrderDetail> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "tab_manage")?;
    transfer_tab_conn(&conn, user.id, &input)
}

pub fn merge_tabs_conn(
    conn: &mut Connection,
    actor_id: i64,
    target_order_id: i64,
    source_order_id: i64,
) -> AppResult<OrderDetail> {
    if target_order_id == source_order_id {
        return Err(AppError::Validation("Cannot merge a tab into itself.".into()));
    }

    let tx = conn.transaction()?;
    let target_status: String = tx
        .query_row("SELECT status FROM orders WHERE id = ?1", params![target_order_id], |r| r.get(0))
        .optional()?
        .ok_or_else(|| AppError::NotFound("Target tab not found.".into()))?;
    let (source_status, source_num): (String, String) = tx
        .query_row("SELECT status, number FROM orders WHERE id = ?1", params![source_order_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| AppError::NotFound("Source tab not found.".into()))?;
    if target_status != "open" || source_status != "open" {
        return Err(AppError::Conflict("Both tabs must be open to merge.".into()));
    }

    let max_round: i64 = tx.query_row(
        "SELECT COALESCE(MAX(round_no), 0) FROM order_rounds WHERE order_id = ?1",
        params![target_order_id],
        |r| r.get(0),
    )?;

    tx.execute(
        "UPDATE order_rounds SET order_id = ?1, round_no = round_no + ?2 WHERE order_id = ?3",
        params![target_order_id, max_round, source_order_id],
    )?;
    tx.execute(
        "UPDATE order_items SET order_id = ?1 WHERE order_id = ?2",
        params![target_order_id, source_order_id],
    )?;
    // M7: Use 'merged' status instead of 'void' so merged source tabs stay out of Order History
    tx.execute(
        "UPDATE orders SET status = 'merged', subtotal = 0, tax_total = 0, discount_total = 0, total = 0 WHERE id = ?1",
        params![source_order_id],
    )?;

    recalc_order_totals(&tx, target_order_id)?;
    write_audit(
        &tx,
        "tab_merge",
        "order",
        &target_order_id.to_string(),
        Some(actor_id),
        None,
        &serde_json::json!({ "merged_from_id": source_order_id, "merged_from_number": source_num }),
    )?;
    tx.commit()?;

    load_order_detail_conn(conn, target_order_id)
}

#[tauri::command]
pub fn merge_tabs(
    target_order_id: i64,
    source_order_id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<OrderDetail> {
    let mut conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "tab_manage")?;
    merge_tabs_conn(&mut conn, user.id, target_order_id, source_order_id)
}

#[derive(Deserialize)]
pub struct SplitItemSelection {
    pub order_item_id: i64,
    pub qty: f64,
}

#[derive(Deserialize)]
pub struct SplitTabInput {
    pub source_order_id: i64,
    pub selections: Vec<SplitItemSelection>,
    pub new_table_no: Option<String>,
    pub new_customer_name: Option<String>,
}

pub fn split_tab_conn(
    conn: &mut Connection,
    actor_id: i64,
    input: &SplitTabInput,
) -> AppResult<OrderDetail> {
    if input.selections.is_empty() {
        return Err(AppError::Validation("Select at least one item to split.".into()));
    }

    let tx = conn.transaction()?;
    let (status, src_table, src_cust, waiter_id, shift_id, lane_name): (String, String, String, Option<i64>, Option<i64>, String) = tx
        .query_row(
            "SELECT status, table_no, customer_name, waiter_id, shift_id, lane_name FROM orders WHERE id = ?1",
            params![input.source_order_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("Source tab not found.".into()))?;
    if status != "open" {
        return Err(AppError::Conflict("Only open tabs can be split.".into()));
    }

    let new_table = input
        .new_table_no
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            if src_table.is_empty() { String::new() } else { format!("{} (Split)", src_table) }
        });
    let new_cust = input
        .new_customer_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            if src_cust.is_empty() && new_table.is_empty() { "Split Guest".into() } else { src_cust.clone() }
        });

    let now = now_iso();
    let new_number = next_order_number(&tx)?;
    tx.execute(
        "INSERT INTO orders(number, kind, status, lane_name, table_no, customer_name, waiter_id, cashier_id, opened_at, shift_id)
         VALUES (?1, 'tab', 'open', ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![new_number, lane_name, new_table, new_cust, waiter_id, actor_id, now, shift_id],
    )?;
    let new_order_id = tx.last_insert_rowid();

    tx.execute(
        "INSERT INTO order_rounds(order_id, round_no, waiter_id, placed_by_id, placed_at)
         VALUES (?1, 1, ?2, ?3, ?4)",
        params![new_order_id, waiter_id, actor_id, now],
    )?;
    let new_round_id = tx.last_insert_rowid();

    for sel in &input.selections {
        if sel.qty <= 0.0 {
            continue;
        }
        let item = tx
            .query_row(
                "SELECT menu_item_id, name, type, unit, unit_price, unit_cost, qty, notes, voided
                 FROM order_items WHERE id = ?1 AND order_id = ?2",
                params![sel.order_item_id, input.source_order_id],
                |r| {
                    Ok((
                        r.get::<_, Option<i64>>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, f64>(6)?,
                        r.get::<_, String>(7)?,
                        r.get::<_, i64>(8)? != 0,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("Order item not found.".into()))?;
        if item.8 {
            continue;
        }
        let move_qty = sel.qty.min(item.6);
        let remain_qty = item.6 - move_qty;

        if remain_qty <= 1e-9 {
            tx.execute(
                "UPDATE order_items SET order_id = ?1, round_id = ?2 WHERE id = ?3",
                params![new_order_id, new_round_id, sel.order_item_id],
            )?;
        } else {
            let remain_total = calc_line_total(item.4, remain_qty);
            let move_total = calc_line_total(item.4, move_qty);
            tx.execute(
                "UPDATE order_items SET qty = ?1, line_total = ?2 WHERE id = ?3",
                params![remain_qty, remain_total, sel.order_item_id],
            )?;
            tx.execute(
                "INSERT INTO order_items(order_id, round_id, menu_item_id, name, type, unit, unit_price, unit_cost, qty, line_total, notes)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![new_order_id, new_round_id, item.0, item.1, item.2, item.3, item.4, item.5, move_qty, move_total, item.7],
            )?;
        }
    }

    recalc_order_totals(&tx, input.source_order_id)?;
    recalc_order_totals(&tx, new_order_id)?;

    // M6: If the source tab has zero remaining active items, close it cleanly as 'merged'
    let remaining_active: i64 = tx.query_row(
        "SELECT COUNT(*) FROM order_items WHERE order_id = ?1 AND voided = 0",
        params![input.source_order_id],
        |r| r.get(0),
    )?;
    if remaining_active == 0 {
        tx.execute(
            "UPDATE orders SET status = 'merged', subtotal = 0, tax_total = 0, discount_total = 0, total = 0 WHERE id = ?1",
            params![input.source_order_id],
        )?;
    }

    write_audit(
        &tx,
        "tab_split",
        "order",
        &input.source_order_id.to_string(),
        Some(actor_id),
        None,
        &serde_json::json!({ "new_order_id": new_order_id, "new_order_number": new_number }),
    )?;
    tx.commit()?;

    load_order_detail_conn(conn, new_order_id)
}

#[tauri::command]
pub fn split_tab(
    input: SplitTabInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<OrderDetail> {
    let mut conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "tab_manage")?;
    split_tab_conn(&mut conn, user.id, &input)
}

#[derive(Deserialize)]
pub struct VoidItemInput {
    pub order_id: i64,
    pub order_item_id: i64,
    pub reason: String,
    pub approver_pin: String,
}

pub fn void_order_item_conn(
    conn: &mut Connection,
    actor: &StaffUser,
    input: &VoidItemInput,
    session: Option<&SessionState>,
) -> AppResult<OrderDetail> {
    let reason = input.reason.trim();
    if reason.is_empty() {
        return Err(AppError::Validation("A reason is required to void an item.".into()));
    }
    let approver = verify_approver_pin_conn(conn, &input.approver_pin, "approve_void", Some(actor.id), session)?;

    let tx = conn.transaction()?;
    let status: String = tx
        .query_row("SELECT status FROM orders WHERE id = ?1", params![input.order_id], |r| r.get(0))
        .optional()?
        .ok_or_else(|| AppError::NotFound("Order not found.".into()))?;
    if status != "open" {
        return Err(AppError::Conflict("Items can only be voided on open tabs.".into()));
    }

    let (menu_item_id, item_name, qty, line_total, already_voided): (Option<i64>, String, f64, i64, bool) = tx
        .query_row(
            "SELECT menu_item_id, name, qty, line_total, voided FROM order_items WHERE id = ?1 AND order_id = ?2",
            params![input.order_item_id, input.order_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get::<_, i64>(4)? != 0)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("Order item not found.".into()))?;
    if already_voided {
        return Err(AppError::Conflict("Item is already voided.".into()));
    }

    tx.execute(
        "UPDATE order_items SET voided = 1, void_reason = ?1, voided_by_id = ?2, approved_by_id = ?3
         WHERE id = ?4",
        params![reason, actor.id, approver.id, input.order_item_id],
    )?;

    if let Some(mid) = menu_item_id {
        let track_row: Option<(bool, i64)> = tx
            .query_row(
                "SELECT track_stock, cost FROM menu_items WHERE id = ?1",
                params![mid],
                |r| Ok((r.get::<_, i64>(0)? != 0, r.get(1)?)),
            )
            .optional()?;
        if let Some((true, cost)) = track_row {
            tx.execute(
                "UPDATE menu_items SET stock_qty = stock_qty + ?1 WHERE id = ?2",
                params![qty, mid],
            )?;
            tx.execute(
                "INSERT INTO stock_movements(menu_item_id, qty_delta, kind, unit_cost, ref_order_id, reason, by_id, created_at)
                 VALUES (?1, ?2, 'void_return', ?3, ?4, ?5, ?6, ?7)",
                params![mid, qty, cost, input.order_id, format!("Void: {}", reason), actor.id, now_iso()],
            )?;
        }
    }

    recalc_order_totals(&tx, input.order_id)?;
    write_audit(
        &tx,
        "void_item",
        "order",
        &input.order_id.to_string(),
        Some(actor.id),
        Some(approver.id),
        &serde_json::json!({
            "order_item_id": input.order_item_id,
            "item_name": item_name,
            "qty": qty,
            "line_total": line_total,
            "reason": reason,
        }),
    )?;
    tx.commit()?;

    load_order_detail_conn(conn, input.order_id)
}

#[tauri::command]
pub fn void_order_item(
    input: VoidItemInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<OrderDetail> {
    let mut conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_user(&conn, &session)?;
    void_order_item_conn(&mut conn, &user, &input, Some(&session))
}

#[derive(Deserialize)]
pub struct RefundOrderInput {
    pub order_id: i64,
    pub reason: String,
    pub approver_pin: String,
}

pub fn refund_settled_order_conn(
    conn: &mut Connection,
    actor: &StaffUser,
    input: &RefundOrderInput,
    session: Option<&SessionState>,
) -> AppResult<OrderDetail> {
    let reason = input.reason.trim();
    if reason.is_empty() {
        return Err(AppError::Validation("A reason is required to refund/void a settled bill.".into()));
    }
    let approver = verify_approver_pin_conn(conn, &input.approver_pin, "approve_void", Some(actor.id), session)?;

    let tx = conn.transaction()?;
    let (status, order_number, total, order_shift_id): (String, String, i64, Option<i64>) = tx
        .query_row(
            "SELECT status, number, total, shift_id FROM orders WHERE id = ?1",
            params![input.order_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("Order not found.".into()))?;
    if status != "settled" {
        return Err(AppError::Conflict("Only settled bills can be refunded.".into()));
    }

    // M2: Check cash portion refunded so the active cash drawer stays accurate
    let cash_refunded: i64 = tx.query_row(
        "SELECT COALESCE(SUM(p.amount), 0)
         FROM payments p
         JOIN payment_methods pm ON pm.id = p.method_id
         WHERE p.order_id = ?1 AND p.refunded = 0 AND pm.type = 'cash'",
        params![input.order_id],
        |r| r.get(0),
    )?;
    let lane = {
        let s = get_setting(&tx, "lane_name");
        if s.trim().is_empty() { "Main Till".into() } else { s }
    };
    let active_shift_id: Option<i64> = load_active_shift_for_lane(&tx, &lane)?.map(|s| s.id);

    tx.execute(
        "UPDATE orders SET status = 'refunded' WHERE id = ?1",
        params![input.order_id],
    )?;
    tx.execute(
        "UPDATE payments SET refunded = 1 WHERE order_id = ?1",
        params![input.order_id],
    )?;

    let now = now_iso();
    // If cash was refunded for an order from an EARLIER (closed/other) shift, record a cash payout
    // against the current open shift so expected_cash reflects the cash handed out of the drawer.
    // (If the order belonged to the SAME open shift, marking payments refunded=1 already removes it from cash_sales.)
    if cash_refunded > 0 {
        if let Some(cur_shift) = active_shift_id {
            if order_shift_id != Some(cur_shift) {
                tx.execute(
                    "INSERT INTO cash_drops(shift_id, kind, amount, reason, by_id, created_at)
                     VALUES (?1, 'payout', ?2, ?3, ?4, ?5)",
                    params![
                        cur_shift,
                        cash_refunded,
                        format!("Cash refund {} ({})", order_number, reason),
                        actor.id,
                        now,
                    ],
                )?;
            }
        }
    }

    // Return drink stock for all non-voided items
    let mut stmt = tx.prepare(
        "SELECT oi.menu_item_id, oi.qty, m.track_stock, m.cost
         FROM order_items oi
         JOIN menu_items m ON m.id = oi.menu_item_id
         WHERE oi.order_id = ?1 AND oi.voided = 0",
    )?;
    let to_return: Vec<(i64, f64, bool, i64)> = stmt
        .query_map(params![input.order_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0, r.get(3)?))
        })?
        .filter_map(|r| r.ok())
        .collect();
    drop(stmt);

    for (mid, qty, track, cost) in to_return {
        if track {
            tx.execute(
                "UPDATE menu_items SET stock_qty = stock_qty + ?1 WHERE id = ?2",
                params![qty, mid],
            )?;
            tx.execute(
                "INSERT INTO stock_movements(menu_item_id, qty_delta, kind, unit_cost, ref_order_id, reason, by_id, created_at)
                 VALUES (?1, ?2, 'refund_return', ?3, ?4, ?5, ?6, ?7)",
                params![mid, qty, cost, input.order_id, format!("Refund: {}", reason), actor.id, now],
            )?;
        }
    }

    write_audit(
        &tx,
        "refund_bill",
        "order",
        &input.order_id.to_string(),
        Some(actor.id),
        Some(approver.id),
        &serde_json::json!({
            "order_number": order_number,
            "total": total,
            "cash_refunded": cash_refunded,
            "reason": reason,
        }),
    )?;
    tx.commit()?;

    load_order_detail_conn(conn, input.order_id)
}

#[tauri::command]
pub fn refund_settled_order(
    input: RefundOrderInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<OrderDetail> {
    let mut conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_user(&conn, &session)?;
    refund_settled_order_conn(&mut conn, &user, &input, Some(&session))
}
