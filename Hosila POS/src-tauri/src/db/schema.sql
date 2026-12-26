PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_license (
    id               INTEGER PRIMARY KEY CHECK(id = 1),
    license_key      TEXT NOT NULL DEFAULT '',
    trial_started_at TEXT,
    trial_expires_at TEXT,
    activated_at     TEXT,
    activated_by     TEXT NOT NULL DEFAULT '',
    last_seen_at     TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS roles (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS role_permissions (
    role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    perm    TEXT NOT NULL,
    PRIMARY KEY (role_id, perm)
);

CREATE TABLE IF NOT EXISTS staff (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    role_id    INTEGER NOT NULL REFERENCES roles(id),
    pin_hash   TEXT NOT NULL DEFAULT '',
    can_login  INTEGER NOT NULL DEFAULT 1,
    active     INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_methods (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    name   TEXT NOT NULL UNIQUE,
    type   TEXT NOT NULL CHECK(type IN ('cash','card','transfer','other')),
    active INTEGER NOT NULL DEFAULT 1,
    sort   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS taxes (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    name      TEXT NOT NULL,
    rate_bp   INTEGER NOT NULL,
    inclusive INTEGER NOT NULL DEFAULT 0,
    active    INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS categories (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    name   TEXT NOT NULL,
    type   TEXT NOT NULL CHECK(type IN ('drink','food','retail')),
    sort   INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    UNIQUE(name, type)
);

CREATE TABLE IF NOT EXISTS menu_items (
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

CREATE TABLE IF NOT EXISTS item_barcodes (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE RESTRICT,
    barcode      TEXT NOT NULL UNIQUE,
    pack_qty     REAL NOT NULL DEFAULT 1,
    pack_price   INTEGER,
    label        TEXT NOT NULL DEFAULT 'Single'
);

CREATE TABLE IF NOT EXISTS shifts (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    lane_name     TEXT NOT NULL DEFAULT 'Main Till',
    opened_by_id  INTEGER NOT NULL REFERENCES staff(id),
    opened_at     TEXT NOT NULL,
    opening_float INTEGER NOT NULL DEFAULT 0,
    closed_by_id  INTEGER REFERENCES staff(id),
    closed_at     TEXT,
    counted_cash  INTEGER,
    expected_cash INTEGER,
    z_report_json TEXT,
    notes         TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS orders (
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

CREATE TABLE IF NOT EXISTS order_rounds (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id     INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    round_no     INTEGER NOT NULL,
    waiter_id    INTEGER REFERENCES staff(id),
    placed_by_id INTEGER NOT NULL REFERENCES staff(id),
    placed_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_items (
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

CREATE TABLE IF NOT EXISTS payments (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id       INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    method_id      INTEGER NOT NULL REFERENCES payment_methods(id),
    amount         INTEGER NOT NULL,
    tendered       INTEGER NOT NULL DEFAULT 0,
    change         INTEGER NOT NULL DEFAULT 0,
    received_by_id INTEGER NOT NULL REFERENCES staff(id),
    created_at     TEXT NOT NULL,
    refunded       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS suppliers (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    name  TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS stock_movements (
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

CREATE TABLE IF NOT EXISTS cash_drops (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    shift_id   INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK(kind IN ('safe_drop','payout')),
    amount     INTEGER NOT NULL,
    reason     TEXT NOT NULL DEFAULT '',
    by_id      INTEGER NOT NULL REFERENCES staff(id),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS print_jobs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    kind       TEXT NOT NULL,
    payload    BLOB NOT NULL,
    status     TEXT NOT NULL CHECK(status IN ('pending','sent','failed','dismissed')),
    attempts   INTEGER NOT NULL DEFAULT 0,
    error      TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    action         TEXT NOT NULL,
    entity         TEXT NOT NULL,
    entity_id      TEXT NOT NULL DEFAULT '',
    by_id          INTEGER REFERENCES staff(id),
    approved_by_id INTEGER REFERENCES staff(id),
    details_json   TEXT NOT NULL DEFAULT '{}',
    created_at     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_status_settled ON orders(status, settled_at);
CREATE INDEX IF NOT EXISTS idx_orders_opened_at ON orders(opened_at);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_rounds_order_id ON order_rounds(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_item_created ON stock_movements(menu_item_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_item_barcodes_code ON item_barcodes(barcode);
CREATE INDEX IF NOT EXISTS idx_item_barcodes_item ON item_barcodes(menu_item_id);
CREATE INDEX IF NOT EXISTS idx_menu_items_plu ON menu_items(plu);
CREATE INDEX IF NOT EXISTS idx_menu_items_sku ON menu_items(sku);
