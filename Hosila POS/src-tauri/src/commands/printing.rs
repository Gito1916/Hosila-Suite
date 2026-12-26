use std::collections::HashMap;
use rusqlite::params;
use tauri::State;

use crate::commands::auth::{require_user, SessionState};
use crate::db::{get_setting_bool, set_setting, DbState};
use crate::error::AppResult;
use crate::models::{PrintJobInfo, WindowsPrinterInfo};
use crate::print::escpos::build_escpos_test_page;
use crate::print::queue::{enqueue_print_job, PrintQueue};
use crate::print::spool::list_windows_printers;
use crate::print::{is_drawer_kick_enabled, is_full_cut, load_restaurant_profile};

#[tauri::command]
pub fn list_printers() -> AppResult<Vec<WindowsPrinterInfo>> {
    Ok(list_windows_printers())
}

/// Save printer & label printer settings locally on this machine (so Client Lane PCs can configure their own USB printers).
#[tauri::command]
pub fn save_local_printer_settings(
    entries: HashMap<String, String>,
    db: State<'_, DbState>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    const ALLOWED: &[&str] = &[
        "printer_mode",
        "printer_name",
        "printer_ip",
        "printer_port",
        "printer_cut_mode",
        "cash_drawer_kick",
        "label_printer_mode",
        "label_printer_name",
        "label_width_mm",
        "label_height_mm",
        "lane_name",
        "network_mode",
    ];
    for (k, v) in &entries {
        if ALLOWED.contains(&k.as_str()) {
            set_setting(&conn, k, v.trim())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn test_print(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<i64> {
    let conn = db.lock_conn()?;
    if get_setting_bool(&conn, "setup_completed") {
        let _ = require_user(&conn, &session)?;
    }
    let profile = load_restaurant_profile(&conn);
    let full_cut = is_full_cut(&conn);
    let kick = is_drawer_kick_enabled(&conn);
    let bytes = build_escpos_test_page(&profile.name, full_cut, kick);
    let job_id = enqueue_print_job(&conn, "Test Print", &bytes)?;
    print_queue.notify();
    Ok(job_id)
}

#[tauri::command]
pub fn list_failed_print_jobs(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Vec<PrintJobInfo>> {
    let conn = db.lock_conn()?;
    let _ = require_user(&conn, &session)?;
    let mut stmt = conn.prepare(
        "SELECT id, kind, status, attempts, error, created_at
         FROM print_jobs WHERE status = 'failed' ORDER BY id DESC LIMIT 30",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(PrintJobInfo {
                id: r.get(0)?,
                kind: r.get(1)?,
                status: r.get(2)?,
                attempts: r.get(3)?,
                error: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();
    Ok(rows)
}

#[tauri::command]
pub fn retry_print_job(
    job_id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    let _ = require_user(&conn, &session)?;
    conn.execute(
        "UPDATE print_jobs SET status = 'pending', error = '' WHERE id = ?1",
        params![job_id],
    )?;
    print_queue.notify();
    Ok(())
}

#[tauri::command]
pub fn dismiss_print_job(
    job_id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    let _ = require_user(&conn, &session)?;
    conn.execute(
        "UPDATE print_jobs SET status = 'dismissed' WHERE id = ?1",
        params![job_id],
    )?;
    Ok(())
}
