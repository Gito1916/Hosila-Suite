use rusqlite::{params, Connection};
use serde::Deserialize;
use tauri::State;

use crate::commands::auth::{require_perm, SessionState};
use crate::commands::barcodes::{
    load_menu_item_by_id, next_free_plu, save_item_barcode_conn, SaveItemBarcodeInput,
};
use crate::db::{now_iso, write_audit, DbState};
use crate::error::{AppError, AppResult};
use crate::models::{Category, MenuItem};

#[derive(Deserialize)]
pub struct SaveCategoryInput {
    pub id: Option<i64>,
    pub name: String,
    pub r#type: String,
    pub sort: Option<i64>,
    pub active: Option<bool>,
}

pub fn save_category_conn(conn: &Connection, input: &SaveCategoryInput) -> AppResult<Category> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation("Category name is required.".into()));
    }
    let ctype = match input.r#type.trim().to_lowercase().as_str() {
        "drink" => "drink",
        "food" => "food",
        "retail" => "retail",
        _ => return Err(AppError::Validation("Category type must be 'drink', 'food', or 'retail'.".into())),
    };
    let sort = input.sort.unwrap_or(0);
    let active = if input.active.unwrap_or(true) { 1i64 } else { 0i64 };

    let id = if let Some(cid) = input.id {
        conn.execute(
            "UPDATE categories SET name = ?1, type = ?2, sort = ?3, active = ?4 WHERE id = ?5",
            params![name, ctype, sort, active, cid],
        )?;
        cid
    } else {
        conn.execute(
            "INSERT INTO categories(name, type, sort, active) VALUES (?1, ?2, ?3, ?4)",
            params![name, ctype, sort, active],
        )?;
        conn.last_insert_rowid()
    };

    Ok(Category {
        id,
        name: name.to_string(),
        r#type: ctype.to_string(),
        sort,
        active: active != 0,
    })
}

#[tauri::command]
pub fn save_category(
    input: SaveCategoryInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Category> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let _user = require_perm(&conn, &session, "menu_edit")?;
    save_category_conn(&conn, &input)
}

#[tauri::command]
pub fn delete_category(
    id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let _user = require_perm(&conn, &session, "menu_edit")?;
    conn.execute("DELETE FROM categories WHERE id = ?1", params![id])?;
    Ok(())
}

#[derive(Deserialize)]
pub struct SaveMenuItemInput {
    pub id: Option<i64>,
    pub category_id: Option<i64>,
    pub r#type: String,
    pub name: String,
    pub sku: Option<String>,
    pub plu: Option<String>,
    pub sold_by: Option<String>, // "unit" | "weight"
    pub unit: Option<String>,
    pub price: i64,
    pub cost: Option<i64>,
    pub track_stock: Option<bool>,
    pub stock_qty: Option<f64>,
    pub low_stock_at: Option<f64>,
    pub available: Option<bool>,
    pub sort: Option<i64>,
    pub initial_barcode: Option<String>,
}

pub fn save_menu_item_conn(
    conn: &Connection,
    actor_id: i64,
    input: &SaveMenuItemInput,
) -> AppResult<MenuItem> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation("Item name is required.".into()));
    }
    if input.price < 0 {
        return Err(AppError::Validation("Price cannot be negative.".into()));
    }
    let itype = match input.r#type.trim().to_lowercase().as_str() {
        "drink" => "drink",
        "food" => "food",
        "retail" => "retail",
        _ => return Err(AppError::Validation("Item type must be 'drink', 'food', or 'retail'.".into())),
    };
    let sold_by = match input.sold_by.as_deref().unwrap_or("unit").trim().to_lowercase().as_str() {
        "weight" => "weight",
        _ => "unit",
    };
    let default_unit = if sold_by == "weight" {
        "kg"
    } else if itype == "drink" {
        "Bottle"
    } else if itype == "retail" {
        "Pcs"
    } else {
        "Portion"
    };
    let unit = input
        .unit
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(default_unit)
        .to_string();
    let sku = input.sku.as_deref().unwrap_or("").trim().to_string();
    let mut plu = input.plu.as_deref().unwrap_or("").trim().to_string();
    if sold_by == "weight" && plu.is_empty() {
        plu = next_free_plu(conn);
    } else if !plu.is_empty() {
        if let Ok(n) = plu.parse::<u64>() {
            plu = format!("{:05}", n.clamp(1, 99_999));
        }
    }

    let cost = if itype == "food" { 0 } else { input.cost.unwrap_or(0).max(0) };
    let track_stock = if itype == "food" {
        false
    } else {
        input.track_stock.unwrap_or(true)
    };
    let low_stock_at = input.low_stock_at.unwrap_or(5.0).max(0.0);
    let available = input.available.unwrap_or(true);
    let sort = input.sort.unwrap_or(0);

    let id = if let Some(mid) = input.id {
        let old_price: i64 = conn.query_row(
            "SELECT price FROM menu_items WHERE id = ?1",
            params![mid],
            |r| r.get(0),
        )?;
        conn.execute(
            "UPDATE menu_items
             SET category_id = ?1, type = ?2, name = ?3, sku = ?4, plu = ?5, sold_by = ?6,
                 unit = ?7, price = ?8, cost = ?9, track_stock = ?10, low_stock_at = ?11,
                 available = ?12, sort = ?13, archived = 0
             WHERE id = ?14",
            params![
                input.category_id,
                itype,
                name,
                sku,
                plu,
                sold_by,
                unit,
                input.price,
                cost,
                if track_stock { 1i64 } else { 0i64 },
                low_stock_at,
                if available { 1i64 } else { 0i64 },
                sort,
                mid,
            ],
        )?;
        if old_price != input.price {
            write_audit(
                conn,
                "price_edit",
                "menu_item",
                &mid.to_string(),
                Some(actor_id),
                None,
                &serde_json::json!({
                    "name": name,
                    "old_price": old_price,
                    "new_price": input.price,
                }),
            )?;
        }
        mid
    } else {
        let initial_stock = if track_stock {
            input.stock_qty.unwrap_or(0.0).max(0.0)
        } else {
            0.0
        };
        conn.execute(
            "INSERT INTO menu_items(category_id, type, name, sku, plu, sold_by, unit, price, cost, track_stock, stock_qty, low_stock_at, available, archived, sort)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 0, ?14)",
            params![
                input.category_id,
                itype,
                name,
                sku,
                plu,
                sold_by,
                unit,
                input.price,
                cost,
                if track_stock { 1i64 } else { 0i64 },
                initial_stock,
                low_stock_at,
                if available { 1i64 } else { 0i64 },
                sort,
            ],
        )?;
        let new_id = conn.last_insert_rowid();
        if track_stock && initial_stock > 0.0 {
            conn.execute(
                "INSERT INTO stock_movements(menu_item_id, qty_delta, kind, unit_cost, reason, by_id, created_at)
                 VALUES (?1, ?2, 'restock', ?3, 'Opening stock', ?4, ?5)",
                params![new_id, initial_stock, cost, actor_id, now_iso()],
            )?;
        }
        new_id
    };

    if let Some(bc) = input.initial_barcode.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let _ = save_item_barcode_conn(
            conn,
            &SaveItemBarcodeInput {
                id: None,
                menu_item_id: id,
                barcode: bc.to_string(),
                pack_qty: Some(1.0),
                pack_price: None,
                label: Some("Single".into()),
            },
        )?;
    }

    load_menu_item_by_id(conn, id)?
        .ok_or_else(|| AppError::NotFound("Saved menu item could not be loaded.".into()))
}

#[tauri::command]
pub fn save_menu_item(
    input: SaveMenuItemInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<MenuItem> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "menu_edit")?;
    save_menu_item_conn(&conn, user.id, &input)
}

#[tauri::command]
pub fn toggle_menu_item_available(
    id: i64,
    available: bool,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let _user = require_perm(&conn, &session, "menu_edit")?;
    conn.execute(
        "UPDATE menu_items SET available = ?1 WHERE id = ?2",
        params![if available { 1i64 } else { 0i64 }, id],
    )?;
    Ok(())
}

/// H2: Archive menu items instead of hard-deleting so stock_movements, margins,
/// and historical sales references are never lost.
pub fn delete_menu_item_conn(conn: &Connection, actor_id: i64, id: i64) -> AppResult<()> {
    let name: String = conn
        .query_row("SELECT name FROM menu_items WHERE id = ?1", params![id], |r| r.get(0))
        .unwrap_or_default();
    conn.execute(
        "UPDATE menu_items SET archived = 1, available = 0 WHERE id = ?1",
        params![id],
    )?;
    write_audit(
        conn,
        "menu_archive",
        "menu_item",
        &id.to_string(),
        Some(actor_id),
        None,
        &serde_json::json!({ "name": name }),
    )?;
    Ok(())
}

#[tauri::command]
pub fn delete_menu_item(
    id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "menu_edit")?;
    delete_menu_item_conn(&conn, user.id, id)
}

#[tauri::command]
pub fn export_menu_csv(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<String> {
    let conn = db.lock_conn()?;
    let _user = require_perm(&conn, &session, "inventory_stock")
        .or_else(|_| require_perm(&conn, &session, "menu_edit"))?;

    let mut wtr = csv::Writer::from_writer(Vec::new());
    wtr.write_record([
        "name",
        "sku",
        "barcode",
        "plu",
        "sold_by",
        "category",
        "type",
        "unit",
        "price",
        "cost",
        "track_stock",
        "stock_qty",
        "low_stock_at",
        "available",
    ])
    .map_err(|e| AppError::Export(e.to_string()))?;

    let mut stmt = conn.prepare(
        "SELECT m.name, m.sku, COALESCE((SELECT b.barcode FROM item_barcodes b WHERE b.menu_item_id = m.id ORDER BY b.id ASC LIMIT 1), ''),
                m.plu, m.sold_by, COALESCE(c.name, ''), m.type, m.unit, m.price, m.cost,
                m.track_stock, m.stock_qty, m.low_stock_at, m.available
         FROM menu_items m LEFT JOIN categories c ON c.id = m.category_id
         WHERE m.archived = 0
         ORDER BY m.type ASC, m.name ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
            r.get::<_, String>(5)?,
            r.get::<_, String>(6)?,
            r.get::<_, String>(7)?,
            r.get::<_, i64>(8)?,
            r.get::<_, i64>(9)?,
            r.get::<_, i64>(10)? != 0,
            r.get::<_, f64>(11)?,
            r.get::<_, f64>(12)?,
            r.get::<_, i64>(13)? != 0,
        ))
    })?;

    for row in rows.flatten() {
        wtr.write_record([
            row.0,
            row.1,
            row.2,
            row.3,
            row.4,
            row.5,
            row.6,
            row.7,
            format!("{:.2}", row.8 as f64 / 100.0),
            format!("{:.2}", row.9 as f64 / 100.0),
            if row.10 { "1" } else { "0" }.to_string(),
            format!("{}", row.11),
            format!("{}", row.12),
            if row.13 { "1" } else { "0" }.to_string(),
        ])
        .map_err(|e| AppError::Export(e.to_string()))?;
    }

    let bytes = wtr.into_inner().map_err(|e| AppError::Export(e.to_string()))?;
    String::from_utf8(bytes).map_err(|e| AppError::Export(e.to_string()))
}

#[derive(serde::Serialize)]
pub struct CsvImportResult {
    pub imported: usize,
    pub updated: usize,
    pub skipped: usize,
}

#[tauri::command]
pub fn import_menu_csv(
    csv_text: String,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<CsvImportResult> {
    let mut conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "menu_edit")?;

    let mut rdr = csv::ReaderBuilder::new()
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(csv_text.as_bytes());
    let headers: Vec<String> = rdr
        .headers()
        .map_err(|e| AppError::Validation(format!("Invalid CSV header: {}", e)))?
        .iter()
        .map(|h| h.trim().to_lowercase())
        .collect();

    let col = |names: &[&str]| -> Option<usize> {
        names.iter().find_map(|n| headers.iter().position(|h| h == n))
    };

    let idx_name = col(&["name", "item", "item_name"])
        .ok_or_else(|| AppError::Validation("CSV must contain a 'name' column.".into()))?;
    let idx_sku = col(&["sku"]);
    let idx_barcode = col(&["barcode", "ean", "ean13", "upc"]);
    let idx_plu = col(&["plu"]);
    let idx_sold_by = col(&["sold_by"]);
    let idx_cat = col(&["category", "department"]);
    let idx_type = col(&["type", "item_type"]);
    let idx_unit = col(&["unit"]);
    let idx_price = col(&["price", "selling_price", "unit_price"]);
    let idx_cost = col(&["cost", "unit_cost"]);
    let idx_track = col(&["track_stock"]);
    let idx_stock = col(&["stock_qty", "opening_stock", "stock"]);
    let idx_low = col(&["low_stock_at", "min_stock"]);

    let default_type = if crate::db::get_setting(&conn, "business_mode").trim() == "retail" {
        "retail"
    } else {
        "drink"
    };

    let tx = conn.transaction()?;
    let mut imported = 0usize;
    let mut updated = 0usize;
    let mut skipped = 0usize;

    for record in rdr.records().flatten() {
        let name = record.get(idx_name).unwrap_or("").trim();
        if name.is_empty() {
            skipped += 1;
            continue;
        }
        let raw_type = idx_type
            .and_then(|i| record.get(i))
            .unwrap_or(default_type)
            .trim()
            .to_lowercase();
        let itype = match raw_type.as_str() {
            "food" => "food",
            "retail" => "retail",
            "drink" => "drink",
            _ => default_type,
        };
        let sold_by = if idx_sold_by
            .and_then(|i| record.get(i))
            .unwrap_or("unit")
            .trim()
            .eq_ignore_ascii_case("weight")
        {
            "weight"
        } else {
            "unit"
        };
        let sku = idx_sku.and_then(|i| record.get(i)).unwrap_or("").trim();
        let barcode = idx_barcode.and_then(|i| record.get(i)).unwrap_or("").trim();
        let plu = idx_plu.and_then(|i| record.get(i)).unwrap_or("").trim();

        let cat_name = idx_cat.and_then(|i| record.get(i)).unwrap_or("").trim();
        let category_id: Option<i64> = if !cat_name.is_empty() {
            tx.execute(
                "INSERT OR IGNORE INTO categories(name, type, sort, active) VALUES (?1, ?2, 0, 1)",
                params![cat_name, itype],
            )?;
            tx.query_row(
                "SELECT id FROM categories WHERE name = ?1 AND type = ?2",
                params![cat_name, itype],
                |r| r.get(0),
            )
            .ok()
        } else {
            None
        };

        let unit = idx_unit
            .and_then(|i| record.get(i))
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(if sold_by == "weight" { "kg" } else if itype == "retail" { "Pcs" } else if itype == "drink" { "Bottle" } else { "Portion" });
        let price_f: f64 = idx_price
            .and_then(|i| record.get(i))
            .and_then(|s| s.replace(',', "").parse::<f64>().ok())
            .unwrap_or(0.0);
        let cost_f: f64 = idx_cost
            .and_then(|i| record.get(i))
            .and_then(|s| s.replace(',', "").parse::<f64>().ok())
            .unwrap_or(0.0);
        let price = (price_f * 100.0).round() as i64;
        let cost = if itype == "food" { 0 } else { (cost_f * 100.0).round() as i64 };
        let track_stock = if itype == "food" {
            false
        } else {
            idx_track
                .and_then(|i| record.get(i))
                .map(|s| !matches!(s.to_lowercase().as_str(), "0" | "false" | "no"))
                .unwrap_or(true)
        };
        let stock_qty: f64 = idx_stock
            .and_then(|i| record.get(i))
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(0.0)
            .max(0.0);
        let low_stock: f64 = idx_low
            .and_then(|i| record.get(i))
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(5.0)
            .max(0.0);

        let existing: Option<i64> = tx
            .query_row(
                "SELECT id FROM menu_items WHERE LOWER(name) = LOWER(?1) AND type = ?2",
                params![name, itype],
                |r| r.get(0),
            )
            .ok();

        let item_id = if let Some(eid) = existing {
            tx.execute(
                "UPDATE menu_items SET category_id = COALESCE(?1, category_id), sku = CASE WHEN ?2 != '' THEN ?2 ELSE sku END,
                 plu = CASE WHEN ?3 != '' THEN ?3 ELSE plu END, sold_by = ?4, unit = ?5,
                 price = CASE WHEN ?6 > 0 THEN ?6 ELSE price END,
                 cost = CASE WHEN ?7 > 0 THEN ?7 ELSE cost END,
                 low_stock_at = ?8, archived = 0 WHERE id = ?9",
                params![category_id, sku, plu, sold_by, unit, price, cost, low_stock, eid],
            )?;
            updated += 1;
            eid
        } else {
            tx.execute(
                "INSERT INTO menu_items(category_id, type, name, sku, plu, sold_by, unit, price, cost, track_stock, stock_qty, low_stock_at, available, archived, sort)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, 0, 0)",
                params![
                    category_id,
                    itype,
                    name,
                    sku,
                    plu,
                    sold_by,
                    unit,
                    price,
                    cost,
                    if track_stock { 1i64 } else { 0i64 },
                    if track_stock { stock_qty } else { 0.0 },
                    low_stock,
                ],
            )?;
            let new_id = tx.last_insert_rowid();
            if track_stock && stock_qty > 0.0 {
                tx.execute(
                    "INSERT INTO stock_movements(menu_item_id, qty_delta, kind, unit_cost, reason, by_id, created_at)
                     VALUES (?1, ?2, 'restock', ?3, 'CSV import', ?4, ?5)",
                    params![new_id, stock_qty, cost, user.id, now_iso()],
                )?;
            }
            imported += 1;
            new_id
        };

        if !barcode.is_empty() {
            let _ = tx.execute(
                "INSERT OR IGNORE INTO item_barcodes(menu_item_id, barcode, pack_qty, label) VALUES (?1, ?2, 1, 'Single')",
                params![item_id, barcode],
            );
        }
    }

    write_audit(
        &tx,
        "csv_import",
        "menu_item",
        "batch",
        Some(user.id),
        None,
        &serde_json::json!({ "imported": imported, "updated": updated, "skipped": skipped }),
    )?;
    tx.commit()?;

    Ok(CsvImportResult {
        imported,
        updated,
        skipped,
    })
}
