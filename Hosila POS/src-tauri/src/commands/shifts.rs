use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use tauri::State;

use crate::commands::auth::{load_active_shift_for_lane, require_perm, require_user, SessionState};
use crate::db::{get_setting, now_iso, write_audit, DbState};
use crate::error::{AppError, AppResult};
use crate::models::{CashDropRecord, NamedAmount, ShiftRecord, ShiftReport, StaffUser};
use crate::print::escpos::build_escpos_shift_report;
use crate::print::queue::{enqueue_print_job, PrintQueue};
use crate::print::{is_full_cut, load_restaurant_profile};

pub fn load_shift_by_id(conn: &Connection, shift_id: i64) -> AppResult<(ShiftRecord, Option<String>)> {
    conn.query_row(
        "SELECT sh.id, sh.lane_name, sh.opened_by_id, s1.name, sh.opened_at, sh.opening_float,
                sh.closed_by_id, COALESCE(s2.name, ''), sh.closed_at, sh.counted_cash, sh.expected_cash, sh.notes,
                sh.z_report_json
         FROM shifts sh
         JOIN staff s1 ON s1.id = sh.opened_by_id
         LEFT JOIN staff s2 ON s2.id = sh.closed_by_id
         WHERE sh.id = ?1",
        params![shift_id],
        |r| {
            Ok((
                ShiftRecord {
                    id: r.get(0)?,
                    lane_name: r.get(1)?,
                    opened_by_id: r.get(2)?,
                    opened_by_name: r.get(3)?,
                    opened_at: r.get(4)?,
                    opening_float: r.get(5)?,
                    closed_by_id: r.get(6)?,
                    closed_by_name: r.get(7)?,
                    closed_at: r.get(8)?,
                    counted_cash: r.get(9)?,
                    expected_cash: r.get(10)?,
                    notes: r.get(11)?,
                },
                r.get::<_, Option<String>>(12)?,
            ))
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("Shift not found.".into()))
}

fn compute_live_shift_report_conn(conn: &Connection, shift: ShiftRecord, report_type: &str) -> AppResult<ShiftReport> {
    let shift_id = shift.id;
    let start_ts = shift.opened_at.clone();
    let end_ts = shift.closed_at.clone().unwrap_or_else(now_iso);

    let mut pm_stmt = conn.prepare(
        "SELECT pm.name, pm.type, COALESCE(SUM(p.amount), 0), COUNT(DISTINCT p.order_id)
         FROM payments p
         JOIN payment_methods pm ON pm.id = p.method_id
         JOIN orders o ON o.id = p.order_id
         WHERE p.refunded = 0 AND o.status = 'settled'
           AND (o.shift_id = ?1 OR (o.shift_id IS NULL AND p.created_at >= ?2 AND p.created_at <= ?3))
         GROUP BY pm.id, pm.name, pm.type
         ORDER BY pm.sort ASC",
    )?;
    let mut method_totals = Vec::new();
    let mut cash_sales = 0i64;
    let mut total_sales = 0i64;
    let rows = pm_stmt.query_map(params![shift_id, start_ts, end_ts], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
            r.get::<_, i64>(3)?,
        ))
    })?;
    for row in rows.flatten() {
        if row.1 == "cash" {
            cash_sales += row.2;
        }
        total_sales += row.2;
        method_totals.push(NamedAmount {
            name: row.0,
            amount: row.2,
            count: row.3,
        });
    }

    let (orders_count, discount_total): (i64, i64) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(discount_total), 0) FROM orders
         WHERE status = 'settled'
           AND (shift_id = ?1 OR (shift_id IS NULL AND settled_at >= ?2 AND settled_at <= ?3))",
        params![shift_id, start_ts, end_ts],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;

    let open_tabs_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM orders WHERE status = 'open' AND kind = 'tab'",
        [],
        |r| r.get(0),
    )?;

    let (voided_items_count, voided_items_value): (i64, i64) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(oi.line_total), 0)
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE oi.voided = 1
           AND (o.shift_id = ?1 OR (o.shift_id IS NULL AND o.opened_at >= ?2 AND o.opened_at <= ?3))",
        params![shift_id, start_ts, end_ts],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;

    let mut drop_stmt = conn.prepare(
        "SELECT cd.id, cd.shift_id, cd.kind, cd.amount, cd.reason, cd.by_id, s.name, cd.created_at
         FROM cash_drops cd JOIN staff s ON s.id = cd.by_id
         WHERE cd.shift_id = ?1 ORDER BY cd.id ASC",
    )?;
    let cash_drops: Vec<CashDropRecord> = drop_stmt
        .query_map(params![shift_id], |r| {
            Ok(CashDropRecord {
                id: r.get(0)?,
                shift_id: r.get(1)?,
                kind: r.get(2)?,
                amount: r.get(3)?,
                reason: r.get(4)?,
                by_id: r.get(5)?,
                by_name: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();

    let total_safe_drops: i64 = cash_drops
        .iter()
        .filter(|d| d.kind == "safe_drop")
        .map(|d| d.amount)
        .sum();
    let total_payouts: i64 = cash_drops
        .iter()
        .filter(|d| d.kind == "payout")
        .map(|d| d.amount)
        .sum();

    let expected_cash = shift.opening_float + cash_sales - total_safe_drops - total_payouts;
    let cash_variance = shift.counted_cash.map(|c| c - expected_cash);

    Ok(ShiftReport {
        report_type: report_type.to_string(),
        counted_cash: shift.counted_cash,
        shift,
        method_totals,
        cash_sales,
        total_safe_drops,
        total_payouts,
        expected_cash,
        cash_variance,
        total_sales,
        orders_count,
        open_tabs_count,
        voided_items_count,
        voided_items_value,
        discount_total,
        cash_drops,
    })
}

/// M1: For closed shifts, return the immutable Z-report snapshot captured at close time.
pub fn build_shift_report_conn(conn: &Connection, shift_id: i64, report_type: &str) -> AppResult<ShiftReport> {
    let (shift, snapshot_json) = load_shift_by_id(conn, shift_id)?;
    if shift.closed_at.is_some() {
        if let Some(json) = snapshot_json {
            if !json.trim().is_empty() {
                if let Ok(saved) = serde_json::from_str::<ShiftReport>(&json) {
                    return Ok(saved);
                }
            }
        }
    }
    compute_live_shift_report_conn(conn, shift, report_type)
}

pub fn open_shift_conn(
    conn: &Connection,
    actor_id: i64,
    opening_float: i64,
    lane_name: Option<&str>,
) -> AppResult<ShiftRecord> {
    if opening_float < 0 {
        return Err(AppError::Validation("Opening float cannot be negative.".into()));
    }
    let lane = lane_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            let s = get_setting(conn, "lane_name");
            if s.trim().is_empty() { "Main Till".into() } else { s }
        });
    if load_active_shift_for_lane(conn, &lane)?.is_some() {
        return Err(AppError::Conflict(format!("A shift is already open on {}.", lane)));
    }
    conn.execute(
        "INSERT INTO shifts(lane_name, opened_by_id, opened_at, opening_float) VALUES (?1, ?2, ?3, ?4)",
        params![lane, actor_id, now_iso(), opening_float],
    )?;
    let id = conn.last_insert_rowid();
    write_audit(
        conn,
        "shift_open",
        "shift",
        &id.to_string(),
        Some(actor_id),
        None,
        &serde_json::json!({ "opening_float": opening_float, "lane_name": lane }),
    )?;
    Ok(load_shift_by_id(conn, id)?.0)
}

#[tauri::command]
pub fn open_shift(
    opening_float: i64,
    lane_name: Option<String>,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<ShiftRecord> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "sell")?;
    open_shift_conn(&conn, user.id, opening_float, lane_name.as_deref())
}

#[derive(Deserialize)]
pub struct CashDropInput {
    pub shift_id: i64,
    pub kind: String, // "safe_drop" | "payout"
    pub amount: i64,
    pub reason: String,
}

pub fn record_cash_drop_conn(
    conn: &Connection,
    user: &StaffUser,
    input: &CashDropInput,
) -> AppResult<CashDropRecord> {
    let kind = match input.kind.trim().to_lowercase().as_str() {
        "safe_drop" => "safe_drop",
        "payout" => "payout",
        _ => return Err(AppError::Validation("Kind must be 'safe_drop' or 'payout'.".into())),
    };
    if input.amount <= 0 {
        return Err(AppError::Validation("Amount must be greater than zero.".into()));
    }
    let reason = input.reason.trim();
    if reason.is_empty() {
        return Err(AppError::Validation("Reason is required.".into()));
    }

    let (shift, _) = load_shift_by_id(conn, input.shift_id)?;
    if shift.closed_at.is_some() {
        return Err(AppError::Conflict("Cannot add cash drop to a closed shift.".into()));
    }

    let now = now_iso();
    conn.execute(
        "INSERT INTO cash_drops(shift_id, kind, amount, reason, by_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![input.shift_id, kind, input.amount, reason, user.id, now],
    )?;
    let id = conn.last_insert_rowid();
    write_audit(
        conn,
        "cash_drop",
        "shift",
        &input.shift_id.to_string(),
        Some(user.id),
        None,
        &serde_json::json!({ "kind": kind, "amount": input.amount, "reason": reason }),
    )?;
    Ok(CashDropRecord {
        id,
        shift_id: input.shift_id,
        kind: kind.to_string(),
        amount: input.amount,
        reason: reason.to_string(),
        by_id: user.id,
        by_name: user.name.clone(),
        created_at: now,
    })
}

#[tauri::command]
pub fn record_cash_drop(
    input: CashDropInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<CashDropRecord> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "settle")?;
    record_cash_drop_conn(&conn, &user, &input)
}

#[tauri::command]
pub fn get_shift_report(
    shift_id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<ShiftReport> {
    let conn = db.lock_conn()?;
    let _user = require_perm(&conn, &session, "x_report")
        .or_else(|_| require_perm(&conn, &session, "finance_reports"))?;
    let (shift, _) = load_shift_by_id(&conn, shift_id)?;
    let rtype = if shift.closed_at.is_some() { "Z-REPORT" } else { "X-REPORT" };
    build_shift_report_conn(&conn, shift_id, rtype)
}

#[derive(Deserialize)]
pub struct CloseShiftInput {
    pub shift_id: i64,
    pub counted_cash: i64,
    pub notes: Option<String>,
    pub force_with_open_tabs: Option<bool>,
    pub print_z_report: Option<bool>,
}

pub fn close_shift_conn(
    conn: &Connection,
    actor: &StaffUser,
    input: &CloseShiftInput,
) -> AppResult<ShiftReport> {
    if input.counted_cash < 0 {
        return Err(AppError::Validation("Counted cash cannot be negative.".into()));
    }
    let (shift, _) = load_shift_by_id(conn, input.shift_id)?;
    if shift.closed_at.is_some() {
        return Err(AppError::Conflict("Shift is already closed.".into()));
    }

    let pre = compute_live_shift_report_conn(conn, shift, "X-REPORT")?;
    if pre.open_tabs_count > 0 && !input.force_with_open_tabs.unwrap_or(false) {
        return Err(AppError::Conflict(format!(
            "There are {} open unsettled tab(s). Settle them first or confirm force-close.",
            pre.open_tabs_count
        )));
    }

    let now = now_iso();
    let notes = input.notes.as_deref().unwrap_or("").trim();
    conn.execute(
        "UPDATE shifts SET closed_by_id = ?1, closed_at = ?2, counted_cash = ?3, expected_cash = ?4, notes = ?5
         WHERE id = ?6",
        params![actor.id, now, input.counted_cash, pre.expected_cash, notes, input.shift_id],
    )?;

    // M1: Compute and freeze the immutable Z-report JSON snapshot
    let (closed_shift, _) = load_shift_by_id(conn, input.shift_id)?;
    let report = compute_live_shift_report_conn(conn, closed_shift, "Z-REPORT")?;
    let snapshot_json = serde_json::to_string(&report)?;
    conn.execute(
        "UPDATE shifts SET z_report_json = ?1 WHERE id = ?2",
        params![snapshot_json, input.shift_id],
    )?;

    write_audit(
        conn,
        "shift_close",
        "shift",
        &input.shift_id.to_string(),
        Some(actor.id),
        None,
        &serde_json::json!({
            "expected_cash": report.expected_cash,
            "counted_cash": input.counted_cash,
            "variance": report.cash_variance,
        }),
    )?;

    if input.print_z_report.unwrap_or(true) {
        let restaurant = load_restaurant_profile(conn);
        let full_cut = is_full_cut(conn);
        let bytes = build_escpos_shift_report(&restaurant, &report, full_cut);
        enqueue_print_job(conn, &format!("Z-Report Shift #{}", input.shift_id), &bytes)?;
    }

    Ok(report)
}

#[tauri::command]
pub fn close_shift(
    input: CloseShiftInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<ShiftReport> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "settle")?;
    let report = close_shift_conn(&conn, &user, &input)?;
    print_queue.notify();
    Ok(report)
}

pub fn list_shifts_conn(conn: &Connection) -> AppResult<Vec<ShiftRecord>> {
    let mut stmt = conn.prepare(
        "SELECT sh.id, sh.lane_name, sh.opened_by_id, s1.name, sh.opened_at, sh.opening_float,
                sh.closed_by_id, COALESCE(s2.name, ''), sh.closed_at, sh.counted_cash, sh.expected_cash, sh.notes
         FROM shifts sh
         JOIN staff s1 ON s1.id = sh.opened_by_id
         LEFT JOIN staff s2 ON s2.id = sh.closed_by_id
         ORDER BY sh.id DESC LIMIT 100",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(ShiftRecord {
                id: r.get(0)?,
                lane_name: r.get(1)?,
                opened_by_id: r.get(2)?,
                opened_by_name: r.get(3)?,
                opened_at: r.get(4)?,
                opening_float: r.get(5)?,
                closed_by_id: r.get(6)?,
                closed_by_name: r.get(7)?,
                closed_at: r.get(8)?,
                counted_cash: r.get(9)?,
                expected_cash: r.get(10)?,
                notes: r.get(11)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();
    Ok(rows)
}

#[tauri::command]
pub fn list_shifts(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Vec<ShiftRecord>> {
    let conn = db.lock_conn()?;
    let _user = require_user(&conn, &session)?;
    list_shifts_conn(&conn)
}

pub fn print_shift_report_conn(conn: &Connection, shift_id: i64) -> AppResult<()> {
    let (shift, _) = load_shift_by_id(conn, shift_id)?;
    let rtype = if shift.closed_at.is_some() { "Z-REPORT" } else { "X-REPORT" };
    let report = build_shift_report_conn(conn, shift_id, rtype)?;
    let restaurant = load_restaurant_profile(conn);
    let full_cut = is_full_cut(conn);
    let bytes = build_escpos_shift_report(&restaurant, &report, full_cut);
    enqueue_print_job(conn, &format!("{} Shift #{}", rtype, shift_id), &bytes)?;
    Ok(())
}

#[tauri::command]
pub fn print_shift_report(
    shift_id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    let _user = require_perm(&conn, &session, "x_report")
        .or_else(|_| require_perm(&conn, &session, "finance_reports"))?;
    print_shift_report_conn(&conn, shift_id)?;
    print_queue.notify();
    Ok(())
}
