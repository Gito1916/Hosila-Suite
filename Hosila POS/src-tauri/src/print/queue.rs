use std::path::PathBuf;
use std::sync::mpsc::{self, Sender};
use std::thread;

use chrono::{Duration, Local};
use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::db::{configure_connection, get_setting, now_iso};
use crate::error::{AppError, AppResult};
use crate::print::spool::{send_raw_tcp, send_raw_windows_printer};

#[derive(Debug, Clone, Serialize)]
pub struct PrintJobStatusEvent {
    pub id: i64,
    pub kind: String,
    pub status: String,
    pub error: String,
}

pub struct PrintQueue {
    tx: Sender<()>,
}

impl PrintQueue {
    pub fn start(db_path: PathBuf, app: AppHandle) -> Self {
        let (tx, rx) = mpsc::channel::<()>();
        thread::spawn(move || {
            let Ok(conn) = Connection::open(&db_path) else {
                return;
            };
            let _ = configure_connection(&conn);
            // Prune sent/dismissed print jobs older than 7 days so the DB stays tiny
            let cutoff = (Local::now() - Duration::days(7))
                .format("%Y-%m-%dT%H:%M:%S")
                .to_string();
            let _ = conn.execute(
                "DELETE FROM print_jobs WHERE status IN ('sent', 'dismissed') AND created_at < ?1",
                params![cutoff],
            );

            process_pending(&conn, &app);
            while rx.recv().is_ok() {
                while rx.try_recv().is_ok() {}
                process_pending(&conn, &app);
            }
        });
        Self { tx }
    }

    pub fn notify(&self) {
        let _ = self.tx.send(());
    }
}

/// M9: When printer_mode == 'none', skip enqueueing so venues running without a
/// printer never accumulate failed print jobs or nagging error toasts.
pub fn enqueue_print_job(conn: &Connection, kind: &str, payload: &[u8]) -> AppResult<i64> {
    if get_setting(conn, "printer_mode").trim().eq_ignore_ascii_case("none") {
        return Ok(0);
    }
    conn.execute(
        "INSERT INTO print_jobs(kind, payload, status, attempts, error, created_at)
         VALUES (?1, ?2, 'pending', 0, '', ?3)",
        params![kind, payload, now_iso()],
    )?;
    Ok(conn.last_insert_rowid())
}

fn dispatch_bytes(conn: &Connection, kind: &str, data: &[u8]) -> AppResult<()> {
    let mode = get_setting(conn, "printer_mode");
    match mode.trim().to_lowercase().as_str() {
        "none" => Ok(()),
        "lan" | "tcp" => {
            let ip = get_setting(conn, "printer_ip");
            if ip.trim().is_empty() {
                return Err(AppError::Print("No LAN printer IP configured in Settings.".into()));
            }
            let port: u16 = get_setting(conn, "printer_port")
                .trim()
                .parse()
                .unwrap_or(9100);
            send_raw_tcp(&ip, port, data)
        }
        _ => {
            let name = get_setting(conn, "printer_name");
            send_raw_windows_printer(&name, data, &format!("Hosila POS - {}", kind))
        }
    }
}

fn process_pending(conn: &Connection, app: &AppHandle) {
    let mut stmt = match conn.prepare(
        "SELECT id, kind, payload FROM print_jobs WHERE status = 'pending' ORDER BY id ASC",
    ) {
        Ok(s) => s,
        Err(_) => return,
    };

    let jobs: Vec<(i64, String, Vec<u8>)> = match stmt.query_map([], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?))
    }) {
        Ok(rows) => rows.filter_map(|r| r.ok()).collect(),
        Err(_) => return,
    };
    drop(stmt);

    for (id, kind, payload) in jobs {
        match dispatch_bytes(conn, &kind, &payload) {
            Ok(()) => {
                let _ = conn.execute(
                    "UPDATE print_jobs SET status = 'sent', attempts = attempts + 1, error = '' WHERE id = ?1",
                    params![id],
                );
                let _ = app.emit(
                    "print-job-status",
                    PrintJobStatusEvent {
                        id,
                        kind,
                        status: "sent".into(),
                        error: String::new(),
                    },
                );
            }
            Err(err) => {
                let msg = err.to_string();
                let _ = conn.execute(
                    "UPDATE print_jobs SET status = 'failed', attempts = attempts + 1, error = ?2 WHERE id = ?1",
                    params![id, msg],
                );
                let _ = app.emit(
                    "print-job-status",
                    PrintJobStatusEvent {
                        id,
                        kind,
                        status: "failed".into(),
                        error: msg,
                    },
                );
            }
        }
    }
}
