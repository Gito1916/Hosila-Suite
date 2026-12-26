use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use argon2::{
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use rand_core::OsRng;
use rusqlite::{params, Connection, OptionalExtension};
use tauri::State;

use crate::db::{get_setting, get_setting_bool, now_iso, set_setting, write_audit, DbState};
use crate::error::{AppError, AppResult};
use crate::models::{
    AppBootstrap, Category, MenuItem, PaymentMethod, PrintJobInfo, RoleWithPerms, ShiftRecord,
    StaffUser, TaxRule,
};

#[derive(Default)]
struct PinGuard {
    consecutive_failures: u32,
    locked_until: Option<Instant>,
}

#[derive(Clone)]
pub struct SessionState {
    pub user_id: Arc<Mutex<Option<i64>>>,
    pub lan_sessions: Arc<Mutex<HashMap<String, (i64, String)>>>, // token -> (staff_id, lane_name)
    pin_guard: Arc<Mutex<PinGuard>>,
}

impl SessionState {
    pub fn new() -> Self {
        Self {
            user_id: Arc::new(Mutex::new(None)),
            lan_sessions: Arc::new(Mutex::new(HashMap::new())),
            pin_guard: Arc::new(Mutex::new(PinGuard::default())),
        }
    }

    pub fn create_lan_session(&self, staff_id: i64, lane_name: String) -> String {
        use rand_core::RngCore;
        let mut buf = [0u8; 24];
        rand_core::OsRng.fill_bytes(&mut buf);
        let tok: String = buf.iter().map(|b| format!("{b:02x}")).collect();
        if let Ok(mut map) = self.lan_sessions.lock() {
            map.insert(tok.clone(), (staff_id, lane_name));
        }
        tok
    }

    pub fn resolve_lan_session(&self, token: &str) -> Option<(i64, String)> {
        self.lan_sessions.lock().ok()?.get(token).cloned()
    }

    pub fn remove_lan_session(&self, token: &str) {
        if let Ok(mut map) = self.lan_sessions.lock() {
            map.remove(token);
        }
    }

    pub fn check_pin_lockout(&self) -> AppResult<()> {
        let mut guard = self
            .pin_guard
            .lock()
            .map_err(|_| AppError::Conflict("Auth lock error".into()))?;
        if let Some(until) = guard.locked_until {
            let now = Instant::now();
            if now < until {
                let secs = (until - now).as_secs().max(1);
                return Err(AppError::Forbidden(format!(
                    "Too many failed PIN attempts. Wait {} seconds and try again.",
                    secs
                )));
            }
            guard.locked_until = None;
        }
        Ok(())
    }

    pub fn record_pin_failure(&self) -> Option<u64> {
        let Ok(mut guard) = self.pin_guard.lock() else {
            return None;
        };
        guard.consecutive_failures += 1;
        if guard.consecutive_failures >= 5 {
            let extra = (guard.consecutive_failures - 5).min(4);
            let secs = (30u64 << extra).min(300);
            guard.locked_until = Some(Instant::now() + Duration::from_secs(secs));
            return Some(secs);
        }
        None
    }

    pub fn reset_pin_failures(&self) {
        if let Ok(mut guard) = self.pin_guard.lock() {
            guard.consecutive_failures = 0;
            guard.locked_until = None;
        }
    }
}

pub fn hash_pin(pin: &str) -> AppResult<String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(pin.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| AppError::Validation(format!("Failed to hash PIN: {}", e)))
}

pub fn verify_pin_hash(pin: &str, hash: &str) -> bool {
    if hash.is_empty() {
        return false;
    }
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(pin.as_bytes(), &parsed)
        .is_ok()
}

pub fn load_staff_user(conn: &Connection, staff_id: i64) -> AppResult<Option<StaffUser>> {
    let row = conn
        .query_row(
            "SELECT s.id, s.name, s.role_id, r.name, s.can_login, s.active, s.created_at
             FROM staff s JOIN roles r ON r.id = s.role_id
             WHERE s.id = ?1",
            params![staff_id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)? != 0,
                    r.get::<_, i64>(5)? != 0,
                    r.get::<_, String>(6)?,
                ))
            },
        )
        .optional()?;

    let Some((id, name, role_id, role_name, can_login, active, created_at)) = row else {
        return Ok(None);
    };

    let mut stmt = conn.prepare("SELECT perm FROM role_permissions WHERE role_id = ?1 ORDER BY perm")?;
    let permissions: Vec<String> = stmt
        .query_map(params![role_id], |r| r.get(0))?
        .filter_map(|r| r.ok())
        .collect();

    Ok(Some(StaffUser {
        id,
        name,
        role_id,
        role_name,
        can_login,
        active,
        permissions,
        created_at,
    }))
}

pub fn require_user(conn: &Connection, session: &SessionState) -> AppResult<StaffUser> {
    let uid = *session
        .user_id
        .lock()
        .map_err(|_| AppError::Unauthorized("Session lock error".into()))?;
    let Some(id) = uid else {
        return Err(AppError::Unauthorized("Please sign in with your PIN.".into()));
    };
    let user = load_staff_user(conn, id)?
        .ok_or_else(|| AppError::Unauthorized("Staff account not found.".into()))?;
    if !user.active || !user.can_login {
        return Err(AppError::Unauthorized("Staff account is inactive.".into()));
    }
    Ok(user)
}

pub fn require_perm(conn: &Connection, session: &SessionState, perm: &str) -> AppResult<StaffUser> {
    let user = require_user(conn, session)?;
    if user.role_name == "Owner" || user.permissions.iter().any(|p| p == perm) {
        Ok(user)
    } else {
        Err(AppError::Forbidden(format!(
            "You do not have permission '{}'.",
            perm
        )))
    }
}

pub fn verify_approver_pin_conn(
    conn: &Connection,
    pin: &str,
    required_perm: &str,
    by_user_id: Option<i64>,
    session: Option<&SessionState>,
) -> AppResult<StaffUser> {
    if let Some(s) = session {
        s.check_pin_lockout()?;
    }
    let trimmed = pin.trim();
    if trimmed.is_empty() {
        return Err(AppError::Forbidden("Approver PIN is required.".into()));
    }
    let mut stmt = conn.prepare(
        "SELECT s.id, s.pin_hash, r.name
         FROM staff s
         JOIN roles r ON r.id = s.role_id
         WHERE s.active = 1 AND s.pin_hash != ''",
    )?;
    let candidates: Vec<(i64, String, String)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .filter_map(|r| r.ok())
        .collect();

    for (sid, phash, role_name) in candidates {
        if verify_pin_hash(trimmed, &phash) {
            if let Some(user) = load_staff_user(conn, sid)? {
                if role_name == "Owner" || user.permissions.iter().any(|p| p == required_perm) {
                    if let Some(s) = session {
                        s.reset_pin_failures();
                    }
                    return Ok(user);
                }
            }
        }
    }

    let lockout = session.and_then(|s| s.record_pin_failure());
    let _ = write_audit(
        conn,
        "pin_approval_failed",
        "auth",
        required_perm,
        by_user_id,
        None,
        &serde_json::json!({ "required_perm": required_perm, "lockout_secs": lockout }),
    );
    if let Some(secs) = lockout {
        return Err(AppError::Forbidden(format!(
            "Too many failed PIN attempts. Locked for {} seconds.",
            secs
        )));
    }
    Err(AppError::Forbidden(
        "Invalid approver PIN or insufficient permissions.".into(),
    ))
}

pub fn list_all_staff(conn: &Connection) -> AppResult<Vec<StaffUser>> {
    let mut stmt = conn.prepare("SELECT id FROM staff ORDER BY active DESC, name ASC")?;
    let ids: Vec<i64> = stmt
        .query_map([], |r| r.get(0))?
        .filter_map(|r| r.ok())
        .collect();
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(u) = load_staff_user(conn, id)? {
            out.push(u);
        }
    }
    Ok(out)
}

pub fn list_all_roles(conn: &Connection) -> AppResult<Vec<RoleWithPerms>> {
    let mut stmt = conn.prepare("SELECT id, name FROM roles ORDER BY id ASC")?;
    let roles: Vec<(i64, String)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .filter_map(|r| r.ok())
        .collect();
    let mut out = Vec::with_capacity(roles.len());
    for (id, name) in roles {
        let mut pstmt = conn.prepare("SELECT perm FROM role_permissions WHERE role_id = ?1 ORDER BY perm")?;
        let permissions: Vec<String> = pstmt
            .query_map(params![id], |r| r.get(0))?
            .filter_map(|r| r.ok())
            .collect();
        out.push(RoleWithPerms {
            id,
            name,
            permissions,
        });
    }
    Ok(out)
}

pub fn load_active_shift_for_lane(conn: &Connection, lane_name: &str) -> AppResult<Option<ShiftRecord>> {
    let lane = if lane_name.trim().is_empty() { "Main Till" } else { lane_name.trim() };
    conn.query_row(
        "SELECT sh.id, sh.lane_name, sh.opened_by_id, s1.name, sh.opened_at, sh.opening_float,
                sh.closed_by_id, COALESCE(s2.name, ''), sh.closed_at, sh.counted_cash, sh.expected_cash, sh.notes
         FROM shifts sh
         JOIN staff s1 ON s1.id = sh.opened_by_id
         LEFT JOIN staff s2 ON s2.id = sh.closed_by_id
         WHERE sh.closed_at IS NULL AND sh.lane_name = ?1
         ORDER BY sh.id DESC LIMIT 1",
        params![lane],
        |r| {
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
        },
    )
    .optional()
    .map_err(Into::into)
}

pub fn load_active_shift(conn: &Connection) -> AppResult<Option<ShiftRecord>> {
    let lane = get_setting(conn, "lane_name");
    load_active_shift_for_lane(conn, &lane)
}

pub fn build_bootstrap_conn(conn: &Connection, lane_override: Option<&str>) -> AppResult<AppBootstrap> {
    let mut settings = HashMap::new();
    {
        let mut stmt = conn.prepare("SELECT key, value FROM settings")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for r in rows.flatten() {
            settings.insert(r.0, r.1);
        }
    }

    let setup_completed = get_setting_bool(conn, "setup_completed");
    let staff = list_all_staff(conn)?;
    let roles = list_all_roles(conn)?;

    let mut pm_stmt = conn.prepare("SELECT id, name, type, active, sort FROM payment_methods ORDER BY sort ASC, id ASC")?;
    let payment_methods: Vec<PaymentMethod> = pm_stmt
        .query_map([], |r| {
            Ok(PaymentMethod {
                id: r.get(0)?,
                name: r.get(1)?,
                r#type: r.get(2)?,
                active: r.get::<_, i64>(3)? != 0,
                sort: r.get(4)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();

    let mut tx_stmt = conn.prepare("SELECT id, name, rate_bp, inclusive, active FROM taxes ORDER BY id ASC")?;
    let taxes: Vec<TaxRule> = tx_stmt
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

    let mut cat_stmt = conn.prepare("SELECT id, name, type, sort, active FROM categories ORDER BY type ASC, sort ASC, name ASC")?;
    let categories: Vec<Category> = cat_stmt
        .query_map([], |r| {
            Ok(Category {
                id: r.get(0)?,
                name: r.get(1)?,
                r#type: r.get(2)?,
                sort: r.get(3)?,
                active: r.get::<_, i64>(4)? != 0,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();

    // Batch-load all item_barcodes into a map for O(1) attachment
    let mut bc_map: HashMap<i64, Vec<crate::models::ItemBarcode>> = HashMap::new();
    {
        let mut bstmt = conn.prepare(
            "SELECT id, menu_item_id, barcode, pack_qty, pack_price, label FROM item_barcodes ORDER BY pack_qty ASC, id ASC",
        )?;
        let rows = bstmt.query_map([], |r| {
            Ok(crate::models::ItemBarcode {
                id: r.get(0)?,
                menu_item_id: r.get(1)?,
                barcode: r.get(2)?,
                pack_qty: r.get(3)?,
                pack_price: r.get(4)?,
                label: r.get(5)?,
            })
        })?;
        for bc in rows.flatten() {
            bc_map.entry(bc.menu_item_id).or_default().push(bc);
        }
    }

    let mut item_stmt = conn.prepare(
        "SELECT m.id, m.category_id, COALESCE(c.name, 'Uncategorised'), m.type, m.name,
                m.sku, m.plu, m.sold_by, m.unit, m.price, m.cost, m.track_stock,
                m.stock_qty, m.low_stock_at, m.available, m.sort
         FROM menu_items m
         LEFT JOIN categories c ON c.id = m.category_id
         WHERE m.archived = 0
         ORDER BY m.type ASC, m.sort ASC, m.name ASC",
    )?;
    let menu_items: Vec<MenuItem> = item_stmt
        .query_map([], |r| {
            let id: i64 = r.get(0)?;
            Ok(MenuItem {
                id,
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
        })?
        .filter_map(|r| r.ok())
        .map(|mut m| {
            if let Some(bcs) = bc_map.remove(&m.id) {
                m.barcodes = bcs;
            }
            m
        })
        .collect();

    let lane = lane_override
        .filter(|s| !s.trim().is_empty())
        .map(String::from)
        .unwrap_or_else(|| get_setting(conn, "lane_name"));
    let active_shift = load_active_shift_for_lane(conn, &lane)?;

    let mut pj_stmt = conn.prepare(
        "SELECT id, kind, status, attempts, error, created_at
         FROM print_jobs WHERE status = 'failed' ORDER BY id DESC LIMIT 20",
    )?;
    let failed_print_jobs: Vec<PrintJobInfo> = pj_stmt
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

    let license = crate::license::get_license_status_conn(conn)?;

    Ok(AppBootstrap {
        setup_completed,
        license,
        settings,
        staff,
        roles,
        payment_methods,
        taxes,
        categories,
        menu_items,
        active_shift,
        failed_print_jobs,
    })
}

#[tauri::command]
pub fn get_bootstrap(db: State<'_, DbState>) -> AppResult<AppBootstrap> {
    let conn = db.lock_conn()?;
    build_bootstrap_conn(&conn, None)
}

#[derive(serde::Deserialize)]
pub struct FirstRunInput {
    pub restaurant_name: String,
    pub restaurant_address: Option<String>,
    pub restaurant_phone: Option<String>,
    pub business_mode: Option<String>,
    pub lane_name: Option<String>,
    pub owner_name: String,
    pub owner_pin: String,
    pub waiter_names: Option<Vec<String>>,
    pub printer_mode: String,
    pub printer_name: Option<String>,
    pub printer_ip: Option<String>,
    pub printer_port: Option<String>,
}

#[tauri::command]
pub fn complete_first_run(
    input: FirstRunInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<StaffUser> {
    let rname = input.restaurant_name.trim();
    let oname = input.owner_name.trim();
    let pin = input.owner_pin.trim();

    if rname.is_empty() {
        return Err(AppError::Validation("Restaurant name is required.".into()));
    }
    if oname.is_empty() {
        return Err(AppError::Validation("Owner name is required.".into()));
    }
    if pin.len() < 4 || pin.len() > 6 || !pin.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::Validation("Owner PIN must be 4 to 6 digits.".into()));
    }

    let conn = db.lock_conn()?;
    if get_setting_bool(&conn, "setup_completed") {
        return Err(AppError::Conflict("Initial setup is already completed.".into()));
    }

    let owner_role_id: i64 = conn.query_row(
        "SELECT id FROM roles WHERE name = 'Owner'",
        [],
        |r| r.get(0),
    )?;
    let waiter_role_id: i64 = conn.query_row(
        "SELECT id FROM roles WHERE name = 'Waiter'",
        [],
        |r| r.get(0),
    )?;
    let pin_hash = hash_pin(pin)?;
    let now = now_iso();
    conn.execute(
        "INSERT INTO staff(name, role_id, pin_hash, can_login, active, created_at)
         VALUES (?1, ?2, ?3, 1, 1, ?4)",
        params![oname, owner_role_id, pin_hash, now],
    )?;
    let owner_id = conn.last_insert_rowid();

    // Optional initial waiters so the till can sell immediately
    if let Some(waiters) = input.waiter_names {
        for w in waiters {
            let wn = w.trim();
            if !wn.is_empty() {
                conn.execute(
                    "INSERT INTO staff(name, role_id, pin_hash, can_login, active, created_at)
                     VALUES (?1, ?2, '', 0, 1, ?3)",
                    params![wn, waiter_role_id, now],
                )?;
            }
        }
    }

    set_setting(&conn, "restaurant_name", rname)?;
    if let Some(bm) = input.business_mode.as_deref() {
        let mode_val = match bm.trim().to_lowercase().as_str() {
            "retail" => "retail",
            "hybrid" => "hybrid",
            _ => "restaurant",
        };
        set_setting(&conn, "business_mode", mode_val)?;
    }
    if let Some(ln) = input.lane_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        set_setting(&conn, "lane_name", ln)?;
    }
    if let Some(addr) = input.restaurant_address {
        set_setting(&conn, "restaurant_address", addr.trim())?;
    }
    if let Some(phone) = input.restaurant_phone {
        set_setting(&conn, "restaurant_phone", phone.trim())?;
    }
    let mode = match input.printer_mode.trim().to_lowercase().as_str() {
        "lan" => "lan",
        "none" => "none",
        _ => "windows",
    };
    set_setting(&conn, "printer_mode", mode)?;
    if let Some(pname) = input.printer_name {
        set_setting(&conn, "printer_name", pname.trim())?;
    }
    if let Some(pip) = input.printer_ip {
        set_setting(&conn, "printer_ip", pip.trim())?;
    }
    if let Some(pport) = input.printer_port {
        set_setting(&conn, "printer_port", pport.trim())?;
    }
    set_setting(&conn, "setup_completed", "1")?;

    write_audit(
        &conn,
        "first_run_setup",
        "system",
        "1",
        Some(owner_id),
        None,
        &serde_json::json!({ "restaurant_name": rname, "owner": oname }),
    )?;

    *session
        .user_id
        .lock()
        .map_err(|_| AppError::Conflict("Session lock error".into()))? = Some(owner_id);
    load_staff_user(&conn, owner_id)?
        .ok_or_else(|| AppError::NotFound("Owner user could not be loaded.".into()))
}

pub fn authenticate_pin_conn(
    conn: &Connection,
    session: &SessionState,
    staff_id: Option<i64>,
    pin: &str,
) -> AppResult<StaffUser> {
    session.check_pin_lockout()?;
    let trimmed = pin.trim();
    if trimmed.is_empty() {
        return Err(AppError::Unauthorized("Enter your PIN.".into()));
    }

    let candidates: Vec<(i64, String)> = if let Some(sid) = staff_id {
        let mut stmt = conn.prepare(
            "SELECT id, pin_hash FROM staff WHERE id = ?1 AND active = 1 AND can_login = 1",
        )?;
        let rows: Vec<(i64, String)> = stmt
            .query_map(params![sid], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|r| r.ok())
            .collect();
        rows
    } else {
        let mut stmt = conn.prepare(
            "SELECT id, pin_hash FROM staff WHERE active = 1 AND can_login = 1 AND pin_hash != ''",
        )?;
        let rows: Vec<(i64, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|r| r.ok())
            .collect();
        rows
    };

    for (sid, phash) in candidates {
        if verify_pin_hash(trimmed, &phash) {
            let user = load_staff_user(conn, sid)?
                .ok_or_else(|| AppError::Unauthorized("Staff not found.".into()))?;
            session.reset_pin_failures();
            let _ = get_setting(conn, "restaurant_name");
            return Ok(user);
        }
    }

    if let Some(secs) = session.record_pin_failure() {
        let _ = write_audit(
            conn,
            "pin_login_lockout",
            "auth",
            &staff_id.map(|s| s.to_string()).unwrap_or_else(|| "any".into()),
            None,
            None,
            &serde_json::json!({ "lockout_secs": secs }),
        );
        return Err(AppError::Forbidden(format!(
            "Too many wrong PIN attempts. Locked for {} seconds.",
            secs
        )));
    }

    Err(AppError::Unauthorized("Incorrect PIN.".into()))
}

#[tauri::command]
pub fn login_pin(
    staff_id: Option<i64>,
    pin: String,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<StaffUser> {
    let conn = db.lock_conn()?;
    let user = authenticate_pin_conn(&conn, &session, staff_id, &pin)?;
    *session
        .user_id
        .lock()
        .map_err(|_| AppError::Conflict("Session lock error".into()))? = Some(user.id);
    Ok(user)
}

#[tauri::command]
pub fn logout(session: State<'_, SessionState>) -> AppResult<()> {
    *session
        .user_id
        .lock()
        .map_err(|_| AppError::Conflict("Session lock error".into()))? = None;
    Ok(())
}

#[tauri::command]
pub fn get_current_user(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Option<StaffUser>> {
    let uid = *session
        .user_id
        .lock()
        .map_err(|_| AppError::Conflict("Session lock error".into()))?;
    let Some(id) = uid else {
        return Ok(None);
    };
    let conn = db.lock_conn()?;
    load_staff_user(&conn, id)
}

#[tauri::command]
pub fn check_approver_pin(
    pin: String,
    perm: String,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<StaffUser> {
    let conn = db.lock_conn()?;
    let user = require_user(&conn, &session)?;
    verify_approver_pin_conn(&conn, &pin, &perm, Some(user.id), Some(&session))
}
