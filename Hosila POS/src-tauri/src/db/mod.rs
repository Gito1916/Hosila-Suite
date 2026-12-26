pub mod seed;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use chrono::Local;
use rusqlite::{params, Connection};

use crate::error::{AppError, AppResult};

#[derive(Clone)]
pub struct DbState {
    pub conn: Arc<Mutex<Connection>>,
    pub db_path: PathBuf,
    pub data_dir: PathBuf,
}

impl DbState {
    pub fn open(data_dir: PathBuf) -> AppResult<Self> {
        std::fs::create_dir_all(&data_dir)?;
        let db_path = data_dir.join("hosila_pos.db");
        let conn = Connection::open(&db_path)?;
        configure_connection(&conn)?;
        conn.execute_batch(include_str!("schema.sql"))?;
        run_migrations(&conn)?;
        seed::seed_defaults(&conn)?;

        let backup_dir: String = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'backup_dir'",
                [],
                |r| r.get(0),
            )
            .unwrap_or_default();
        if backup_dir.trim().is_empty() {
            let def_dir = data_dir.join("backups");
            let _ = std::fs::create_dir_all(&def_dir);
            let _ = conn.execute(
                "UPDATE settings SET value = ?1 WHERE key = 'backup_dir'",
                params![def_dir.to_string_lossy().to_string()],
            );
        }

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            db_path,
            data_dir,
        })
    }

    pub fn lock_conn(&self) -> AppResult<MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| AppError::Conflict("Database lock was poisoned; please restart Hosila POS.".into()))
    }

    #[cfg(test)]
    pub fn open_in_memory() -> AppResult<Self> {
        let conn = Connection::open_in_memory()?;
        configure_connection(&conn)?;
        conn.execute_batch(include_str!("schema.sql"))?;
        run_migrations(&conn)?;
        seed::seed_defaults(&conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            db_path: PathBuf::from(":memory:"),
            data_dir: std::env::temp_dir().join("hosila_pos_test"),
        })
    }
}

fn has_column(conn: &Connection, table: &str, col: &str) -> bool {
    let Ok(mut stmt) = conn.prepare(&format!("PRAGMA table_info({})", table)) else {
        return false;
    };
    let cols: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .ok()
        .map(|it| it.filter_map(|r| r.ok()).collect())
        .unwrap_or_default();
    cols.iter().any(|c| c.eq_ignore_ascii_case(col))
}

/// Safe, idempotent migrations for databases created by earlier builds.
pub fn run_migrations(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_license (
            id               INTEGER PRIMARY KEY CHECK(id = 1),
            license_key      TEXT NOT NULL DEFAULT '',
            trial_started_at TEXT,
            trial_expires_at TEXT,
            activated_at     TEXT,
            activated_by     TEXT NOT NULL DEFAULT '',
            last_seen_at     TEXT NOT NULL DEFAULT ''
        );",
    )?;
    if !has_column(conn, "menu_items", "archived") {
        conn.execute(
            "ALTER TABLE menu_items ADD COLUMN archived INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if !has_column(conn, "shifts", "z_report_json") {
        conn.execute("ALTER TABLE shifts ADD COLUMN z_report_json TEXT", [])?;
    }
    if !has_column(conn, "order_items", "unit_cost") {
        conn.execute(
            "ALTER TABLE order_items ADD COLUMN unit_cost INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }

    // Retail & multi-lane migrations (idempotent)
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS item_barcodes (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE RESTRICT,
            barcode      TEXT NOT NULL UNIQUE,
            pack_qty     REAL NOT NULL DEFAULT 1,
            pack_price   INTEGER,
            label        TEXT NOT NULL DEFAULT 'Single'
        );
        CREATE INDEX IF NOT EXISTS idx_item_barcodes_code ON item_barcodes(barcode);
        CREATE INDEX IF NOT EXISTS idx_item_barcodes_item ON item_barcodes(menu_item_id);",
    )?;

    if !has_column(conn, "shifts", "lane_name") {
        conn.execute(
            "ALTER TABLE shifts ADD COLUMN lane_name TEXT NOT NULL DEFAULT 'Main Till'",
            [],
        )?;
    }

    // Upgrade categories if CHECK constraint lacks 'retail'
    let cat_sql: String = conn
        .query_row(
            "SELECT COALESCE(sql, '') FROM sqlite_master WHERE type = 'table' AND name = 'categories'",
            [],
            |r| r.get(0),
        )
        .unwrap_or_default();
    if !cat_sql.is_empty() && !cat_sql.contains("'retail'") {
        conn.execute_batch(
            "PRAGMA foreign_keys = OFF;
            BEGIN IMMEDIATE;
            CREATE TABLE categories_new (
                id     INTEGER PRIMARY KEY AUTOINCREMENT,
                name   TEXT NOT NULL,
                type   TEXT NOT NULL CHECK(type IN ('drink','food','retail')),
                sort   INTEGER NOT NULL DEFAULT 0,
                active INTEGER NOT NULL DEFAULT 1,
                UNIQUE(name, type)
            );
            INSERT INTO categories_new SELECT id, name, type, sort, active FROM categories;
            DROP TABLE categories;
            ALTER TABLE categories_new RENAME TO categories;
            COMMIT;
            PRAGMA foreign_keys = ON;",
        )?;
    }

    // Upgrade menu_items if missing sku/plu/sold_by or 'retail' CHECK
    let mi_sql: String = conn
        .query_row(
            "SELECT COALESCE(sql, '') FROM sqlite_master WHERE type = 'table' AND name = 'menu_items'",
            [],
            |r| r.get(0),
        )
        .unwrap_or_default();
    if !mi_sql.is_empty() && (!mi_sql.contains("'retail'") || !has_column(conn, "menu_items", "sold_by")) {
        let has_sku = has_column(conn, "menu_items", "sku");
        let has_plu = has_column(conn, "menu_items", "plu");
        let has_sb = has_column(conn, "menu_items", "sold_by");
        let sku_sel = if has_sku { "sku" } else { "''" };
        let plu_sel = if has_plu { "plu" } else { "''" };
        let sb_sel = if has_sb { "sold_by" } else { "'unit'" };
        conn.execute_batch(&format!(
            "PRAGMA foreign_keys = OFF;
            BEGIN IMMEDIATE;
            CREATE TABLE menu_items_new (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                category_id  INTEGER REFERENCES categories(id) ON DELETE SET NULL,
                type         TEXT NOT NULL CHECK(type IN ('drink','food','retail')),
                name         TEXT NOT NULL,
                sku          TEXT NOT NULL DEFAULT '',
                plu          TEXT NOT NULL DEFAULT '',
                sold_by      TEXT NOT NULL DEFAULT 'unit' CHECK(sold_by IN ('unit','weight')),
                unit         TEXT NOT NULL DEFAULT 'Portion',
                price        INTEGER NOT NULL,
                cost         INTEGER NOT NULL DEFAULT 0,
                track_stock  INTEGER NOT NULL DEFAULT 0,
                stock_qty    REAL NOT NULL DEFAULT 0,
                low_stock_at REAL NOT NULL DEFAULT 5,
                available    INTEGER NOT NULL DEFAULT 1,
                archived     INTEGER NOT NULL DEFAULT 0,
                sort         INTEGER NOT NULL DEFAULT 0
            );
            INSERT INTO menu_items_new(id, category_id, type, name, sku, plu, sold_by, unit, price, cost, track_stock, stock_qty, low_stock_at, available, archived, sort)
            SELECT id, category_id, type, name, {sku_sel}, {plu_sel}, {sb_sel}, unit, price, cost, track_stock, stock_qty, low_stock_at, available, archived, sort FROM menu_items;
            DROP TABLE menu_items;
            ALTER TABLE menu_items_new RENAME TO menu_items;
            CREATE INDEX IF NOT EXISTS idx_menu_items_plu ON menu_items(plu);
            CREATE INDEX IF NOT EXISTS idx_menu_items_sku ON menu_items(sku);
            COMMIT;
            PRAGMA foreign_keys = ON;"
        ))?;
    }

    // Upgrade orders if missing 'hold' kind, nullable waiter_id, or lane_name
    let orders_sql: String = conn
        .query_row(
            "SELECT COALESCE(sql, '') FROM sqlite_master WHERE type = 'table' AND name = 'orders'",
            [],
            |r| r.get(0),
        )
        .unwrap_or_default();
    if !orders_sql.is_empty()
        && (!orders_sql.contains("'merged'")
            || !orders_sql.contains("'hold'")
            || !has_column(conn, "orders", "lane_name")
            || orders_sql.contains("waiter_id       INTEGER NOT NULL"))
    {
        let lane_sel = if has_column(conn, "orders", "lane_name") {
            "lane_name"
        } else {
            "'Main Till'"
        };
        conn.execute_batch(&format!(
            "PRAGMA foreign_keys = OFF;
            BEGIN IMMEDIATE;
            CREATE TABLE orders_new (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                number          TEXT NOT NULL UNIQUE,
                kind            TEXT NOT NULL CHECK(kind IN ('quick','tab','hold')),
                status          TEXT NOT NULL CHECK(status IN ('open','settled','void','refunded','merged')),
                lane_name       TEXT NOT NULL DEFAULT 'Main Till',
                table_no        TEXT NOT NULL DEFAULT '',
                customer_name   TEXT NOT NULL DEFAULT '',
                waiter_id       INTEGER REFERENCES staff(id),
                cashier_id      INTEGER NOT NULL REFERENCES staff(id),
                opened_at       TEXT NOT NULL,
                settled_at      TEXT,
                subtotal        INTEGER NOT NULL DEFAULT 0,
                tax_total       INTEGER NOT NULL DEFAULT 0,
                discount_total  INTEGER NOT NULL DEFAULT 0,
                discount_reason TEXT NOT NULL DEFAULT '',
                total           INTEGER NOT NULL DEFAULT 0,
                tax_json        TEXT NOT NULL DEFAULT '[]',
                shift_id        INTEGER REFERENCES shifts(id)
            );
            INSERT INTO orders_new(id, number, kind, status, lane_name, table_no, customer_name, waiter_id, cashier_id, opened_at, settled_at, subtotal, tax_total, discount_total, discount_reason, total, tax_json, shift_id)
            SELECT id, number, kind, status, {lane_sel}, table_no, customer_name, waiter_id, cashier_id, opened_at, settled_at, subtotal, tax_total, discount_total, discount_reason, total, tax_json, shift_id FROM orders;
            DROP TABLE orders;
            ALTER TABLE orders_new RENAME TO orders;
            CREATE INDEX IF NOT EXISTS idx_orders_status_settled ON orders(status, settled_at);
            CREATE INDEX IF NOT EXISTS idx_orders_opened_at ON orders(opened_at);
            COMMIT;
            PRAGMA foreign_keys = ON;"
        ))?;
    }

    // Upgrade order_rounds if waiter_id is NOT NULL
    let rounds_sql: String = conn
        .query_row(
            "SELECT COALESCE(sql, '') FROM sqlite_master WHERE type = 'table' AND name = 'order_rounds'",
            [],
            |r| r.get(0),
        )
        .unwrap_or_default();
    if !rounds_sql.is_empty() && rounds_sql.contains("waiter_id    INTEGER NOT NULL") {
        conn.execute_batch(
            "PRAGMA foreign_keys = OFF;
            BEGIN IMMEDIATE;
            CREATE TABLE order_rounds_new (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                order_id     INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
                round_no     INTEGER NOT NULL,
                waiter_id    INTEGER REFERENCES staff(id),
                placed_by_id INTEGER NOT NULL REFERENCES staff(id),
                placed_at    TEXT NOT NULL
            );
            INSERT INTO order_rounds_new SELECT id, order_id, round_no, waiter_id, placed_by_id, placed_at FROM order_rounds;
            DROP TABLE order_rounds;
            ALTER TABLE order_rounds_new RENAME TO order_rounds;
            CREATE INDEX IF NOT EXISTS idx_order_rounds_order_id ON order_rounds(order_id);
            COMMIT;
            PRAGMA foreign_keys = ON;",
        )?;
    }

    // Upgrade order_items if CHECK constraint lacks 'retail'
    let oi_sql: String = conn
        .query_row(
            "SELECT COALESCE(sql, '') FROM sqlite_master WHERE type = 'table' AND name = 'order_items'",
            [],
            |r| r.get(0),
        )
        .unwrap_or_default();
    if !oi_sql.is_empty() && !oi_sql.contains("'retail'") {
        conn.execute_batch(
            "PRAGMA foreign_keys = OFF;
            BEGIN IMMEDIATE;
            CREATE TABLE order_items_new (
                id             INTEGER PRIMARY KEY AUTOINCREMENT,
                order_id       INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
                round_id       INTEGER NOT NULL REFERENCES order_rounds(id) ON DELETE CASCADE,
                menu_item_id   INTEGER REFERENCES menu_items(id) ON DELETE SET NULL,
                name           TEXT NOT NULL,
                type           TEXT NOT NULL CHECK(type IN ('drink','food','retail')),
                unit           TEXT NOT NULL DEFAULT 'Portion',
                unit_price     INTEGER NOT NULL,
                unit_cost      INTEGER NOT NULL DEFAULT 0,
                qty            REAL NOT NULL,
                line_total     INTEGER NOT NULL,
                notes          TEXT NOT NULL DEFAULT '',
                voided         INTEGER NOT NULL DEFAULT 0,
                void_reason    TEXT NOT NULL DEFAULT '',
                voided_by_id   INTEGER REFERENCES staff(id),
                approved_by_id INTEGER REFERENCES staff(id)
            );
            INSERT INTO order_items_new SELECT id, order_id, round_id, menu_item_id, name, type, unit, unit_price, unit_cost, qty, line_total, notes, voided, void_reason, voided_by_id, approved_by_id FROM order_items;
            DROP TABLE order_items;
            ALTER TABLE order_items_new RENAME TO order_items;
            CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
            COMMIT;
            PRAGMA foreign_keys = ON;",
        )?;
    }

    // Upgrade stock_movements FK from ON DELETE CASCADE to ON DELETE RESTRICT if needed
    let sm_sql: String = conn
        .query_row(
            "SELECT COALESCE(sql, '') FROM sqlite_master WHERE type = 'table' AND name = 'stock_movements'",
            [],
            |r| r.get(0),
        )
        .unwrap_or_default();
    if sm_sql.contains("ON DELETE CASCADE") {
        conn.execute_batch(
            "
            PRAGMA foreign_keys = OFF;
            BEGIN IMMEDIATE;
            CREATE TABLE stock_movements_new (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE RESTRICT,
                qty_delta    REAL NOT NULL,
                kind         TEXT NOT NULL CHECK(kind IN ('sale','restock','adjust','void_return','count','refund_return')),
                unit_cost    INTEGER NOT NULL DEFAULT 0,
                supplier_id  INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
                ref_order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
                reason       TEXT NOT NULL DEFAULT '',
                by_id        INTEGER NOT NULL REFERENCES staff(id),
                created_at   TEXT NOT NULL
            );
            INSERT INTO stock_movements_new SELECT * FROM stock_movements;
            DROP TABLE stock_movements;
            ALTER TABLE stock_movements_new RENAME TO stock_movements;
            CREATE INDEX IF NOT EXISTS idx_stock_movements_item_created ON stock_movements(menu_item_id, created_at);
            COMMIT;
            PRAGMA foreign_keys = ON;
            ",
        )?;
    }

    Ok(())
}

pub fn configure_connection(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
        ",
    )?;
    Ok(())
}

pub fn now_iso() -> String {
    Local::now().format("%Y-%m-%dT%H:%M:%S").to_string()
}

pub fn get_setting(conn: &Connection, key: &str) -> String {
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        params![key],
        |r| r.get::<_, String>(0),
    )
    .unwrap_or_default()
}

pub fn get_setting_bool(conn: &Connection, key: &str) -> bool {
    matches!(
        get_setting(conn, key).trim().to_lowercase().as_str(),
        "1" | "true" | "yes"
    )
}

pub fn get_setting_i64(conn: &Connection, key: &str, default: i64) -> i64 {
    get_setting(conn, key).trim().parse::<i64>().unwrap_or(default)
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO settings(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

pub fn write_audit(
    conn: &Connection,
    action: &str,
    entity: &str,
    entity_id: &str,
    by_id: Option<i64>,
    approved_by_id: Option<i64>,
    details: &serde_json::Value,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO audit_log(action, entity, entity_id, by_id, approved_by_id, details_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            action,
            entity,
            entity_id,
            by_id,
            approved_by_id,
            details.to_string(),
            now_iso(),
        ],
    )?;
    Ok(())
}

pub fn next_order_number(conn: &Connection) -> AppResult<String> {
    let prefix = get_setting(conn, "order_prefix");
    let prefix = if prefix.trim().is_empty() {
        "POS".to_string()
    } else {
        prefix.trim().to_string()
    };
    let seq = get_setting_i64(conn, "order_seq", 0) + 1;
    set_setting(conn, "order_seq", &seq.to_string())?;
    Ok(format!("{}-{:04}", prefix, seq))
}
