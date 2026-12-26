use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::auth::{require_perm, require_user, SessionState};
use crate::db::{get_setting, get_setting_bool, write_audit, DbState};
use crate::error::{AppError, AppResult};
use crate::models::{ItemBarcode, MenuItem};
use crate::print::escpos::fmt_kobo;
use crate::print::labels::{
    build_escpos_80mm_label, build_internal_ean13, build_tspl_label, build_weighed_ean13,
    build_zpl_label, decode_weighed_ean13, BarcodeLabelPayload, DRAWER_KICK_BYTES,
};
use crate::print::queue::{enqueue_print_job, PrintQueue};
use crate::print::spool::send_raw_windows_printer;
use crate::print::{is_full_cut, label_dimensions, load_restaurant_profile};

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind")]
pub enum BarcodeLookupResult {
    #[serde(rename = "weighed")]
    Weighed {
        item: MenuItem,
        weight_kg: f64,
        computed_price: i64,
        barcode: String,
    },
    #[serde(rename = "item")]
    Item {
        item: MenuItem,
        barcode_entry: ItemBarcode,
        unit_price: i64,
        qty: f64,
    },
    #[serde(rename = "receipt")]
    Receipt {
        order_id: i64,
        order_number: String,
        status: String,
    },
    #[serde(rename = "not_found")]
    NotFound { barcode: String },
}

pub fn load_item_barcodes(conn: &Connection, menu_item_id: i64) -> Vec<ItemBarcode> {
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, menu_item_id, barcode, pack_qty, pack_price, label
         FROM item_barcodes WHERE menu_item_id = ?1 ORDER BY pack_qty ASC, id ASC",
    ) else {
        return Vec::new();
    };
    let rows: Vec<ItemBarcode> = stmt
        .query_map(params![menu_item_id], |r| {
            Ok(ItemBarcode {
                id: r.get(0)?,
                menu_item_id: r.get(1)?,
                barcode: r.get(2)?,
                pack_qty: r.get(3)?,
                pack_price: r.get(4)?,
                label: r.get(5)?,
            })
        })
        .ok()
        .map(|it| it.filter_map(|r| r.ok()).collect())
        .unwrap_or_default();
    rows
}

pub fn load_menu_item_by_id(conn: &Connection, id: i64) -> AppResult<Option<MenuItem>> {
    let item = conn
        .query_row(
            "SELECT m.id, m.category_id, COALESCE(c.name, 'Uncategorised'), m.type, m.name,
                    m.sku, m.plu, m.sold_by, m.unit, m.price, m.cost, m.track_stock,
                    m.stock_qty, m.low_stock_at, m.available, m.sort
             FROM menu_items m LEFT JOIN categories c ON c.id = m.category_id
             WHERE m.id = ?1 AND m.archived = 0",
            params![id],
            |r| {
                Ok(MenuItem {
                    id: r.get(0)?,
                    category_id: r.get(1)?,
                    category_name: r.get(2)?,
                    r#type: r.get(3)?,
                    name: r.get(4)?,
                    sku: r.get(5)?,
                    plu: r.get(6)?,
                    sold_by: r.get(7)?,
                    unit: r.get(8)?,
                    price: r.get(9)?,
                    cost: r.get(10)?,
                    track_stock: r.get::<_, i64>(11)? != 0,
                    stock_qty: r.get(12)?,
                    low_stock_at: r.get(13)?,
                    available: r.get::<_, i64>(14)? != 0,
                    sort: r.get(15)?,
                    barcodes: Vec::new(),
                })
            },
        )
        .optional()?;
    Ok(item.map(|mut m| {
        m.barcodes = load_item_barcodes(conn, m.id);
        m
    }))
}

pub fn next_free_plu(conn: &Connection) -> String {
    let max_plu: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(CAST(plu AS INTEGER)), 0) FROM menu_items WHERE plu GLOB '[0-9]*'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    format!("{:05}", (max_plu + 1).clamp(1, 99_999))
}

pub fn lookup_barcode_conn(conn: &Connection, raw_code: &str) -> AppResult<BarcodeLookupResult> {
    let code = raw_code.trim();
    if code.is_empty() {
        return Ok(BarcodeLookupResult::NotFound {
            barcode: String::new(),
        });
    }

    // 1. Check prefix-29 weighed EAN-13 barcode (29 + 5-digit PLU + 5-digit grams + check digit)
    if let Some((plu, weight_kg)) = decode_weighed_ean13(code) {
        let item_id: Option<i64> = conn
            .query_row(
                "SELECT id FROM menu_items WHERE plu = ?1 AND archived = 0 LIMIT 1",
                params![plu],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(mid) = item_id {
            if let Some(item) = load_menu_item_by_id(conn, mid)? {
                let computed_price = ((item.price as f64) * weight_kg).round() as i64;
                return Ok(BarcodeLookupResult::Weighed {
                    item,
                    weight_kg,
                    computed_price,
                    barcode: code.to_string(),
                });
            }
        }
    }

    // 2. Check exact barcode in item_barcodes
    let entry: Option<ItemBarcode> = conn
        .query_row(
            "SELECT id, menu_item_id, barcode, pack_qty, pack_price, label
             FROM item_barcodes WHERE barcode = ?1 LIMIT 1",
            params![code],
            |r| {
                Ok(ItemBarcode {
                    id: r.get(0)?,
                    menu_item_id: r.get(1)?,
                    barcode: r.get(2)?,
                    pack_qty: r.get(3)?,
                    pack_price: r.get(4)?,
                    label: r.get(5)?,
                })
            },
        )
        .optional()?;
    if let Some(bc) = entry {
        if let Some(item) = load_menu_item_by_id(conn, bc.menu_item_id)? {
            let unit_price = if let Some(pp) = bc.pack_price {
                if bc.pack_qty > 0.0 {
                    ((pp as f64) / bc.pack_qty).round() as i64
                } else {
                    item.price
                }
            } else {
                item.price
            };
            return Ok(BarcodeLookupResult::Item {
                item,
                qty: bc.pack_qty,
                unit_price,
                barcode_entry: bc,
            });
        }
    }

    // 3. Check exact SKU match
    let sku_id: Option<i64> = conn
        .query_row(
            "SELECT id FROM menu_items WHERE LOWER(sku) = LOWER(?1) AND sku != '' AND archived = 0 LIMIT 1",
            params![code],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(mid) = sku_id {
        if let Some(item) = load_menu_item_by_id(conn, mid)? {
            let fake_bc = ItemBarcode {
                id: 0,
                menu_item_id: item.id,
                barcode: code.to_string(),
                pack_qty: 1.0,
                pack_price: None,
                label: "SKU".into(),
            };
            return Ok(BarcodeLookupResult::Item {
                unit_price: item.price,
                qty: 1.0,
                item,
                barcode_entry: fake_bc,
            });
        }
    }

    // 4. Check receipt barcode (order number like POS-0042)
    let order_row: Option<(i64, String, String)> = conn
        .query_row(
            "SELECT id, number, status FROM orders WHERE UPPER(number) = UPPER(?1) LIMIT 1",
            params![code],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    if let Some((order_id, order_number, status)) = order_row {
        return Ok(BarcodeLookupResult::Receipt {
            order_id,
            order_number,
            status,
        });
    }

    Ok(BarcodeLookupResult::NotFound {
        barcode: code.to_string(),
    })
}

#[tauri::command]
pub fn lookup_barcode(
    code: String,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<BarcodeLookupResult> {
    let conn = db.lock_conn()?;
    let _ = require_user(&conn, &session)?;
    lookup_barcode_conn(&conn, &code)
}

#[derive(Deserialize)]
pub struct SaveItemBarcodeInput {
    pub id: Option<i64>,
    pub menu_item_id: i64,
    pub barcode: String,
    pub pack_qty: Option<f64>,
    pub pack_price: Option<i64>,
    pub label: Option<String>,
}

pub fn save_item_barcode_conn(
    conn: &Connection,
    input: &SaveItemBarcodeInput,
) -> AppResult<ItemBarcode> {
    let code = input.barcode.trim();
    if code.is_empty() {
        return Err(AppError::Validation("Barcode cannot be empty.".into()));
    }
    let pack_qty = input.pack_qty.unwrap_or(1.0);
    if pack_qty <= 0.0 || !pack_qty.is_finite() {
        return Err(AppError::Validation("Pack quantity must be greater than zero.".into()));
    }
    let label = input
        .label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(if (pack_qty - 1.0).abs() < 1e-6 { "Single" } else { "Pack" })
        .to_string();

    let id = if let Some(bid) = input.id {
        conn.execute(
            "UPDATE item_barcodes SET barcode = ?1, pack_qty = ?2, pack_price = ?3, label = ?4 WHERE id = ?5",
            params![code, pack_qty, input.pack_price, label, bid],
        )
        .map_err(|e| AppError::Conflict(format!("Barcode '{}' may already be assigned to another item ({}).", code, e)))?;
        bid
    } else {
        conn.execute(
            "INSERT INTO item_barcodes(menu_item_id, barcode, pack_qty, pack_price, label)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![input.menu_item_id, code, pack_qty, input.pack_price, label],
        )
        .map_err(|e| AppError::Conflict(format!("Barcode '{}' is already assigned to a product ({}).", code, e)))?;
        conn.last_insert_rowid()
    };

    Ok(ItemBarcode {
        id,
        menu_item_id: input.menu_item_id,
        barcode: code.to_string(),
        pack_qty,
        pack_price: input.pack_price,
        label,
    })
}

#[tauri::command]
pub fn save_item_barcode(
    input: SaveItemBarcodeInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<ItemBarcode> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let _ = require_perm(&conn, &session, "menu_edit")?;
    save_item_barcode_conn(&conn, &input)
}

#[tauri::command]
pub fn delete_item_barcode(
    id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let _ = require_perm(&conn, &session, "menu_edit")?;
    conn.execute("DELETE FROM item_barcodes WHERE id = ?1", params![id])?;
    Ok(())
}

pub fn generate_item_barcode_conn(conn: &Connection, menu_item_id: i64) -> AppResult<ItemBarcode> {
    let mut seq = menu_item_id;
    let mut candidate = build_internal_ean13(seq)?;
    for _ in 0..50 {
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM item_barcodes WHERE barcode = ?1",
            params![candidate],
            |r| r.get(0),
        )?;
        if exists == 0 {
            break;
        }
        seq += 100_000;
        candidate = build_internal_ean13(seq)?;
    }
    save_item_barcode_conn(
        conn,
        &SaveItemBarcodeInput {
            id: None,
            menu_item_id,
            barcode: candidate,
            pack_qty: Some(1.0),
            pack_price: None,
            label: Some("Store Barcode".into()),
        },
    )
}

#[tauri::command]
pub fn generate_item_barcode(
    menu_item_id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<ItemBarcode> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let _ = require_perm(&conn, &session, "menu_edit")?;
    generate_item_barcode_conn(&conn, menu_item_id)
}

fn dispatch_label_bytes(
    conn: &Connection,
    label_payload: &BarcodeLabelPayload,
    job_kind: &str,
) -> AppResult<(String, Vec<u8>)> {
    let mode = get_setting(conn, "label_printer_mode").trim().to_lowercase();
    match mode.as_str() {
        "tspl" => {
            let printer = get_setting(conn, "label_printer_name");
            let bytes = build_tspl_label(label_payload);
            send_raw_windows_printer(&printer, &bytes, job_kind)?;
            Ok(("label".into(), bytes))
        }
        "zpl" => {
            let printer = get_setting(conn, "label_printer_name");
            let bytes = build_zpl_label(label_payload);
            send_raw_windows_printer(&printer, &bytes, job_kind)?;
            Ok(("label".into(), bytes))
        }
        "escpos_80mm" => {
            let full_cut = is_full_cut(conn);
            let bytes = build_escpos_80mm_label(label_payload, full_cut);
            enqueue_print_job(conn, job_kind, &bytes)?;
            Ok(("receipt".into(), bytes))
        }
        _ => Err(AppError::Print(
            "No label printer configured. Go to Settings → Printer to choose TSPL, ZPL, or 80mm fallback.".into(),
        )),
    }
}

#[derive(Serialize)]
pub struct PrintedLabelResult {
    pub barcode: String,
    pub computed_price: i64,
    pub copies: u32,
}

pub fn build_weighed_label_conn(
    conn: &Connection,
    menu_item_id: i64,
    weight_kg: f64,
    copies: Option<u32>,
) -> AppResult<(PrintedLabelResult, BarcodeLabelPayload, String)> {
    let item = load_menu_item_by_id(conn, menu_item_id)?
        .ok_or_else(|| AppError::NotFound("Product not found.".into()))?;
    if item.sold_by != "weight" {
        return Err(AppError::Validation(format!(
            "'{}' is sold by unit, not weight.",
            item.name
        )));
    }
    let plu = if item.plu.trim().is_empty() {
        let assigned = next_free_plu(conn);
        conn.execute("UPDATE menu_items SET plu = ?1 WHERE id = ?2", params![assigned, item.id])?;
        assigned
    } else {
        item.plu.clone()
    };

    let barcode = build_weighed_ean13(&plu, weight_kg)?;
    let computed_price = ((item.price as f64) * weight_kg).round() as i64;
    let copies = copies.unwrap_or(1).clamp(1, 50);
    let profile = load_restaurant_profile(conn);
    let (w_mm, h_mm) = label_dimensions(conn);

    let payload = BarcodeLabelPayload {
        store_name: profile.name,
        item_name: item.name.clone(),
        subtitle: format!("{:.3} kg @ {}/kg", weight_kg, fmt_kobo(item.price)),
        price_kobo: computed_price,
        currency: profile.currency,
        barcode: barcode.clone(),
        width_mm: w_mm,
        height_mm: h_mm,
        copies,
    };
    let result = PrintedLabelResult {
        barcode,
        computed_price,
        copies,
    };
    Ok((result, payload, format!("Weighed Label {}", item.name)))
}

pub fn build_item_label_conn(
    conn: &Connection,
    menu_item_id: i64,
    barcode: Option<String>,
    copies: Option<u32>,
) -> AppResult<(PrintedLabelResult, BarcodeLabelPayload, String)> {
    let item = load_menu_item_by_id(conn, menu_item_id)?
        .ok_or_else(|| AppError::NotFound("Product not found.".into()))?;

    let chosen_code = if let Some(b) = barcode.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        b.to_string()
    } else if let Some(first) = item.barcodes.first() {
        first.barcode.clone()
    } else {
        generate_item_barcode_conn(conn, item.id)?.barcode
    };

    let copies = copies.unwrap_or(1).clamp(1, 50);
    let profile = load_restaurant_profile(conn);
    let (w_mm, h_mm) = label_dimensions(conn);

    let payload = BarcodeLabelPayload {
        store_name: profile.name,
        item_name: item.name.clone(),
        subtitle: item.unit.clone(),
        price_kobo: item.price,
        currency: profile.currency,
        barcode: chosen_code.clone(),
        width_mm: w_mm,
        height_mm: h_mm,
        copies,
    };
    let result = PrintedLabelResult {
        barcode: chosen_code,
        computed_price: item.price,
        copies,
    };
    Ok((result, payload, format!("Label {}", item.name)))
}

pub fn render_label_bytes_for_mode(
    conn: &Connection,
    label_payload: &BarcodeLabelPayload,
    mode_override: Option<&str>,
) -> AppResult<(String, Vec<u8>)> {
    let mode = mode_override
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| get_setting(conn, "label_printer_mode").trim().to_lowercase());
    match mode.as_str() {
        "tspl" => Ok(("label".into(), build_tspl_label(label_payload))),
        "zpl" => Ok(("label".into(), build_zpl_label(label_payload))),
        "escpos_80mm" => {
            let full_cut = is_full_cut(conn);
            Ok(("receipt".into(), build_escpos_80mm_label(label_payload, full_cut)))
        }
        _ => Err(AppError::Print(
            "No label printer configured. Go to Settings -> Printer to choose TSPL, ZPL, or 80mm fallback.".into(),
        )),
    }
}

#[tauri::command]
pub fn print_weighed_label(
    menu_item_id: i64,
    weight_kg: f64,
    copies: Option<u32>,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<PrintedLabelResult> {
    let conn = db.lock_conn()?;
    let _ = require_user(&conn, &session)?;
    let (res, payload, kind) = build_weighed_label_conn(&conn, menu_item_id, weight_kg, copies)?;
    let (target, _) = dispatch_label_bytes(&conn, &payload, &kind)?;
    if target == "receipt" {
        print_queue.notify();
    }
    Ok(res)
}

#[tauri::command]
pub fn print_item_barcode_label(
    menu_item_id: i64,
    barcode: Option<String>,
    copies: Option<u32>,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<PrintedLabelResult> {
    let conn = db.lock_conn()?;
    let _ = require_user(&conn, &session)?;
    let (res, payload, kind) = build_item_label_conn(&conn, menu_item_id, barcode, copies)?;
    let (target, _) = dispatch_label_bytes(&conn, &payload, &kind)?;
    if target == "receipt" {
        print_queue.notify();
    }
    Ok(res)
}

#[tauri::command]
pub fn test_label_print(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    if get_setting_bool(&conn, "setup_completed") {
        let _ = require_user(&conn, &session)?;
    }
    let profile = load_restaurant_profile(&conn);
    let (w_mm, h_mm) = label_dimensions(&conn);
    let sample_code = build_weighed_ean13("00001", 1.25)?;
    let payload = BarcodeLabelPayload {
        store_name: profile.name,
        item_name: "Hosila Test Label".into(),
        subtitle: "1.250 kg @ 2,000.00/kg".into(),
        price_kobo: 250_000,
        currency: profile.currency,
        barcode: sample_code,
        width_mm: w_mm,
        height_mm: h_mm,
        copies: 1,
    };
    let (target, _) = dispatch_label_bytes(&conn, &payload, "Hosila Label Test")?;
    if target == "receipt" {
        print_queue.notify();
    }
    Ok(())
}

/// Opens the local cash drawer (RJ11 attached to the local 80mm thermal printer).
#[tauri::command]
pub fn open_cash_drawer_local(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    let actor_id = if get_setting_bool(&conn, "setup_completed") {
        Some(require_perm(&conn, &session, "settle")?.id)
    } else {
        None
    };
    enqueue_print_job(&conn, "Open Cash Drawer", DRAWER_KICK_BYTES)?;
    if let Some(uid) = actor_id {
        write_audit(
            &conn,
            "drawer_open_manual",
            "system",
            "drawer",
            Some(uid),
            None,
            &serde_json::json!({}),
        )?;
    }
    print_queue.notify();
    Ok(())
}

/// Prints raw ESC/POS or label bytes locally on a Client Lane PC's attached printer.
#[tauri::command]
pub fn print_raw_bytes_local(
    kind: String,
    data_b64: String,
    target: Option<String>,
    db: State<'_, DbState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<()> {
    let bytes = STANDARD
        .decode(data_b64.trim())
        .map_err(|_| AppError::Print("Invalid base64 print payload.".into()))?;
    let conn = db.lock_conn()?;
    if target.as_deref() == Some("label") {
        let printer = get_setting(&conn, "label_printer_name");
        send_raw_windows_printer(&printer, &bytes, &kind)?;
    } else {
        enqueue_print_job(&conn, &kind, &bytes)?;
        print_queue.notify();
    }
    Ok(())
}
