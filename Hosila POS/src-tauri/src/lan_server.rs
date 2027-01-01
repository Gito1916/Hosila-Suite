use std::collections::HashMap;
use std::net::UdpSocket;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};

use crate::commands::auth::{
    authenticate_pin_conn, build_bootstrap_conn, list_all_roles, list_all_staff, load_staff_user,
    verify_approver_pin_conn, SessionState,
};
use crate::commands::barcodes::{
    build_item_label_conn, build_weighed_label_conn, generate_item_barcode_conn,
    lookup_barcode_conn, render_label_bytes_for_mode, save_item_barcode_conn, SaveItemBarcodeInput,
};
use crate::commands::menu::{
    delete_menu_item_conn, save_category_conn, save_menu_item_conn, SaveCategoryInput,
    SaveMenuItemInput,
};
use crate::commands::orders::{add_round_to_tab_conn, place_order_conn, AddRoundInput, PlaceOrderInput};
use crate::commands::reports::{
    build_analysis_report_conn, build_sales_report_conn, build_stock_reconciliation_conn,
    DateRangeInput, StockReconciliationInput,
};
use crate::commands::settings::{
    save_staff_conn, SavePaymentMethodInput, SaveStaffInput, SaveTaxInput,
};
use crate::commands::shifts::{
    build_shift_report_conn, close_shift_conn, list_shifts_conn, load_shift_by_id, open_shift_conn,
    print_shift_report_conn, record_cash_drop_conn, CashDropInput, CloseShiftInput,
};
use crate::commands::stock::{
    adjust_stock_conn, list_stock_movements_conn, list_suppliers_conn, restock_drink_conn,
    AdjustStockInput, MovementsFilter, RestockInput,
};
use crate::commands::tabs::{
    discard_held_order_conn, list_held_orders_conn, list_open_tabs_conn, list_order_history_conn,
    load_order_detail_conn, merge_tabs_conn, print_tab_bill_conn, recall_held_order_conn,
    refund_settled_order_conn, reprint_receipt_conn, settle_tab_conn, split_tab_conn,
    transfer_tab_conn, void_order_item_conn, HistoryFilter, RefundOrderInput, SettleTabInput,
    SplitTabInput, TransferTabInput, VoidItemInput,
};
use crate::db::{get_setting, get_setting_bool, set_setting, write_audit, DbState};
use crate::error::{AppError, AppResult};
use crate::models::StaffUser;

#[derive(Debug, Clone, Serialize)]
pub struct LocalPrintJobPayload {
    pub kind: String,
    pub target: String, // "receipt" | "label"
    pub data_b64: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LanInvokeResponse {
    pub data: Value,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub local_prints: Vec<LocalPrintJobPayload>,
}

struct RunningLanServer {
    port: u16,
    shutdown: Arc<AtomicBool>,
    server: Arc<Server>,
}

pub struct LanServerState {
    inner: Mutex<Option<RunningLanServer>>,
}

impl LanServerState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(running) = guard.take() {
                running.shutdown.store(true, Ordering::SeqCst);
                running.server.unblock();
            }
        }
    }

    pub fn start(&self, db: DbState, session: SessionState, port: u16) -> AppResult<u16> {
        self.stop();
        let addr = format!("0.0.0.0:{}", port);
        let server = Server::http(&addr)
            .map_err(|e| AppError::Conflict(format!("Could not start LAN server on {}: {}", addr, e)))?;
        let actual_port = server
            .server_addr()
            .to_ip()
            .map(|a| a.port())
            .unwrap_or(port);
        let server = Arc::new(server);
        let shutdown = Arc::new(AtomicBool::new(false));

        let srv_clone = server.clone();
        let stop_clone = shutdown.clone();
        thread::spawn(move || {
            for request in srv_clone.incoming_requests() {
                if stop_clone.load(Ordering::SeqCst) {
                    break;
                }
                handle_http_request(request, &db, &session);
            }
        });

        if let Ok(mut guard) = self.inner.lock() {
            *guard = Some(RunningLanServer {
                port: actual_port,
                shutdown,
                server,
            });
        }
        Ok(actual_port)
    }

    pub fn running_port(&self) -> Option<u16> {
        self.inner.lock().ok()?.as_ref().map(|r| r.port)
    }

    /// Start or stop based on current SQLite settings (`network_mode`, `lan_server_enabled`, `lan_port`).
    pub fn sync_with_settings(&self, db: DbState, session: SessionState) -> AppResult<Option<u16>> {
        let (enabled, port) = {
            let conn = db.lock_conn()?;
            let net_mode = get_setting(&conn, "network_mode");
            let lan_on = get_setting_bool(&conn, "lan_server_enabled");
            let p: u16 = get_setting(&conn, "lan_port").trim().parse().unwrap_or(4782);
            (net_mode != "client" && lan_on, p)
        };
        if enabled {
            let bound = self.start(db, session, port)?;
            Ok(Some(bound))
        } else {
            self.stop();
            Ok(None)
        }
    }
}

fn cors_headers() -> Vec<Header> {
    vec![
        Header::from_bytes("Access-Control-Allow-Origin", "*").unwrap(),
        Header::from_bytes("Access-Control-Allow-Methods", "GET, POST, OPTIONS").unwrap(),
        Header::from_bytes(
            "Access-Control-Allow-Headers",
            "Content-Type, X-Hosila-Lan-Key, X-Hosila-Session, X-Hosila-Lane, X-Hosila-Label-Mode",
        )
        .unwrap(),
        Header::from_bytes("Content-Type", "application/json; charset=utf-8").unwrap(),
    ]
}

fn send_json(request: Request, status: u16, body: Value) {
    let text = serde_json::to_string(&body).unwrap_or_else(|_| "{}".into());
    let mut resp = Response::from_string(text).with_status_code(StatusCode(status));
    for h in cors_headers() {
        resp.add_header(h);
    }
    let _ = request.respond(resp);
}

fn get_header(request: &Request, name: &str) -> String {
    request
        .headers()
        .iter()
        .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str().trim().to_string())
        .unwrap_or_default()
}

fn handle_http_request(mut request: Request, db: &DbState, session: &SessionState) {
    if *request.method() == Method::Options {
        let mut resp = Response::empty(StatusCode(204));
        for h in cors_headers() {
            resp.add_header(h);
        }
        let _ = request.respond(resp);
        return;
    }

    let url = request.url().split('?').next().unwrap_or("/").to_string();

    if *request.method() == Method::Get && url == "/api/ping" {
        let info = match db.lock_conn() {
            Ok(conn) => json!({
                "ok": true,
                "restaurant_name": get_setting(&conn, "restaurant_name"),
                "business_mode": get_setting(&conn, "business_mode"),
                "version": env!("CARGO_PKG_VERSION"),
            }),
            Err(_) => json!({ "ok": false, "error": "Database busy" }),
        };
        send_json(request, 200, info);
        return;
    }

    if *request.method() != Method::Post || !url.starts_with("/api/invoke/") {
        send_json(request, 404, json!({ "error": "Not found" }));
        return;
    }

    let cmd = url.trim_start_matches("/api/invoke/").to_string();
    let lan_key = get_header(&request, "X-Hosila-Lan-Key");
    let session_token = get_header(&request, "X-Hosila-Session");
    let lane_header = get_header(&request, "X-Hosila-Lane");
    let label_mode_header = get_header(&request, "X-Hosila-Label-Mode");

    let mut body_str = String::new();
    let _ = request.as_reader().read_to_string(&mut body_str);
    let args: Value = if body_str.trim().is_empty() {
        json!({})
    } else {
        match serde_json::from_str(&body_str) {
            Ok(v) => v,
            Err(e) => {
                send_json(request, 400, json!({ "error": format!("Invalid JSON body: {}", e) }));
                return;
            }
        }
    };

    match dispatch_lan_command(
        &cmd,
        args,
        &lan_key,
        &session_token,
        &lane_header,
        &label_mode_header,
        db,
        session,
    ) {
        Ok(resp) => send_json(request, 200, serde_json::to_value(resp).unwrap_or(json!({}))),
        Err(AppError::Unauthorized(msg)) => send_json(request, 401, json!({ "error": msg })),
        Err(AppError::Forbidden(msg)) => send_json(request, 403, json!({ "error": msg })),
        Err(AppError::NotFound(msg)) => send_json(request, 404, json!({ "error": msg })),
        Err(AppError::Conflict(msg)) => send_json(request, 409, json!({ "error": msg })),
        Err(e) => send_json(request, 400, json!({ "error": e.to_string() })),
    }
}

fn require_lan_user(conn: &Connection, session: &SessionState, token: &str) -> AppResult<(StaffUser, String)> {
    let Some((staff_id, lane)) = session.resolve_lan_session(token) else {
        return Err(AppError::Unauthorized("Please sign in with your PIN.".into()));
    };
    let user = load_staff_user(conn, staff_id)?
        .ok_or_else(|| AppError::Unauthorized("Staff account not found.".into()))?;
    if !user.active || !user.can_login {
        return Err(AppError::Unauthorized("Staff account is inactive.".into()));
    }
    Ok((user, lane))
}

fn require_lan_perm(
    conn: &Connection,
    session: &SessionState,
    token: &str,
    perm: &str,
) -> AppResult<(StaffUser, String)> {
    let (user, lane) = require_lan_user(conn, session, token)?;
    if user.role_name == "Owner" || user.permissions.iter().any(|p| p == perm) {
        Ok((user, lane))
    } else {
        Err(AppError::Forbidden(format!("You do not have permission '{}'.", perm)))
    }
}

fn capture_new_print_jobs(conn: &Connection, after_id: i64) -> Vec<LocalPrintJobPayload> {
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, kind, payload FROM print_jobs WHERE id > ?1 ORDER BY id ASC",
    ) else {
        return Vec::new();
    };
    let rows: Vec<(i64, String, Vec<u8>)> = stmt
        .query_map(params![after_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .ok()
        .map(|it| it.filter_map(|r| r.ok()).collect())
        .unwrap_or_default();
    drop(stmt);

    let mut out = Vec::with_capacity(rows.len());
    for (id, kind, bytes) in rows {
        // Mark as sent on Host so Host's PrintQueue never prints Client Lane receipts!
        let _ = conn.execute("UPDATE print_jobs SET status = 'sent' WHERE id = ?1", params![id]);
        out.push(LocalPrintJobPayload {
            kind,
            target: "receipt".into(),
            data_b64: STANDARD.encode(&bytes),
        });
    }
    out
}

fn parse_arg<T: for<'de> Deserialize<'de>>(args: &Value, key: &str) -> AppResult<T> {
    let v = args
        .get(key)
        .cloned()
        .ok_or_else(|| AppError::Validation(format!("Missing argument '{}'.", key)))?;
    serde_json::from_value(v).map_err(|e| AppError::Validation(format!("Invalid '{}': {}", key, e)))
}

fn parse_opt<T: for<'de> Deserialize<'de>>(args: &Value, key: &str) -> Option<T> {
    args.get(key).and_then(|v| {
        if v.is_null() {
            None
        } else {
            serde_json::from_value(v.clone()).ok()
        }
    })
}

#[allow(clippy::too_many_arguments)]
fn dispatch_lan_command(
    cmd: &str,
    args: Value,
    lan_key: &str,
    session_token: &str,
    lane_header: &str,
    label_mode_header: &str,
    db: &DbState,
    session: &SessionState,
) -> AppResult<LanInvokeResponse> {
    let mut conn = db.lock_conn()?;

    // Verify LAN pairing code on every command
    let expected_key = get_setting(&conn, "lan_pairing_code");
    if expected_key.trim().is_empty() || lan_key.trim() != expected_key.trim() {
        return Err(AppError::Forbidden(
            "Invalid LAN pairing code. Check Settings -> Network & Lanes on the Host PC.".into(),
        ));
    }

    let lane = if lane_header.trim().is_empty() {
        "Lane 2".to_string()
    } else {
        lane_header.trim().to_string()
    };

    let max_pj_id: i64 = conn
        .query_row("SELECT COALESCE(MAX(id), 0) FROM print_jobs", [], |r| r.get(0))
        .unwrap_or(0);
    let mut extra_prints: Vec<LocalPrintJobPayload> = Vec::new();

    let data: Value = match cmd {
        // ---- Public (paired) auth & bootstrap ----
        "get_bootstrap" => {
            let boot = build_bootstrap_conn(&conn, Some(&lane))?;
            serde_json::to_value(boot)?
        }
        "get_license_status" => {
            let st = crate::license::get_license_status_conn(&conn)?;
            serde_json::to_value(st)?
        }
        "login_pin" => {
            let staff_id: Option<i64> = parse_opt(&args, "staffId").or_else(|| parse_opt(&args, "staff_id"));
            let pin: String = parse_arg(&args, "pin")?;
            let user = authenticate_pin_conn(&conn, session, staff_id, &pin)?;
            let tok = session.create_lan_session(user.id, lane.clone());
            json!({ "user": user, "session_token": tok })
        }
        "logout" => {
            session.remove_lan_session(session_token);
            Value::Null
        }
        "get_current_user" => {
            if let Some((uid, _)) = session.resolve_lan_session(session_token) {
                let u = load_staff_user(&conn, uid)?;
                serde_json::to_value(u)?
            } else {
                Value::Null
            }
        }
        "check_approver_pin" => {
            let (user, _) = require_lan_user(&conn, session, session_token)?;
            let pin: String = parse_arg(&args, "pin")?;
            let perm: String = parse_arg(&args, "perm")?;
            let approver = verify_approver_pin_conn(&conn, &pin, &perm, Some(user.id), Some(session))?;
            serde_json::to_value(approver)?
        }

        // ---- Barcodes & Label Printing ----
        "lookup_barcode" => {
            let _ = require_lan_user(&conn, session, session_token)?;
            let code: String = parse_arg(&args, "code")?;
            let res = lookup_barcode_conn(&conn, &code)?;
            serde_json::to_value(res)?
        }
        "save_item_barcode" => {
            crate::license::require_writable_license(&conn)?;
            let _ = require_lan_perm(&conn, session, session_token, "menu_edit")?;
            let input: SaveItemBarcodeInput = parse_arg(&args, "input")?;
            let res = save_item_barcode_conn(&conn, &input)?;
            serde_json::to_value(res)?
        }
        "delete_item_barcode" => {
            crate::license::require_writable_license(&conn)?;
            let _ = require_lan_perm(&conn, session, session_token, "menu_edit")?;
            let id: i64 = parse_arg(&args, "id")?;
            conn.execute("DELETE FROM item_barcodes WHERE id = ?1", params![id])?;
            Value::Null
        }
        "generate_item_barcode" => {
            crate::license::require_writable_license(&conn)?;
            let _ = require_lan_perm(&conn, session, session_token, "menu_edit")?;
            let mid: i64 = parse_arg(&args, "menuItemId").or_else(|_| parse_arg(&args, "menu_item_id"))?;
            let res = generate_item_barcode_conn(&conn, mid)?;
            serde_json::to_value(res)?
        }
        "print_weighed_label" => {
            let _ = require_lan_user(&conn, session, session_token)?;
            let mid: i64 = parse_arg(&args, "menuItemId").or_else(|_| parse_arg(&args, "menu_item_id"))?;
            let weight_kg: f64 = parse_arg(&args, "weightKg").or_else(|_| parse_arg(&args, "weight_kg"))?;
            let copies: Option<u32> = parse_opt(&args, "copies");
            let (res, payload, kind) = build_weighed_label_conn(&conn, mid, weight_kg, copies)?;
            let (target, bytes) = render_label_bytes_for_mode(&conn, &payload, Some(label_mode_header))?;
            extra_prints.push(LocalPrintJobPayload {
                kind,
                target,
                data_b64: STANDARD.encode(&bytes),
            });
            serde_json::to_value(res)?
        }
        "print_item_barcode_label" => {
            let _ = require_lan_user(&conn, session, session_token)?;
            let mid: i64 = parse_arg(&args, "menuItemId").or_else(|_| parse_arg(&args, "menu_item_id"))?;
            let barcode: Option<String> = parse_opt(&args, "barcode");
            let copies: Option<u32> = parse_opt(&args, "copies");
            let (res, payload, kind) = build_item_label_conn(&conn, mid, barcode, copies)?;
            let (target, bytes) = render_label_bytes_for_mode(&conn, &payload, Some(label_mode_header))?;
            extra_prints.push(LocalPrintJobPayload {
                kind,
                target,
                data_b64: STANDARD.encode(&bytes),
            });
            serde_json::to_value(res)?
        }

        // ---- Menu & Categories ----
        "save_category" => {
            crate::license::require_writable_license(&conn)?;
            let _ = require_lan_perm(&conn, session, session_token, "menu_edit")?;
            let input: SaveCategoryInput = parse_arg(&args, "input")?;
            serde_json::to_value(save_category_conn(&conn, &input)?)?
        }
        "delete_category" => {
            crate::license::require_writable_license(&conn)?;
            let _ = require_lan_perm(&conn, session, session_token, "menu_edit")?;
            let id: i64 = parse_arg(&args, "id")?;
            conn.execute("DELETE FROM categories WHERE id = ?1", params![id])?;
            Value::Null
        }
        "save_menu_item" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_perm(&conn, session, session_token, "menu_edit")?;
            let input: SaveMenuItemInput = parse_arg(&args, "input")?;
            serde_json::to_value(save_menu_item_conn(&conn, user.id, &input)?)?
        }
        "toggle_menu_item_available" => {
            crate::license::require_writable_license(&conn)?;
            let _ = require_lan_perm(&conn, session, session_token, "menu_edit")?;
            let id: i64 = parse_arg(&args, "id")?;
            let available: bool = parse_arg(&args, "available")?;
            conn.execute(
                "UPDATE menu_items SET available = ?1 WHERE id = ?2",
                params![if available { 1 } else { 0 }, id],
            )?;
            Value::Null
        }
        "delete_menu_item" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_perm(&conn, session, session_token, "menu_edit")?;
            let id: i64 = parse_arg(&args, "id")?;
            delete_menu_item_conn(&conn, user.id, id)?;
            Value::Null
        }

        // ---- Orders, Tabs, Holds, History ----
        "place_order" => {
            crate::license::require_writable_license(&conn)?;
            let mut input: PlaceOrderInput = parse_arg(&args, "input")?;
            let perm = if input.kind == "quick" { "settle" } else { "sell" };
            let (user, sess_lane) = require_lan_perm(&conn, session, session_token, perm)?;
            if input.lane_name.is_none() {
                input.lane_name = Some(if !lane_header.is_empty() { lane.clone() } else { sess_lane });
            }
            let detail = place_order_conn(&mut conn, &user, &input, Some(session))?;
            serde_json::to_value(detail)?
        }
        "add_round_to_tab" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_perm(&conn, session, session_token, "sell")?;
            let input: AddRoundInput = parse_arg(&args, "input")?;
            let detail = add_round_to_tab_conn(&mut conn, &user, &input)?;
            serde_json::to_value(detail)?
        }
        "list_open_tabs" => {
            let _ = require_lan_user(&conn, session, session_token)?;
            serde_json::to_value(list_open_tabs_conn(&conn)?)?
        }
        "list_held_orders" => {
            let _ = require_lan_user(&conn, session, session_token)?;
            serde_json::to_value(list_held_orders_conn(&conn)?)?
        }
        "recall_held_order" => {
            let _ = require_lan_user(&conn, session, session_token)?;
            let order_id: i64 = parse_arg(&args, "orderId").or_else(|_| parse_arg(&args, "order_id"))?;
            serde_json::to_value(recall_held_order_conn(&conn, order_id)?)?
        }
        "discard_held_order" => {
            let _ = require_lan_user(&conn, session, session_token)?;
            let order_id: i64 = parse_arg(&args, "orderId").or_else(|_| parse_arg(&args, "order_id"))?;
            discard_held_order_conn(&conn, order_id)?;
            Value::Null
        }
        "list_order_history" => {
            let _ = require_lan_user(&conn, session, session_token)?;
            let filter: HistoryFilter = parse_arg(&args, "filter")?;
            serde_json::to_value(list_order_history_conn(&conn, &filter)?)?
        }
        "get_order_detail" => {
            let _ = require_lan_user(&conn, session, session_token)?;
            let order_id: i64 = parse_arg(&args, "orderId").or_else(|_| parse_arg(&args, "order_id"))?;
            serde_json::to_value(load_order_detail_conn(&conn, order_id)?)?
        }
        "print_tab_bill" => {
            let (user, _) = require_lan_perm(&conn, session, session_token, "print_bill")?;
            let order_id: i64 = parse_arg(&args, "orderId").or_else(|_| parse_arg(&args, "order_id"))?;
            print_tab_bill_conn(&conn, &user, order_id)?;
            Value::Null
        }
        "reprint_receipt" => {
            let (user, _) = require_lan_perm(&conn, session, session_token, "print_bill")?;
            let order_id: i64 = parse_arg(&args, "orderId").or_else(|_| parse_arg(&args, "order_id"))?;
            reprint_receipt_conn(&conn, &user, order_id)?;
            Value::Null
        }
        "settle_tab" => {
            crate::license::require_writable_license(&conn)?;
            let (user, sess_lane) = require_lan_perm(&conn, session, session_token, "settle")?;
            let mut input: SettleTabInput = parse_arg(&args, "input")?;
            if input.lane_name.is_none() {
                input.lane_name = Some(if !lane_header.is_empty() { lane.clone() } else { sess_lane });
            }
            serde_json::to_value(settle_tab_conn(&mut conn, &user, &input, Some(session))?)?
        }
        "transfer_tab" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_perm(&conn, session, session_token, "tab_manage")?;
            let input: TransferTabInput = parse_arg(&args, "input")?;
            serde_json::to_value(transfer_tab_conn(&conn, user.id, &input)?)?
        }
        "merge_tabs" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_perm(&conn, session, session_token, "tab_manage")?;
            let target_id: i64 = parse_arg(&args, "targetOrderId").or_else(|_| parse_arg(&args, "target_order_id"))?;
            let source_id: i64 = parse_arg(&args, "sourceOrderId").or_else(|_| parse_arg(&args, "source_order_id"))?;
            serde_json::to_value(merge_tabs_conn(&mut conn, user.id, target_id, source_id)?)?
        }
        "split_tab" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_perm(&conn, session, session_token, "tab_manage")?;
            let input: SplitTabInput = parse_arg(&args, "input")?;
            serde_json::to_value(split_tab_conn(&mut conn, user.id, &input)?)?
        }
        "void_order_item" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_user(&conn, session, session_token)?;
            let input: VoidItemInput = parse_arg(&args, "input")?;
            serde_json::to_value(void_order_item_conn(&mut conn, &user, &input, Some(session))?)?
        }
        "refund_settled_order" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_user(&conn, session, session_token)?;
            let input: RefundOrderInput = parse_arg(&args, "input")?;
            serde_json::to_value(refund_settled_order_conn(&mut conn, &user, &input, Some(session))?)?
        }

        // ---- Stock & Suppliers ----
        "restock_drink" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_perm(&conn, session, session_token, "inventory_stock")?;
            let input: RestockInput = parse_arg(&args, "input")?;
            serde_json::to_value(restock_drink_conn(&mut conn, user.id, &input)?)?
        }
        "adjust_stock" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_perm(&conn, session, session_token, "inventory_stock")?;
            let input: AdjustStockInput = parse_arg(&args, "input")?;
            serde_json::to_value(adjust_stock_conn(&mut conn, user.id, &input)?)?
        }
        "list_stock_movements" => {
            let _ = require_lan_user(&conn, session, session_token)?;
            let filter: MovementsFilter = parse_arg(&args, "filter")?;
            serde_json::to_value(list_stock_movements_conn(&conn, &filter)?)?
        }
        "list_suppliers" => {
            let _ = require_lan_user(&conn, session, session_token)?;
            serde_json::to_value(list_suppliers_conn(&conn)?)?
        }

        // ---- Reports & Shifts ----
        "get_sales_report" => {
            let _ = require_lan_perm(&conn, session, session_token, "finance_reports")?;
            let input: DateRangeInput = parse_arg(&args, "input")?;
            serde_json::to_value(build_sales_report_conn(&conn, &input)?)?
        }
        "get_analysis_report" => {
            let _ = require_lan_perm(&conn, session, session_token, "finance_reports")?;
            let input: DateRangeInput = parse_arg(&args, "input")?;
            serde_json::to_value(build_analysis_report_conn(&conn, &input)?)?
        }
        "get_stock_reconciliation" => {
            let _ = require_lan_perm(&conn, session, session_token, "finance_reports")?;
            let input: StockReconciliationInput = parse_arg(&args, "input")?;
            serde_json::to_value(build_stock_reconciliation_conn(&conn, &input)?)?
        }
        "open_shift" => {
            crate::license::require_writable_license(&conn)?;
            let (user, sess_lane) = require_lan_perm(&conn, session, session_token, "sell")?;
            let opening_float: i64 = parse_arg(&args, "openingFloat").or_else(|_| parse_arg(&args, "opening_float"))?;
            let ln = parse_opt::<String>(&args, "laneName")
                .or_else(|| parse_opt::<String>(&args, "lane_name"))
                .unwrap_or_else(|| if !lane_header.is_empty() { lane.clone() } else { sess_lane });
            serde_json::to_value(open_shift_conn(&conn, user.id, opening_float, Some(&ln))?)?
        }
        "record_cash_drop" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_perm(&conn, session, session_token, "settle")?;
            let input: CashDropInput = parse_arg(&args, "input")?;
            serde_json::to_value(record_cash_drop_conn(&conn, &user, &input)?)?
        }
        "get_shift_report" => {
            let _ = require_lan_perm(&conn, session, session_token, "x_report")
                .or_else(|_| require_lan_perm(&conn, session, session_token, "finance_reports"))?;
            let shift_id: i64 = parse_arg(&args, "shiftId").or_else(|_| parse_arg(&args, "shift_id"))?;
            let (shift, _) = load_shift_by_id(&conn, shift_id)?;
            let rtype = if shift.closed_at.is_some() { "Z-REPORT" } else { "X-REPORT" };
            serde_json::to_value(build_shift_report_conn(&conn, shift_id, rtype)?)?
        }
        "close_shift" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_perm(&conn, session, session_token, "settle")?;
            let input: CloseShiftInput = parse_arg(&args, "input")?;
            serde_json::to_value(close_shift_conn(&conn, &user, &input)?)?
        }
        "list_shifts" => {
            let _ = require_lan_user(&conn, session, session_token)?;
            serde_json::to_value(list_shifts_conn(&conn)?)?
        }
        "print_shift_report" => {
            let _ = require_lan_perm(&conn, session, session_token, "x_report")
                .or_else(|_| require_lan_perm(&conn, session, session_token, "finance_reports"))?;
            let shift_id: i64 = parse_arg(&args, "shiftId").or_else(|_| parse_arg(&args, "shift_id"))?;
            print_shift_report_conn(&conn, shift_id)?;
            Value::Null
        }

        // ---- Settings (Owner/Manager) ----
        "save_settings" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_perm(&conn, session, session_token, "settings")?;
            let entries: HashMap<String, String> = parse_arg(&args, "entries")?;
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
                &json!({ "keys": entries.keys().collect::<Vec<_>>(), "lane": lane }),
            )?;
            Value::Null
        }
        "save_staff" => {
            crate::license::require_writable_license(&conn)?;
            let (user, _) = require_lan_perm(&conn, session, session_token, "settings")?;
            let input: SaveStaffInput = parse_arg(&args, "input")?;
            serde_json::to_value(save_staff_conn(&conn, user.id, &input)?)?
        }
        "list_staff" => {
            let _ = require_lan_perm(&conn, session, session_token, "settings")?;
            serde_json::to_value(list_all_staff(&conn)?)?
        }
        "update_role_permissions" => {
            crate::license::require_writable_license(&conn)?;
            let _ = require_lan_perm(&conn, session, session_token, "settings")?;
            let role_id: i64 = parse_arg(&args, "roleId").or_else(|_| parse_arg(&args, "role_id"))?;
            let permissions: Vec<String> = parse_arg(&args, "permissions")?;
            let role_name: String = conn.query_row("SELECT name FROM roles WHERE id = ?1", params![role_id], |r| r.get(0))?;
            if role_name == "Owner" {
                return Err(AppError::Validation("Owner permissions cannot be modified.".into()));
            }
            conn.execute("DELETE FROM role_permissions WHERE role_id = ?1", params![role_id])?;
            for p in &permissions {
                conn.execute("INSERT OR IGNORE INTO role_permissions(role_id, perm) VALUES (?1, ?2)", params![role_id, p.trim()])?;
            }
            serde_json::to_value(list_all_roles(&conn)?)?
        }
        "save_payment_method" => {
            crate::license::require_writable_license(&conn)?;
            let _ = require_lan_perm(&conn, session, session_token, "settings")?;
            let input: SavePaymentMethodInput = parse_arg(&args, "input")?;
            let id = if let Some(pid) = input.id {
                conn.execute(
                    "UPDATE payment_methods SET name = ?1, type = ?2, active = ?3, sort = ?4 WHERE id = ?5",
                    params![input.name.trim(), input.r#type.trim(), if input.active { 1 } else { 0 }, input.sort, pid],
                )?;
                pid
            } else {
                conn.execute(
                    "INSERT INTO payment_methods(name, type, active, sort) VALUES (?1, ?2, ?3, ?4)",
                    params![input.name.trim(), input.r#type.trim(), if input.active { 1 } else { 0 }, input.sort],
                )?;
                conn.last_insert_rowid()
            };
            json!({ "id": id, "name": input.name.trim(), "type": input.r#type.trim(), "active": input.active, "sort": input.sort })
        }
        "save_tax" => {
            crate::license::require_writable_license(&conn)?;
            let _ = require_lan_perm(&conn, session, session_token, "settings")?;
            let input: SaveTaxInput = parse_arg(&args, "input")?;
            let id = if let Some(tid) = input.id {
                conn.execute(
                    "UPDATE taxes SET name = ?1, rate_bp = ?2, inclusive = ?3, active = ?4 WHERE id = ?5",
                    params![input.name.trim(), input.rate_bp, if input.inclusive { 1 } else { 0 }, if input.active { 1 } else { 0 }, tid],
                )?;
                tid
            } else {
                conn.execute(
                    "INSERT INTO taxes(name, rate_bp, inclusive, active) VALUES (?1, ?2, ?3, ?4)",
                    params![input.name.trim(), input.rate_bp, if input.inclusive { 1 } else { 0 }, if input.active { 1 } else { 0 }],
                )?;
                conn.last_insert_rowid()
            };
            json!({ "id": id, "name": input.name.trim(), "rate_bp": input.rate_bp, "inclusive": input.inclusive, "active": input.active })
        }
        "delete_tax" => {
            crate::license::require_writable_license(&conn)?;
            let _ = require_lan_perm(&conn, session, session_token, "settings")?;
            let id: i64 = parse_arg(&args, "id")?;
            conn.execute("DELETE FROM taxes WHERE id = ?1", params![id])?;
            Value::Null
        }

        _ => {
            return Err(AppError::NotFound(format!(
                "Command '{}' is not available over LAN (run on Host PC).",
                cmd
            )));
        }
    };

    let mut local_prints = capture_new_print_jobs(&conn, max_pj_id);
    local_prints.extend(extra_prints);

    Ok(LanInvokeResponse { data, local_prints })
}

#[derive(Serialize)]
pub struct LanStatusInfo {
    pub running: bool,
    pub port: Option<u16>,
    pub local_ips: Vec<String>,
}

/// Discovers the primary LAN IPv4 address(es) of this Host PC (no external packets sent).
pub fn detect_local_ips() -> Vec<String> {
    let mut ips = Vec::new();
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("10.255.255.255:1").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                let ip = addr.ip().to_string();
                if !ip.starts_with("127.") && ip != "0.0.0.0" && !ips.contains(&ip) {
                    ips.push(ip);
                }
            }
        }
    }
    if ips.is_empty() {
        ips.push("127.0.0.1".into());
    }
    ips
}

#[tauri::command]
pub fn get_lan_status(lan: State<'_, LanServerState>) -> AppResult<LanStatusInfo> {
    let port = lan.running_port();
    Ok(LanStatusInfo {
        running: port.is_some(),
        port,
        local_ips: detect_local_ips(),
    })
}

#[tauri::command]
pub fn restart_lan_server(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    lan: State<'_, LanServerState>,
) -> AppResult<LanStatusInfo> {
    let port = lan.sync_with_settings((*db).clone(), (*session).clone())?;
    Ok(LanStatusInfo {
        running: port.is_some(),
        port,
        local_ips: detect_local_ips(),
    })
}
