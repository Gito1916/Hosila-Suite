use rusqlite::{params, Connection};

use crate::error::AppResult;

pub const ALL_PERMS: &[&str] = &[
    "sell",
    "settle",
    "print_bill",
    "tab_manage",
    "approve_void",
    "discount",
    "inventory_stock",
    "menu_edit",
    "finance_reports",
    "x_report",
    "settings",
];

pub fn seed_defaults(conn: &Connection) -> AppResult<()> {
    // 1. Default roles
    let role_defs: &[(&str, &[&str])] = &[
        ("Owner", ALL_PERMS),
        (
            "Manager",
            &[
                "sell",
                "settle",
                "print_bill",
                "tab_manage",
                "approve_void",
                "discount",
                "inventory_stock",
                "menu_edit",
                "finance_reports",
                "x_report",
            ],
        ),
        (
            "Cashier",
            &["sell", "settle", "print_bill", "tab_manage", "x_report"],
        ),
        ("Waiter", &["sell", "print_bill"]),
    ];

    for (role_name, perms) in role_defs {
        conn.execute(
            "INSERT OR IGNORE INTO roles(name) VALUES (?1)",
            params![role_name],
        )?;
        let role_id: i64 = conn.query_row(
            "SELECT id FROM roles WHERE name = ?1",
            params![role_name],
            |r| r.get(0),
        )?;
        // Only seed permissions if role currently has none
        let existing_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM role_permissions WHERE role_id = ?1",
            params![role_id],
            |r| r.get(0),
        )?;
        if existing_count == 0 {
            for perm in *perms {
                conn.execute(
                    "INSERT OR IGNORE INTO role_permissions(role_id, perm) VALUES (?1, ?2)",
                    params![role_id, perm],
                )?;
            }
        }
    }

    // 2. Default payment methods
    let pm_count: i64 = conn.query_row("SELECT COUNT(*) FROM payment_methods", [], |r| r.get(0))?;
    if pm_count == 0 {
        let defaults = [
            ("Cash", "cash", 1),
            ("POS Card", "card", 2),
            ("Bank Transfer", "transfer", 3),
        ];
        for (name, ptype, sort) in defaults {
            conn.execute(
                "INSERT INTO payment_methods(name, type, active, sort) VALUES (?1, ?2, 1, ?3)",
                params![name, ptype, sort],
            )?;
        }
    }

    // 3. Default VAT tax (7.5%, inactive initially per spec §7)
    let tax_count: i64 = conn.query_row("SELECT COUNT(*) FROM taxes", [], |r| r.get(0))?;
    if tax_count == 0 {
        conn.execute(
            "INSERT INTO taxes(name, rate_bp, inclusive, active) VALUES ('VAT 7.5%', 750, 0, 0)",
            [],
        )?;
    }

    // 4. Default settings (INSERT OR IGNORE)
    let default_settings: &[(&str, &str)] = &[
        ("setup_completed", "0"),
        ("restaurant_name", "Hosila Restaurant & Bar"),
        ("restaurant_address", ""),
        ("restaurant_phone", ""),
        ("restaurant_email", ""),
        ("restaurant_tin", ""),
        ("currency", "NGN"),
        ("receipt_header", ""),
        ("receipt_footer", "Thank You for your Patronage"),
        ("printer_mode", "windows"),
        ("printer_name", ""),
        ("printer_ip", ""),
        ("printer_port", "9100"),
        ("printer_cut_mode", "partial"),
        ("printer_drawer_kick", "0"),
        ("require_shift", "0"),
        ("allow_negative_stock", "0"),
        ("tab_age_warning_minutes", "90"),
        ("idle_auto_lock_minutes", "15"),
        ("order_prefix", "POS"),
        ("order_seq", "0"),
        ("show_onscreen_keyboard", "0"),
        ("backup_dir", ""),
        ("backup_keep_count", "14"),
        ("business_mode", "restaurant"),
        ("network_mode", "host"),
        ("lan_server_enabled", "0"),
        ("lan_port", "4782"),
        ("lan_pairing_code", ""),
        ("lane_name", "Main Till"),
        ("label_printer_mode", "none"),
        ("label_printer_name", ""),
        ("label_width_mm", "50"),
        ("label_height_mm", "30"),
        ("licence_key", ""),
        ("licence_status", "Standard"),
    ];
    for (k, v) in default_settings {
        conn.execute(
            "INSERT OR IGNORE INTO settings(key, value) VALUES (?1, ?2)",
            params![k, v],
        )?;
    }

    // Generate a random 6-digit LAN pairing code if empty
    let pairing: String = conn
        .query_row("SELECT value FROM settings WHERE key = 'lan_pairing_code'", [], |r| r.get(0))
        .unwrap_or_default();
    if pairing.trim().is_empty() {
        use rand_core::RngCore;
        let mut bytes = [0u8; 4];
        rand_core::OsRng.fill_bytes(&mut bytes);
        let code = format!("{:06}", u32::from_le_bytes(bytes) % 1_000_000);
        conn.execute(
            "UPDATE settings SET value = ?1 WHERE key = 'lan_pairing_code'",
            params![code],
        )?;
    }

    // 5. Default categories so first-time menu creation is effortless
    let cat_count: i64 = conn.query_row("SELECT COUNT(*) FROM categories", [], |r| r.get(0))?;
    if cat_count == 0 {
        let drink_cats = ["Beer", "Spirits", "Wine", "Soft Drinks", "Water", "Cocktails"];
        for (i, name) in drink_cats.iter().enumerate() {
            conn.execute(
                "INSERT OR IGNORE INTO categories(name, type, sort, active) VALUES (?1, 'drink', ?2, 1)",
                params![name, i as i64 + 1],
            )?;
        }
        let food_cats = ["Starters", "Mains", "Grills", "Sides", "Desserts"];
        for (i, name) in food_cats.iter().enumerate() {
            conn.execute(
                "INSERT OR IGNORE INTO categories(name, type, sort, active) VALUES (?1, 'food', ?2, 1)",
                params![name, i as i64 + 1],
            )?;
        }
    }

    // Ensure default retail categories exist
    let retail_cat_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM categories WHERE type = 'retail'",
        [],
        |r| r.get(0),
    )?;
    if retail_cat_count == 0 {
        let retail_cats = [
            "Groceries",
            "Beverages",
            "Fresh & Produce",
            "Dairy & Bakery",
            "Household",
            "Personal Care",
            "Snacks",
        ];
        for (i, name) in retail_cats.iter().enumerate() {
            conn.execute(
                "INSERT OR IGNORE INTO categories(name, type, sort, active) VALUES (?1, 'retail', ?2, 1)",
                params![name, i as i64 + 1],
            )?;
        }
    }

    Ok(())
}
