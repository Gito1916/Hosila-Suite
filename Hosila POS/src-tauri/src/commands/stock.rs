use rusqlite::{params, Connection};
use serde::Deserialize;
use tauri::State;

use crate::commands::auth::{require_perm, require_user, SessionState};
use crate::db::{now_iso, write_audit, DbState};
use crate::error::{AppError, AppResult};
use crate::models::{StockMovement, Supplier};

#[derive(Deserialize)]
pub struct RestockInput {
    pub menu_item_id: i64,
    pub qty: f64,
    pub packs: Option<f64>,
    pub units_per_pack: Option<f64>,
    pub unit_cost: i64,
    pub supplier_id: Option<i64>,
    pub reason: Option<String>,
}

pub fn restock_drink_conn(
    conn: &mut Connection,
    actor_id: i64,
    input: &RestockInput,
) -> AppResult<f64> {
    let add_qty = if let (Some(packs), Some(upp)) = (input.packs, input.units_per_pack) {
        if packs > 0.0 && upp > 0.0 {
            packs * upp
        } else {
            input.qty
        }
    } else {
        input.qty
    };

    if add_qty <= 0.0 {
        return Err(AppError::Validation("Restock quantity must be greater than zero.".into()));
    }
    if input.unit_cost < 0 {
        return Err(AppError::Validation("Unit cost cannot be negative.".into()));
    }

    let tx = conn.transaction()?;
    let (name, track, cur_qty, cur_cost): (String, bool, f64, i64) = tx.query_row(
        "SELECT name, track_stock, stock_qty, cost FROM menu_items WHERE id = ?1",
        params![input.menu_item_id],
        |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0, r.get(2)?, r.get(3)?)),
    )?;
    if !track {
        return Err(AppError::Validation(format!("'{}' is not stock-tracked.", name)));
    }

    let new_qty = cur_qty + add_qty;
    let new_cost = if input.unit_cost > 0 {
        if cur_qty > 0.0 && cur_cost > 0 {
            let total_val = (cur_qty * cur_cost as f64) + (add_qty * input.unit_cost as f64);
            (total_val / new_qty).round() as i64
        } else {
            input.unit_cost
        }
    } else {
        cur_cost
    };

    tx.execute(
        "UPDATE menu_items SET stock_qty = ?1, cost = ?2 WHERE id = ?3",
        params![new_qty, new_cost, input.menu_item_id],
    )?;

    let reason = input
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Restock")
        .to_string();
    tx.execute(
        "INSERT INTO stock_movements(menu_item_id, qty_delta, kind, unit_cost, supplier_id, reason, by_id, created_at)
         VALUES (?1, ?2, 'restock', ?3, ?4, ?5, ?6, ?7)",
        params![
            input.menu_item_id,
            add_qty,
            if input.unit_cost > 0 { input.unit_cost } else { cur_cost },
            input.supplier_id,
            reason,
            actor_id,
            now_iso(),
        ],
    )?;

    write_audit(
        &tx,
        "stock_restock",
        "menu_item",
        &input.menu_item_id.to_string(),
        Some(actor_id),
        None,
        &serde_json::json!({ "name": name, "qty_added": add_qty, "unit_cost": input.unit_cost, "new_qty": new_qty }),
    )?;
    tx.commit()?;
    Ok(new_qty)
}

#[tauri::command]
pub fn restock_drink(
    input: RestockInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<f64> {
    let mut conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "inventory_stock")?;
    restock_drink_conn(&mut conn, user.id, &input)
}

#[derive(Deserialize)]
pub struct AdjustStockInput {
    pub menu_item_id: i64,
    pub qty_delta: f64,
    pub reason: String,
}

pub fn adjust_stock_conn(
    conn: &mut Connection,
    actor_id: i64,
    input: &AdjustStockInput,
) -> AppResult<f64> {
    let reason = input.reason.trim();
    if reason.is_empty() {
        return Err(AppError::Validation("Reason is required for stock adjustment.".into()));
    }
    if input.qty_delta.abs() < 1e-9 {
        return Err(AppError::Validation("Adjustment quantity cannot be zero.".into()));
    }

    let tx = conn.transaction()?;
    let (name, track, cur_qty, cur_cost): (String, bool, f64, i64) = tx.query_row(
        "SELECT name, track_stock, stock_qty, cost FROM menu_items WHERE id = ?1",
        params![input.menu_item_id],
        |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0, r.get(2)?, r.get(3)?)),
    )?;
    if !track {
        return Err(AppError::Validation(format!("'{}' is not stock-tracked.", name)));
    }
    let new_qty = (cur_qty + input.qty_delta).max(0.0);
    let actual_delta = new_qty - cur_qty;

    tx.execute(
        "UPDATE menu_items SET stock_qty = ?1 WHERE id = ?2",
        params![new_qty, input.menu_item_id],
    )?;
    tx.execute(
        "INSERT INTO stock_movements(menu_item_id, qty_delta, kind, unit_cost, reason, by_id, created_at)
         VALUES (?1, ?2, 'adjust', ?3, ?4, ?5, ?6)",
        params![input.menu_item_id, actual_delta, cur_cost, reason, actor_id, now_iso()],
    )?;
    write_audit(
        &tx,
        "stock_adjust",
        "menu_item",
        &input.menu_item_id.to_string(),
        Some(actor_id),
        None,
        &serde_json::json!({ "name": name, "qty_delta": actual_delta, "new_qty": new_qty, "reason": reason }),
    )?;
    tx.commit()?;
    Ok(new_qty)
}

#[tauri::command]
pub fn adjust_stock(
    input: AdjustStockInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<f64> {
    let mut conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "inventory_stock")?;
    adjust_stock_conn(&mut conn, user.id, &input)
}

#[derive(Deserialize)]
pub struct StockCountLine {
    pub menu_item_id: i64,
    pub counted_qty: f64,
}

#[tauri::command]
pub fn post_stock_count(
    lines: Vec<StockCountLine>,
    notes: Option<String>,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<usize> {
    if lines.is_empty() {
        return Err(AppError::Validation("Enter at least one counted item.".into()));
    }
    let mut conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "inventory_stock")?;

    let tx = conn.transaction()?;
    let now = now_iso();
    let reason = notes
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("Stock count: {}", s))
        .unwrap_or_else(|| "Stock count".to_string());

    let mut adjusted_count = 0usize;
    for line in &lines {
        if line.counted_qty < 0.0 {
            continue;
        }
        let (track, cur_qty, cur_cost): (bool, f64, i64) = tx.query_row(
            "SELECT track_stock, stock_qty, cost FROM menu_items WHERE id = ?1",
            params![line.menu_item_id],
            |r| Ok((r.get::<_, i64>(0)? != 0, r.get(1)?, r.get(2)?)),
        )?;
        if !track {
            continue;
        }
        let variance = line.counted_qty - cur_qty;
        if variance.abs() < 1e-9 {
            continue;
        }
        tx.execute(
            "UPDATE menu_items SET stock_qty = ?1 WHERE id = ?2",
            params![line.counted_qty, line.menu_item_id],
        )?;
        tx.execute(
            "INSERT INTO stock_movements(menu_item_id, qty_delta, kind, unit_cost, reason, by_id, created_at)
             VALUES (?1, ?2, 'count', ?3, ?4, ?5, ?6)",
            params![line.menu_item_id, variance, cur_cost, reason, user.id, now],
        )?;
        adjusted_count += 1;
    }

    write_audit(
        &tx,
        "stock_count",
        "inventory",
        "batch",
        Some(user.id),
        None,
        &serde_json::json!({ "adjusted_items": adjusted_count, "reason": reason }),
    )?;
    tx.commit()?;
    Ok(adjusted_count)
}

#[derive(Deserialize)]
pub struct MovementsFilter {
    pub menu_item_id: Option<i64>,
    pub kind: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
}

pub fn list_stock_movements_conn(conn: &Connection, filter: &MovementsFilter) -> AppResult<Vec<StockMovement>> {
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
    let kind_f = filter.kind.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let mut stmt = conn.prepare(
        "SELECT sm.id, sm.menu_item_id, m.name, m.unit, sm.qty_delta, sm.kind, sm.unit_cost,
                sm.supplier_id, COALESCE(sup.name, ''), sm.ref_order_id, COALESCE(o.number, ''),
                sm.reason, sm.by_id, s.name, sm.created_at
         FROM stock_movements sm
         JOIN menu_items m ON m.id = sm.menu_item_id
         JOIN staff s ON s.id = sm.by_id
         LEFT JOIN suppliers sup ON sup.id = sm.supplier_id
         LEFT JOIN orders o ON o.id = sm.ref_order_id
         WHERE sm.created_at >= ?1 AND sm.created_at <= ?2
           AND (?3 IS NULL OR sm.menu_item_id = ?3)
           AND (?4 IS NULL OR sm.kind = ?4)
         ORDER BY sm.id DESC
         LIMIT 500",
    )?;
    let rows: Vec<StockMovement> = stmt
        .query_map(params![dfrom, dto, filter.menu_item_id, kind_f], |r| {
            Ok(StockMovement {
                id: r.get(0)?,
                menu_item_id: r.get(1)?,
                item_name: r.get(2)?,
                unit: r.get(3)?,
                qty_delta: r.get(4)?,
                kind: r.get(5)?,
                unit_cost: r.get(6)?,
                supplier_id: r.get(7)?,
                supplier_name: r.get(8)?,
                ref_order_id: r.get(9)?,
                ref_order_number: r.get(10)?,
                reason: r.get(11)?,
                by_id: r.get(12)?,
                by_name: r.get(13)?,
                created_at: r.get(14)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();
    Ok(rows)
}

#[tauri::command]
pub fn list_stock_movements(
    filter: MovementsFilter,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Vec<StockMovement>> {
    let conn = db.lock_conn()?;
    let _user = require_user(&conn, &session)?;
    list_stock_movements_conn(&conn, &filter)
}

pub fn list_suppliers_conn(conn: &Connection) -> AppResult<Vec<Supplier>> {
    let mut stmt = conn.prepare("SELECT id, name, phone, notes FROM suppliers ORDER BY name ASC")?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Supplier {
                id: r.get(0)?,
                name: r.get(1)?,
                phone: r.get(2)?,
                notes: r.get(3)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();
    Ok(rows)
}

#[tauri::command]
pub fn list_suppliers(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Vec<Supplier>> {
    let conn = db.lock_conn()?;
    let _user = require_user(&conn, &session)?;
    list_suppliers_conn(&conn)
}

#[derive(Deserialize)]
pub struct SaveSupplierInput {
    pub id: Option<i64>,
    pub name: String,
    pub phone: Option<String>,
    pub notes: Option<String>,
}

#[tauri::command]
pub fn save_supplier(
    input: SaveSupplierInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Supplier> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let _user = require_perm(&conn, &session, "inventory_stock")?;
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation("Supplier name is required.".into()));
    }
    let phone = input.phone.as_deref().unwrap_or("").trim().to_string();
    let notes = input.notes.as_deref().unwrap_or("").trim().to_string();

    let id = if let Some(sid) = input.id {
        conn.execute(
            "UPDATE suppliers SET name = ?1, phone = ?2, notes = ?3 WHERE id = ?4",
            params![name, phone, notes, sid],
        )?;
        sid
    } else {
        conn.execute(
            "INSERT INTO suppliers(name, phone, notes) VALUES (?1, ?2, ?3)",
            params![name, phone, notes],
        )?;
        conn.last_insert_rowid()
    };
    Ok(Supplier {
        id,
        name: name.to_string(),
        phone,
        notes,
    })
}

#[tauri::command]
pub fn delete_supplier(
    id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let _user = require_perm(&conn, &session, "inventory_stock")?;
    conn.execute("DELETE FROM suppliers WHERE id = ?1", params![id])?;
    Ok(())
}
