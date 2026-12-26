use std::sync::OnceLock;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::db::write_audit;
use crate::error::{AppError, AppResult};
use crate::models::LicenseStatus;

pub const TRIAL_DAYS: i64 = 14;
pub const GRACE_DAYS: i64 = 30;
pub const CURRENT_PRODUCT_ID: &str = "hosila-pos";
pub const CURRENT_PRODUCT_NAME: &str = "Hosila POS";

/// Embedded Hosila Suite Master Ed25519 verifying key (`hosila-master-public.pem`).
/// Private signing key stays strictly inside `Hosila KeyGen`.
pub const HOSILA_PUBLIC_KEY_BYTES: [u8; 32] = [
    0x47, 0x6e, 0xd7, 0x54, 0x0c, 0x59, 0x10, 0x57, 0x0e, 0xcf, 0xd7, 0x92, 0x16, 0x44, 0x7e, 0x5b,
    0xa0, 0xdd, 0x45, 0x6e, 0x05, 0x01, 0x92, 0x91, 0xaa, 0x3b, 0x6d, 0xc3, 0x81, 0x22, 0x5f, 0x33,
];

/// Exact payload schema issued by `Hosila KeyGen` (`HSL1.<b64url(json)>.<b64url(sig)>`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LicensePayload {
    #[serde(default = "default_version")]
    pub v: u32,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub product: Option<String>,
    #[serde(rename = "type")]
    pub license_type: String, // "commercial" | "master"
    #[serde(rename = "machineId")]
    pub machine_id: String, // "HSLA-XXXX-XXXX-XXXX" or "*" (master only)
    #[serde(rename = "hotelName")]
    pub hotel_name: String,
    #[serde(rename = "issuedAt")]
    pub issued_at: String,
    #[serde(rename = "expiresAt")]
    pub expires_at: Option<String>,
}

fn default_version() -> u32 {
    1
}

fn node_compatible_arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "x86" => "ia32",
        "aarch64" => "arm64",
        other => other,
    }
}

fn read_windows_machine_guid() -> Option<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = std::process::Command::new("reg")
            .args([
                "query",
                r"HKLM\SOFTWARE\Microsoft\Cryptography",
                "/v",
                "MachineGuid",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        for line in stdout.lines() {
            if line.contains("MachineGuid") {
                if let Some(val) = line.split_whitespace().last() {
                    let clean = val.trim().to_ascii_lowercase();
                    if !clean.is_empty() {
                        return Some(clean);
                    }
                }
            }
        }
    }
    None
}

static CACHED_MACHINE_ID: OnceLock<String> = OnceLock::new();

/// Computes the exact Hosila Suite Host PC Machine ID (`HSLA-XXXX-XXXX-XXXX`),
/// matching `Hosila KeyGen`, `Hosila PMS`, and `Hosila IMS` character-for-character.
pub fn machine_id() -> String {
    CACHED_MACHINE_ID
        .get_or_init(|| {
            let arch = node_compatible_arch();
            let seed = if let Some(win_guid) = read_windows_machine_guid() {
                format!("hosila-win-v1|{win_guid}|{arch}")
            } else {
                let host = std::env::var("COMPUTERNAME")
                    .or_else(|_| std::env::var("HOSTNAME"))
                    .unwrap_or_else(|_| "hosila-host".to_string())
                    .to_ascii_lowercase();
                let cpu = std::env::var("PROCESSOR_IDENTIFIER")
                    .unwrap_or_default()
                    .trim()
                    .to_ascii_lowercase();
                format!("hosila-gen-v1|{host}|{arch}|{cpu}|")
            };

            let digest = Sha256::digest(seed.as_bytes());
            let hex: String = digest.iter().take(6).map(|b| format!("{b:02X}")).collect();
            format!("HSLA-{}-{}-{}", &hex[0..4], &hex[4..8], &hex[8..12])
        })
        .clone()
}

pub fn default_verifying_key() -> AppResult<VerifyingKey> {
    VerifyingKey::from_bytes(&HOSILA_PUBLIC_KEY_BYTES)
        .map_err(|e| AppError::Validation(format!("Invalid embedded Hosila public key: {e}")))
}

#[cfg(test)]
pub fn sign_license_payload(
    signing_key: &ed25519_dalek::SigningKey,
    payload: &LicensePayload,
) -> AppResult<String> {
    use ed25519_dalek::Signer;
    let payload_bytes = serde_json::to_vec(payload)?;
    let payload_b64 = URL_SAFE_NO_PAD.encode(&payload_bytes);
    let signing_input = format!("HSL1.{payload_b64}");
    let sig = signing_key.sign(signing_input.as_bytes());
    let sig_b64 = URL_SAFE_NO_PAD.encode(sig.to_bytes());
    Ok(format!("HSL1.{payload_b64}.{sig_b64}"))
}

pub fn verify_license_key_with_key(
    raw_key: &str,
    verifying_key: &VerifyingKey,
    expected_machine_id: &str,
) -> AppResult<LicensePayload> {
    let cleaned: String = raw_key.chars().filter(|c| !c.is_whitespace()).collect();
    let parts: Vec<&str> = cleaned.split('.').collect();
    if parts.len() != 3 || parts[0] != "HSL1" {
        return Err(AppError::Validation(
            "Invalid activation key format. Keys must begin with 'HSL1.'.".into(),
        ));
    }

    let payload_b64 = parts[1];
    let sig_b64 = parts[2];

    let payload_bytes = URL_SAFE_NO_PAD
        .decode(payload_b64)
        .map_err(|_| AppError::Validation("Activation key payload is malformed.".into()))?;
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(sig_b64)
        .map_err(|_| AppError::Validation("Activation key signature is malformed.".into()))?;
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| AppError::Validation("Activation key signature has invalid length.".into()))?;
    let signature = Signature::from_bytes(&sig_arr);

    let signing_input = format!("HSL1.{payload_b64}");
    verifying_key
        .verify(signing_input.as_bytes(), &signature)
        .map_err(|_| AppError::Validation("Invalid activation key signature.".into()))?;

    let payload: LicensePayload = serde_json::from_slice(&payload_bytes)
        .map_err(|_| AppError::Validation("Activation key payload JSON could not be parsed.".into()))?;

    let key_product = payload.product.as_deref().unwrap_or("hosila-pms");

    match payload.license_type.as_str() {
        "commercial" => {
            if key_product == "*" || key_product != CURRENT_PRODUCT_ID {
                return Err(AppError::Validation(format!(
                    "This key is for '{key_product}' and cannot activate {CURRENT_PRODUCT_NAME}."
                )));
            }
            if payload.machine_id == "*"
                || !payload
                    .machine_id
                    .trim()
                    .eq_ignore_ascii_case(expected_machine_id.trim())
            {
                return Err(AppError::Validation(format!(
                    "This key is locked to Host PC {} and cannot be reused on {}.",
                    payload.machine_id, expected_machine_id
                )));
            }
        }
        "master" => {
            if key_product != "*" && key_product != CURRENT_PRODUCT_ID {
                return Err(AppError::Validation(format!(
                    "This Master key is scoped to '{key_product}'."
                )));
            }
            if payload.machine_id != "*"
                && !payload
                    .machine_id
                    .trim()
                    .eq_ignore_ascii_case(expected_machine_id.trim())
            {
                return Err(AppError::Validation(format!(
                    "This Master key is scoped to Host PC {}.",
                    payload.machine_id
                )));
            }
        }
        _ => {
            return Err(AppError::Validation("Unsupported license type.".into()));
        }
    }

    Ok(payload)
}

fn ensure_license_row(conn: &Connection) -> AppResult<()> {
    conn.execute(
        "INSERT OR IGNORE INTO app_license(id, license_key, last_seen_at) VALUES (1, '', '')",
        [],
    )?;
    Ok(())
}

fn effective_now_with_clock_guard(conn: &Connection) -> AppResult<DateTime<Utc>> {
    ensure_license_row(conn)?;
    let real_now = Utc::now();
    let stored_last_seen: String = conn
        .query_row("SELECT last_seen_at FROM app_license WHERE id = 1", [], |r| r.get(0))
        .optional()?
        .unwrap_or_default();

    let last_seen = DateTime::parse_from_rfc3339(stored_last_seen.trim())
        .ok()
        .map(|dt| dt.with_timezone(&Utc));

    let effective = match last_seen {
        Some(ls) if ls > real_now => ls,
        _ => real_now,
    };

    if last_seen
        .map(|ls| effective > ls + Duration::minutes(5))
        .unwrap_or(true)
    {
        let ts = effective.to_rfc3339_opts(SecondsFormat::Secs, true);
        let _ = conn.execute(
            "UPDATE app_license SET last_seen_at = ?1 WHERE id = 1",
            params![ts],
        );
    }

    Ok(effective)
}

pub fn get_license_status_with_key(
    conn: &Connection,
    verifying_key: &VerifyingKey,
    expected_machine_id: &str,
) -> AppResult<LicenseStatus> {
    let effective_now = effective_now_with_clock_guard(conn)?;
    let row: (String, Option<String>, Option<String>, Option<String>, String) = conn.query_row(
        "SELECT license_key, trial_started_at, trial_expires_at, activated_at, activated_by
         FROM app_license WHERE id = 1",
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    let (license_key, trial_started_at, trial_expires_at, activated_at, _activated_by) = row;
    let trial_available = trial_started_at.is_none();

    if !license_key.trim().is_empty() {
        match verify_license_key_with_key(&license_key, verifying_key, expected_machine_id) {
            Ok(payload) => {
                let edition = if payload.license_type == "master" {
                    "Master License (Full Access)".to_string()
                } else if payload.expires_at.is_none() {
                    "Lifetime License (Full Access)".to_string()
                } else {
                    "Commercial Subscription (Full Access)".to_string()
                };

                if let Some(ref exp_str) = payload.expires_at {
                    if let Ok(exp_dt) = DateTime::parse_from_rfc3339(exp_str) {
                        let exp_utc = exp_dt.with_timezone(&Utc);
                        if effective_now > exp_utc {
                            let grace_end = exp_utc + Duration::days(GRACE_DAYS);
                            if effective_now <= grace_end {
                                let grace_left =
                                    ((grace_end - effective_now).num_seconds() + 86_399) / 86_400;
                                return Ok(LicenseStatus {
                                    status: "grace".into(),
                                    read_only: false,
                                    machine_id: expected_machine_id.to_string(),
                                    trial_available: false,
                                    serial: Some(payload.id),
                                    license_type: Some(payload.license_type),
                                    customer_name: Some(payload.hotel_name),
                                    edition: Some(edition),
                                    issued_at: Some(payload.issued_at),
                                    expires_at: payload.expires_at,
                                    activated_at,
                                    days_remaining: Some(grace_left.max(1)),
                                    message: format!(
                                        "Subscription expired — {grace_left} day(s) of grace period remaining. Renew your Hosila POS key."
                                    ),
                                });
                            }
                            return Ok(LicenseStatus {
                                status: "expired".into(),
                                read_only: true,
                                machine_id: expected_machine_id.to_string(),
                                trial_available: false,
                                serial: Some(payload.id),
                                license_type: Some(payload.license_type),
                                customer_name: Some(payload.hotel_name),
                                edition: Some(edition),
                                issued_at: Some(payload.issued_at),
                                expires_at: payload.expires_at,
                                activated_at,
                                days_remaining: Some(0),
                                message: "License expired beyond the 30-day grace period. Hosila POS is in read-only mode until renewed.".into(),
                            });
                        }

                        let days_left =
                            ((exp_utc - effective_now).num_seconds() + 86_399) / 86_400;
                        return Ok(LicenseStatus {
                            status: "active".into(),
                            read_only: false,
                            machine_id: expected_machine_id.to_string(),
                            trial_available: false,
                            serial: Some(payload.id.clone()),
                            license_type: Some(payload.license_type),
                            customer_name: Some(payload.hotel_name),
                            edition: Some(edition),
                            issued_at: Some(payload.issued_at),
                            expires_at: payload.expires_at,
                            activated_at,
                            days_remaining: Some(days_left.max(1)),
                            message: format!(
                                "Active {} ({} day(s) remaining).",
                                payload.id,
                                days_left.max(1)
                            ),
                        });
                    }
                }

                return Ok(LicenseStatus {
                    status: "active".into(),
                    read_only: false,
                    machine_id: expected_machine_id.to_string(),
                    trial_available: false,
                    serial: Some(payload.id.clone()),
                    license_type: Some(payload.license_type),
                    customer_name: Some(payload.hotel_name),
                    edition: Some(edition),
                    issued_at: Some(payload.issued_at),
                    expires_at: None,
                    activated_at,
                    days_remaining: None,
                    message: format!("Active Lifetime License ({}).", payload.id),
                });
            }
            Err(err) => {
                return Ok(LicenseStatus {
                    status: "invalid".into(),
                    read_only: true,
                    machine_id: expected_machine_id.to_string(),
                    trial_available,
                    serial: None,
                    license_type: None,
                    customer_name: None,
                    edition: None,
                    issued_at: None,
                    expires_at: None,
                    activated_at,
                    days_remaining: Some(0),
                    message: err.to_string(),
                });
            }
        }
    }

    // Check 14-day offline trial
    if let Some(ref started_str) = trial_started_at {
        let start_dt = DateTime::parse_from_rfc3339(started_str)
            .map(|d| d.with_timezone(&Utc))
            .unwrap_or(effective_now);
        let end_dt = trial_expires_at
            .as_deref()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|d| d.with_timezone(&Utc))
            .unwrap_or_else(|| start_dt + Duration::days(TRIAL_DAYS));

        let remaining_secs = (end_dt - effective_now).num_seconds();
        if remaining_secs > 0 {
            let days_left = ((remaining_secs + 86_399) / 86_400).clamp(1, TRIAL_DAYS);
            return Ok(LicenseStatus {
                status: "trial".into(),
                read_only: false,
                machine_id: expected_machine_id.to_string(),
                trial_available: false,
                serial: None,
                license_type: Some("trial".into()),
                customer_name: None,
                edition: Some("14-Day Offline Trial (Full Access)".into()),
                issued_at: Some(started_str.clone()),
                expires_at: Some(end_dt.to_rfc3339_opts(SecondsFormat::Secs, true)),
                activated_at: None,
                days_remaining: Some(days_left),
                message: format!("14-day trial active ({days_left} day(s) remaining)."),
            });
        }

        return Ok(LicenseStatus {
            status: "trial_expired".into(),
            read_only: true,
            machine_id: expected_machine_id.to_string(),
            trial_available: false,
            serial: None,
            license_type: Some("trial".into()),
            customer_name: None,
            edition: Some("14-Day Trial Expired".into()),
            issued_at: Some(started_str.clone()),
            expires_at: Some(end_dt.to_rfc3339_opts(SecondsFormat::Secs, true)),
            activated_at: None,
            days_remaining: Some(0),
            message: "14-day trial expired. Paste a Hosila POS activation key (HSL1...) to unlock writes.".into(),
        });
    }

    Ok(LicenseStatus {
        status: "unlicensed".into(),
        read_only: true,
        machine_id: expected_machine_id.to_string(),
        trial_available: true,
        serial: None,
        license_type: None,
        customer_name: None,
        edition: None,
        issued_at: None,
        expires_at: None,
        activated_at: None,
        days_remaining: None,
        message: "Activate Hosila POS with an HSL1 key or start your one-time 14-day offline trial.".into(),
    })
}

pub fn get_license_status_conn(conn: &Connection) -> AppResult<LicenseStatus> {
    let vk = default_verifying_key()?;
    let mid = machine_id();
    get_license_status_with_key(conn, &vk, &mid)
}

pub fn start_offline_trial_conn(conn: &Connection) -> AppResult<LicenseStatus> {
    let vk = default_verifying_key()?;
    let mid = machine_id();
    let effective_now = effective_now_with_clock_guard(conn)?;

    let existing: Option<String> = conn
        .query_row("SELECT trial_started_at FROM app_license WHERE id = 1", [], |r| r.get(0))
        .optional()?
        .flatten();
    if existing.is_some() {
        return Err(AppError::Conflict(
            "The one-time 14-day trial has already been used on this PC.".into(),
        ));
    }

    let start_str = effective_now.to_rfc3339_opts(SecondsFormat::Secs, true);
    let end_str = (effective_now + Duration::days(TRIAL_DAYS)).to_rfc3339_opts(SecondsFormat::Secs, true);
    conn.execute(
        "UPDATE app_license SET trial_started_at = ?1, trial_expires_at = ?2, last_seen_at = ?1 WHERE id = 1",
        params![start_str, end_str],
    )?;
    let _ = write_audit(
        conn,
        "license_trial_started",
        "license",
        "1",
        None,
        None,
        &serde_json::json!({ "machine_id": mid, "expires_at": end_str }),
    );
    get_license_status_with_key(conn, &vk, &mid)
}

pub fn activate_license_with_key(
    conn: &Connection,
    raw_key: &str,
    activated_by_id: Option<i64>,
    activated_by_name: &str,
    verifying_key: &VerifyingKey,
    expected_machine_id: &str,
) -> AppResult<LicenseStatus> {
    let payload = verify_license_key_with_key(raw_key, verifying_key, expected_machine_id)?;
    let effective_now = effective_now_with_clock_guard(conn)?;

    // Reject keys that are already expired beyond the 30-day grace period
    if let Some(ref exp_str) = payload.expires_at {
        let parsed = DateTime::parse_from_rfc3339(exp_str)
            .map_err(|_| AppError::Validation("Activation key expiry timestamp is invalid.".into()))?;
        if effective_now > parsed.with_timezone(&Utc) + Duration::days(GRACE_DAYS) {
            return Err(AppError::Validation(
                "This activation key has already expired.".into(),
            ));
        }
    }

    let cleaned: String = raw_key.chars().filter(|c| !c.is_whitespace()).collect();
    let now_str = effective_now.to_rfc3339_opts(SecondsFormat::Secs, true);
    conn.execute(
        "UPDATE app_license SET license_key = ?1, activated_at = ?2, activated_by = ?3, last_seen_at = ?2 WHERE id = 1",
        params![cleaned, now_str, activated_by_name],
    )?;
    let _ = write_audit(
        conn,
        "license_activated",
        "license",
        &payload.id,
        activated_by_id,
        None,
        &serde_json::json!({
            "serial": payload.id,
            "type": payload.license_type,
            "product": payload.product,
            "customer": payload.hotel_name,
            "machine_id": expected_machine_id,
            "expires_at": payload.expires_at,
        }),
    );

    get_license_status_with_key(conn, verifying_key, expected_machine_id)
}

pub fn require_writable_license(conn: &Connection) -> AppResult<()> {
    let status = get_license_status_conn(conn)?;
    if status.read_only {
        return Err(AppError::Forbidden(format!(
            "Read-only mode: {}",
            status.message
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DbState;
    use ed25519_dalek::SigningKey;

    fn test_keys() -> (SigningKey, VerifyingKey) {
        let sk = SigningKey::from_bytes(&[42u8; 32]);
        let vk = sk.verifying_key();
        (sk, vk)
    }

    #[test]
    fn embedded_public_key_parses_and_machine_id_format_is_valid() {
        let vk = default_verifying_key().expect("valid embedded Ed25519 key");
        assert_eq!(vk.to_bytes().len(), 32);
        let mid = machine_id();
        assert!(mid.starts_with("HSLA-"));
        assert_eq!(mid.len(), 19);
        println!("RUST_MACHINE_ID={mid}");
    }

    #[test]
    fn product_isolation_machine_lock_master_and_tamper() {
        let (sk, vk) = test_keys();
        let mid = "HSLA-ABCD-1234-EF56";

        // 1. Valid commercial hosila-pos lifetime key
        let valid_pos = sign_license_payload(
            &sk,
            &LicensePayload {
                v: 1,
                id: "POS-2026-ABCDEF".into(),
                product: Some("hosila-pos".into()),
                license_type: "commercial".into(),
                machine_id: mid.into(),
                hotel_name: "Lagoon Bar".into(),
                issued_at: Utc::now().to_rfc3339(),
                expires_at: None,
            },
        )
        .unwrap();
        let parsed = verify_license_key_with_key(&valid_pos, &vk, mid).unwrap();
        assert_eq!(parsed.hotel_name, "Lagoon Bar");

        // 2. Tampered signature rejected
        let tampered = format!("{}X", &valid_pos[..valid_pos.len() - 1]);
        assert!(verify_license_key_with_key(&tampered, &vk, mid).is_err());

        // 3. Hosila PMS key rejected by Hosila POS
        let pms_key = sign_license_payload(
            &sk,
            &LicensePayload {
                v: 1,
                id: "PMS-2026-111111".into(),
                product: Some("hosila-pms".into()),
                license_type: "commercial".into(),
                machine_id: mid.into(),
                hotel_name: "Grand Hotel".into(),
                issued_at: Utc::now().to_rfc3339(),
                expires_at: None,
            },
        )
        .unwrap();
        assert!(verify_license_key_with_key(&pms_key, &vk, mid).is_err());

        // 4. Different Host PC Machine ID rejected
        assert!(verify_license_key_with_key(&valid_pos, &vk, "HSLA-0000-0000-0000").is_err());

        // 5. Wildcard Master key accepted on any PC for hosila-pos
        let master = sign_license_payload(
            &sk,
            &LicensePayload {
                v: 1,
                id: "MST-2026-999999".into(),
                product: Some("*".into()),
                license_type: "master".into(),
                machine_id: "*".into(),
                hotel_name: "Hosila Master".into(),
                issued_at: Utc::now().to_rfc3339(),
                expires_at: None,
            },
        )
        .unwrap();
        assert!(verify_license_key_with_key(&master, &vk, "HSLA-9999-8888-7777").is_ok());
    }

    #[test]
    fn trial_grace_expiry_and_clock_tamper_lifecycle() {
        let db = DbState::open_in_memory().unwrap();
        let conn = db.lock_conn().unwrap();
        let (sk, vk) = test_keys();
        let mid = "HSLA-1111-2222-3333";

        // Fresh install -> unlicensed & read_only, trial available
        let s0 = get_license_status_with_key(&conn, &vk, mid).unwrap();
        assert_eq!(s0.status, "unlicensed");
        assert!(s0.read_only);
        assert!(s0.trial_available);

        // Start 14-day trial once -> trial active, writable
        let s1 = start_offline_trial_conn(&conn).unwrap();
        assert_eq!(s1.status, "trial");
        assert!(!s1.read_only);
        assert!(!s1.trial_available);
        // Second trial attempt rejected
        assert!(start_offline_trial_conn(&conn).is_err());

        // Activate timed key expiring 10 days ago -> enters 30-day grace (writable)
        let exp_10d_ago = (Utc::now() - Duration::days(10)).to_rfc3339_opts(SecondsFormat::Secs, true);
        let grace_key = sign_license_payload(
            &sk,
            &LicensePayload {
                v: 1,
                id: "POS-2026-GRACE1".into(),
                product: Some("hosila-pos".into()),
                license_type: "commercial".into(),
                machine_id: mid.into(),
                hotel_name: "Grace Bistro".into(),
                issued_at: (Utc::now() - Duration::days(40)).to_rfc3339(),
                expires_at: Some(exp_10d_ago),
            },
        )
        .unwrap();
        let sg = activate_license_with_key(&conn, &grace_key, None, "Owner", &vk, mid).unwrap();
        assert_eq!(sg.status, "grace");
        assert!(!sg.read_only);

        // Clock-tamper guard: advance last_seen_at by 45 days -> even if system clock is today, license is expired & read_only!
        let future_seen = (Utc::now() + Duration::days(45)).to_rfc3339_opts(SecondsFormat::Secs, true);
        conn.execute(
            "UPDATE app_license SET last_seen_at = ?1 WHERE id = 1",
            params![future_seen],
        )
        .unwrap();
        let s_exp = get_license_status_with_key(&conn, &vk, mid).unwrap();
        assert_eq!(s_exp.status, "expired");
        assert!(s_exp.read_only);
    }
}
