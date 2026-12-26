use tauri::State;

use crate::commands::auth::{load_staff_user, require_perm, SessionState};
use crate::db::DbState;
use crate::error::AppResult;
use crate::license::{
    activate_license_with_key, default_verifying_key, get_license_status_conn, machine_id,
    start_offline_trial_conn,
};
use crate::models::LicenseStatus;

#[tauri::command]
pub fn get_license_status(db: State<'_, DbState>) -> AppResult<LicenseStatus> {
    let conn = db.lock_conn()?;
    get_license_status_conn(&conn)
}

#[tauri::command]
pub fn start_offline_trial(db: State<'_, DbState>) -> AppResult<LicenseStatus> {
    let conn = db.lock_conn()?;
    start_offline_trial_conn(&conn)
}

#[tauri::command]
pub fn activate_license(
    key: String,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<LicenseStatus> {
    let conn = db.lock_conn()?;
    let current = get_license_status_conn(&conn)?;

    // Allow activation without login on the Activation Gate (unlicensed / read-only expired / invalid).
    // Once active or in trial/grace and signed in, changing or renewing a key requires 'settings' (Owner) permission.
    let (actor_id, actor_name) = if !current.read_only {
        let user = require_perm(&conn, &session, "settings")?;
        (Some(user.id), user.name)
    } else {
        let uid = session.user_id.lock().ok().and_then(|g| *g);
        if let Some(id) = uid {
            if let Some(u) = load_staff_user(&conn, id)? {
                (Some(u.id), u.name)
            } else {
                (None, "Activation Gate".to_string())
            }
        } else {
            (None, "Activation Gate".to_string())
        }
    };

    let vk = default_verifying_key()?;
    let mid = machine_id();
    activate_license_with_key(&conn, &key, actor_id, &actor_name, &vk, &mid)
}
