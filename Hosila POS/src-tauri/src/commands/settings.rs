use std::collections::HashMap;

use rusqlite::{params, Connection};
use serde::Deserialize;
use tauri::State;

use crate::commands::auth::{
    hash_pin, list_all_roles, list_all_staff, load_staff_user, require_perm, verify_pin_hash,
    SessionState,
};
use crate::db::{now_iso, set_setting, write_audit, DbState};
use crate::error::{AppError, AppResult};
use crate::models::{AuditLogEntry, PaymentMethod, RoleWithPerms, StaffUser, TaxRule};

#[tauri::command]
pub fn save_settings(
    entries: HashMap<String, String>,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "settings")?;

    for (k, v) in &entries {
        if k == "setup_completed" || k == "order_seq" {
            continue;
        }
        set_setting(&conn, k, v.trim())?;
    }
    write_audit(
        &conn,
        "settings_update",
        "settings",
        "global",
        Some(user.id),
        None,
        &serde_json::json!({ "keys": entries.keys().collect::<Vec<_>>() }),
    )?;
    Ok(())
}

#[derive(Deserialize)]
pub struct SaveStaffInput {
    pub id: Option<i64>,
    pub name: String,
    pub role_id: i64,
    pub pin: Option<String>,
    pub can_login: bool,
    pub active: bool,
}

pub fn save_staff_conn(conn: &Connection, actor_id: i64, input: &SaveStaffInput) -> AppResult<StaffUser> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation("Staff name is required.".into()));
    }

    let pin_opt = input.pin.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if let Some(pin) = pin_opt {
        if pin.len() < 4 || pin.len() > 6 || !pin.chars().all(|c| c.is_ascii_digit()) {
            return Err(AppError::Validation("PIN must be 4 to 6 digits.".into()));
        }
        // H5: Ensure PIN is unique across all other active staff
        let exclude_id = input.id.unwrap_or(-1);
        let mut stmt = conn.prepare(
            "SELECT id, pin_hash FROM staff WHERE active = 1 AND pin_hash != '' AND id != ?1",
        )?;
        let existing_hashes: Vec<(i64, String)> = stmt
            .query_map(params![exclude_id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|r| r.ok())
            .collect();
        for (_other_id, h) in existing_hashes {
            if verify_pin_hash(pin, &h) {
                return Err(AppError::Validation(
                    "This PIN is already used by another active staff member. Choose a different PIN."
                        .into(),
                ));
            }
        }
    }

    let owner_role_id: i64 = conn.query_row(
        "SELECT id FROM roles WHERE name = 'Owner'",
        [],
        |r| r.get(0),
    )?;

    let id = if let Some(sid) = input.id {
        // H6: Prevent deactivating, demoting, or removing login from the last active Owner
        let (cur_role, cur_active, cur_login): (i64, bool, bool) = conn.query_row(
            "SELECT role_id, active, can_login FROM staff WHERE id = ?1",
            params![sid],
            |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0, r.get::<_, i64>(2)? != 0)),
        )?;
        let was_active_owner = cur_role == owner_role_id && cur_active && cur_login;
        let stays_active_owner = input.role_id == owner_role_id && input.active && input.can_login;
        if was_active_owner && !stays_active_owner {
            let other_owners: i64 = conn.query_row(
                "SELECT COUNT(*) FROM staff WHERE role_id = ?1 AND active = 1 AND can_login = 1 AND id != ?2",
                params![owner_role_id, sid],
                |r| r.get(0),
            )?;
            if other_owners == 0 {
                return Err(AppError::Conflict(
                    "Cannot deactivate, demote, or disable login on the last active Owner.".into(),
                ));
            }
        }

        // If enabling login on an existing staff member who had no PIN yet, require one
        if input.can_login && pin_opt.is_none() {
            let existing_hash: String = conn.query_row(
                "SELECT pin_hash FROM staff WHERE id = ?1",
                params![sid],
                |r| r.get(0),
            )?;
            if existing_hash.is_empty() {
                return Err(AppError::Validation(
                    "Set a 4–6 digit PIN to enable terminal login for this staff member.".into(),
                ));
            }
        }

        if let Some(pin) = pin_opt {
            let ph = hash_pin(pin)?;
            conn.execute(
                "UPDATE staff SET name = ?1, role_id = ?2, pin_hash = ?3, can_login = ?4, active = ?5 WHERE id = ?6",
                params![name, input.role_id, ph, if input.can_login { 1 } else { 0 }, if input.active { 1 } else { 0 }, sid],
            )?;
        } else {
            conn.execute(
                "UPDATE staff SET name = ?1, role_id = ?2, can_login = ?3, active = ?4 WHERE id = ?5",
                params![name, input.role_id, if input.can_login { 1 } else { 0 }, if input.active { 1 } else { 0 }, sid],
            )?;
        }
        sid
    } else {
        if input.can_login && pin_opt.is_none() {
            return Err(AppError::Validation(
                "A 4–6 digit PIN is required for staff who can log in.".into(),
            ));
        }
        let ph = if let Some(pin) = pin_opt {
            hash_pin(pin)?
        } else {
            String::new()
        };
        conn.execute(
            "INSERT INTO staff(name, role_id, pin_hash, can_login, active, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                name,
                input.role_id,
                ph,
                if input.can_login { 1 } else { 0 },
                if input.active { 1 } else { 0 },
                now_iso(),
            ],
        )?;
        conn.last_insert_rowid()
    };

    write_audit(
        conn,
        "staff_save",
        "staff",
        &id.to_string(),
        Some(actor_id),
        None,
        &serde_json::json!({ "name": name, "role_id": input.role_id, "can_login": input.can_login, "active": input.active }),
    )?;
    load_staff_user(conn, id)?.ok_or_else(|| AppError::NotFound("Staff not found.".into()))
}

#[tauri::command]
pub fn save_staff(
    input: SaveStaffInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<StaffUser> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "settings")?;
    save_staff_conn(&conn, user.id, &input)
}

#[tauri::command]
pub fn list_staff(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Vec<StaffUser>> {
    let conn = db.lock_conn()?;
    let _ = require_perm(&conn, &session, "settings")?;
    list_all_staff(&conn)
}

#[tauri::command]
pub fn update_role_permissions(
    role_id: i64,
    permissions: Vec<String>,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Vec<RoleWithPerms>> {
    let mut conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "settings")?;

    let role_name: String = conn.query_row(
        "SELECT name FROM roles WHERE id = ?1",
        params![role_id],
        |r| r.get(0),
    )?;
    if role_name == "Owner" {
        return Err(AppError::Validation("Owner permissions cannot be modified.".into()));
    }

    let tx = conn.transaction()?;
    tx.execute("DELETE FROM role_permissions WHERE role_id = ?1", params![role_id])?;
    for perm in &permissions {
        tx.execute(
            "INSERT OR IGNORE INTO role_permissions(role_id, perm) VALUES (?1, ?2)",
            params![role_id, perm.trim()],
        )?;
    }
    write_audit(
        &tx,
        "role_permissions_update",
        "role",
        &role_id.to_string(),
        Some(user.id),
        None,
        &serde_json::json!({ "role": role_name, "permissions": permissions }),
    )?;
    tx.commit()?;
    list_all_roles(&conn)
}

#[derive(Deserialize)]
pub struct SavePaymentMethodInput {
    pub id: Option<i64>,
    pub name: String,
    pub r#type: String,
    pub active: bool,
    pub sort: i64,
}

#[tauri::command]
pub fn save_payment_method(
    input: SavePaymentMethodInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<PaymentMethod> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "settings")?;

    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation("Payment method name is required.".into()));
    }
    let mtype = match input.r#type.trim().to_lowercase().as_str() {
        "cash" => "cash",
        "card" => "card",
        "transfer" => "transfer",
        "other" => "other",
        _ => return Err(AppError::Validation("Type must be cash, card, transfer, or other.".into())),
    };

    let id = if let Some(pid) = input.id {
        conn.execute(
            "UPDATE payment_methods SET name = ?1, type = ?2, active = ?3, sort = ?4 WHERE id = ?5",
            params![name, mtype, if input.active { 1 } else { 0 }, input.sort, pid],
        )?;
        pid
    } else {
        conn.execute(
            "INSERT INTO payment_methods(name, type, active, sort) VALUES (?1, ?2, ?3, ?4)",
            params![name, mtype, if input.active { 1 } else { 0 }, input.sort],
        )?;
        conn.last_insert_rowid()
    };

    write_audit(
        &conn,
        "payment_method_save",
        "payment_method",
        &id.to_string(),
        Some(user.id),
        None,
        &serde_json::json!({ "name": name, "type": mtype, "active": input.active }),
    )?;

    Ok(PaymentMethod {
        id,
        name: name.to_string(),
        r#type: mtype.to_string(),
        active: input.active,
        sort: input.sort,
    })
}

#[derive(Deserialize)]
pub struct SaveTaxInput {
    pub id: Option<i64>,
    pub name: String,
    pub rate_bp: i64,
    pub inclusive: bool,
    pub active: bool,
}

#[tauri::command]
pub fn save_tax(
    input: SaveTaxInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<TaxRule> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let user = require_perm(&conn, &session, "settings")?;

    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation("Tax name is required.".into()));
    }
    if input.rate_bp < 0 || input.rate_bp > 10_000 {
        return Err(AppError::Validation("Tax rate must be between 0% and 100%.".into()));
    }

    let id = if let Some(tid) = input.id {
        conn.execute(
            "UPDATE taxes SET name = ?1, rate_bp = ?2, inclusive = ?3, active = ?4 WHERE id = ?5",
            params![name, input.rate_bp, if input.inclusive { 1 } else { 0 }, if input.active { 1 } else { 0 }, tid],
        )?;
        tid
    } else {
        conn.execute(
            "INSERT INTO taxes(name, rate_bp, inclusive, active) VALUES (?1, ?2, ?3, ?4)",
            params![name, input.rate_bp, if input.inclusive { 1 } else { 0 }, if input.active { 1 } else { 0 }],
        )?;
        conn.last_insert_rowid()
    };

    write_audit(
        &conn,
        "tax_save",
        "tax",
        &id.to_string(),
        Some(user.id),
        None,
        &serde_json::json!({ "name": name, "rate_bp": input.rate_bp, "inclusive": input.inclusive, "active": input.active }),
    )?;

    Ok(TaxRule {
        id,
        name: name.to_string(),
        rate_bp: input.rate_bp,
        inclusive: input.inclusive,
        active: input.active,
    })
}

#[tauri::command]
pub fn delete_tax(
    id: i64,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    crate::license::require_writable_license(&conn)?;
    let _ = require_perm(&conn, &session, "settings")?;
    conn.execute("DELETE FROM taxes WHERE id = ?1", params![id])?;
    Ok(())
}

#[tauri::command]
pub fn list_audit_log(
    action: Option<String>,
    limit: Option<i64>,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<Vec<AuditLogEntry>> {
    let conn = db.lock_conn()?;
    let _ = require_perm(&conn, &session, "finance_reports")
        .or_else(|_| require_perm(&conn, &session, "settings"))?;

    let act = action.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let lim = limit.unwrap_or(200).clamp(1, 1000);
    let mut stmt = conn.prepare(
        "SELECT a.id, a.action, a.entity, a.entity_id, COALESCE(s1.name, ''), COALESCE(s2.name, ''),
                a.details_json, a.created_at
         FROM audit_log a
         LEFT JOIN staff s1 ON s1.id = a.by_id
         LEFT JOIN staff s2 ON s2.id = a.approved_by_id
         WHERE (?1 IS NULL OR a.action = ?1)
         ORDER BY a.id DESC LIMIT ?2",
    )?;
    let rows = stmt
        .query_map(params![act, lim], |r| {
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
    Ok(rows)
}
