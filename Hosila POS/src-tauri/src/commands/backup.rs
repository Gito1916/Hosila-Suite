use std::path::{Path, PathBuf};

use chrono::Local;
use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::commands::auth::{require_perm, verify_approver_pin_conn, SessionState};
use crate::db::{configure_connection, get_setting, get_setting_i64, write_audit, DbState};
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize)]
pub struct BackupFileInfo {
    pub filename: String,
    pub path: String,
    pub size_bytes: u64,
    pub created_at: String,
}

pub fn resolve_backup_dir(conn: &Connection, default_data_dir: &Path) -> PathBuf {
    let configured = get_setting(conn, "backup_dir");
    if configured.trim().is_empty() {
        default_data_dir.join("backups")
    } else {
        PathBuf::from(configured.trim())
    }
}

pub fn is_hosila_backup_file(path: &Path, tag_filter: Option<&str>) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if !name.ends_with(".db") {
        return false;
    }
    match tag_filter {
        Some(tag) => name.starts_with(&format!("hosila_pos_{}_", tag)),
        None => name.starts_with("hosila_pos_"),
    }
}

pub fn create_backup_conn(conn: &Connection, default_data_dir: &Path, tag: &str) -> AppResult<BackupFileInfo> {
    let dir = resolve_backup_dir(conn, default_data_dir);
    std::fs::create_dir_all(&dir)?;

    let ts = Local::now().format("%Y%m%d_%H%M%S").to_string();
    let filename = format!("hosila_pos_{}_{}.db", tag, ts);
    let dest = dir.join(&filename);
    let dest_str = dest.to_string_lossy().to_string();

    // WAL-safe atomic SQLite snapshot via VACUUM INTO
    let escaped = dest_str.replace('\'', "''");
    conn.execute(&format!("VACUUM INTO '{}'", escaped), [])?;

    // H1 & M4: Rotate strictly hosila_pos_<tag>_*.db per tag so foreign .db files
    // are never touched and close/manual backups never evict daily backups.
    let daily_keep = get_setting_i64(conn, "backup_keep_count", 14).max(1) as usize;
    let keep = match tag {
        "daily" => daily_keep,
        "manual" => daily_keep.max(10),
        "on_close" => 5,
        "pre_restore" => 5,
        _ => daily_keep,
    };
    rotate_backups_for_tag(&dir, tag, keep);

    let meta = std::fs::metadata(&dest)?;
    Ok(BackupFileInfo {
        filename,
        path: dest_str,
        size_bytes: meta.len(),
        created_at: Local::now().format("%Y-%m-%dT%H:%M:%S").to_string(),
    })
}

pub fn rotate_backups_for_tag(dir: &Path, tag: &str, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(PathBuf, std::time::SystemTime)> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if is_hosila_backup_file(&p, Some(tag)) {
                let m = e.metadata().ok()?.modified().ok()?;
                Some((p, m))
            } else {
                None
            }
        })
        .collect();
    files.sort_by(|a, b| b.1.cmp(&a.1));
    for (old_path, _) in files.into_iter().skip(keep) {
        let _ = std::fs::remove_file(old_path);
    }
}

pub fn ensure_daily_backup_conn(conn: &Connection, default_data_dir: &Path) {
    if !crate::db::get_setting_bool(conn, "setup_completed") {
        return;
    }
    let dir = resolve_backup_dir(conn, default_data_dir);
    let today_prefix = format!("hosila_pos_daily_{}", Local::now().format("%Y%m%d"));
    let already_today = std::fs::read_dir(&dir)
        .ok()
        .map(|entries| {
            entries.flatten().any(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with(&today_prefix)
            })
        })
        .unwrap_or(false);
    if !already_today {
        let _ = create_backup_conn(conn, default_data_dir, "daily");
    }
}

#[tauri::command]
pub fn backup_now(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<BackupFileInfo> {
    let conn = db.lock_conn()?;
    let user = require_perm(&conn, &session, "settings")?;
    let info = create_backup_conn(&conn, &db.data_dir, "manual")?;
    write_audit(
        &conn,
        "backup_create",
        "system",
        &info.filename,
        Some(user.id),
        None,
        &serde_json::json!({ "path": info.path, "size": info.size_bytes }),
    )?;
    Ok(info)
}

#[tauri::command]
pub fn list_backups(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Vec<BackupFileInfo>> {
    let conn = db.lock_conn()?;
    let _ = require_perm(&conn, &session, "settings")?;
    let dir = resolve_backup_dir(&conn, &db.data_dir);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !is_hosila_backup_file(&path, None) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let created_at = meta
            .modified()
            .ok()
            .map(|t| {
                let dt: chrono::DateTime<Local> = t.into();
                dt.format("%Y-%m-%dT%H:%M:%S").to_string()
            })
            .unwrap_or_default();
        out.push(BackupFileInfo {
            filename: path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string(),
            path: path.to_string_lossy().to_string(),
            size_bytes: meta.len(),
            created_at,
        });
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(out)
}

#[tauri::command]
pub fn restore_backup(
    backup_path: String,
    owner_pin: String,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<()> {
    let src = PathBuf::from(backup_path.trim());
    if !src.exists() || !src.is_file() {
        return Err(AppError::NotFound("Backup file not found.".into()));
    }
    let mut conn = db.lock_conn()?;
    let actor_id = session.user_id.lock().ok().and_then(|g| *g);
    let approver = verify_approver_pin_conn(&conn, &owner_pin, "settings", actor_id, Some(&session))?;
    if approver.role_name != "Owner" {
        return Err(AppError::Forbidden("Only an Owner PIN can restore a backup.".into()));
    }

    // Validate the candidate backup file is a readable SQLite DB with our tables
    {
        let check = Connection::open(&src)?;
        let count: i64 = check
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('settings','staff','orders')",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if count < 3 {
            return Err(AppError::Validation("Selected file is not a valid Hosila POS backup.".into()));
        }
    }

    // Take a safety snapshot first
    let _ = create_backup_conn(&conn, &db.data_dir, "pre_restore");

    // Copy over live DB safely using SQLite online backup API
    let src_conn = Connection::open(&src)?;
    {
        let backup = rusqlite::backup::Backup::new(&src_conn, &mut conn)?;
        backup.run_to_completion(100, std::time::Duration::from_millis(10), None)?;
    }
    configure_connection(&conn)?;
    crate::db::run_migrations(&conn)?;
    write_audit(
        &conn,
        "backup_restore",
        "system",
        &src.file_name().and_then(|n| n.to_str()).unwrap_or(""),
        Some(approver.id),
        Some(approver.id),
        &serde_json::json!({ "source": backup_path }),
    )?;
    let _ = conn.execute("PRAGMA wal_checkpoint(TRUNCATE)", params![]);
    Ok(())
}
