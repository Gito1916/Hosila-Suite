pub mod commands;
pub mod db;
pub mod error;
pub mod lan_server;
pub mod license;
pub mod models;
pub mod print;

use std::thread;
use std::time::Duration;

use tauri::{Manager, RunEvent};

use crate::commands::auth::SessionState;
use crate::commands::backup::{create_backup_conn, ensure_daily_backup_conn};
use crate::db::{configure_connection, DbState};
use crate::lan_server::LanServerState;
use crate::print::queue::PrintQueue;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::current_dir().unwrap().join("hosila_pos_data"));

            let db_state = DbState::open(data_dir).expect("Failed to initialize SQLite database");

            // Automatic daily backup on startup if none created today
            if let Ok(conn) = db_state.lock_conn() {
                ensure_daily_backup_conn(&conn, &db_state.data_dir);
            }

            // M3: Hourly background check so POS PCs left running overnight still get daily backups
            let bg_db_path = db_state.db_path.clone();
            let bg_data_dir = db_state.data_dir.clone();
            thread::spawn(move || loop {
                thread::sleep(Duration::from_secs(3600));
                if let Ok(conn) = rusqlite::Connection::open(&bg_db_path) {
                    let _ = configure_connection(&conn);
                    ensure_daily_backup_conn(&conn, &bg_data_dir);
                }
            });

            let print_queue = PrintQueue::start(db_state.db_path.clone(), app.handle().clone());
            let session_state = SessionState::new();
            let lan_server = LanServerState::new();
            let _ = lan_server.sync_with_settings(db_state.clone(), session_state.clone());

            app.manage(db_state);
            app.manage(session_state);
            app.manage(print_queue);
            app.manage(lan_server);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Auth & bootstrap
            commands::auth::get_bootstrap,
            commands::auth::complete_first_run,
            commands::auth::login_pin,
            commands::auth::logout,
            commands::auth::get_current_user,
            commands::auth::check_approver_pin,
            // Offline licensing
            commands::license::get_license_status,
            commands::license::start_offline_trial,
            commands::license::activate_license,
            // Menu & categories
            commands::menu::save_category,
            commands::menu::delete_category,
            commands::menu::save_menu_item,
            commands::menu::toggle_menu_item_available,
            commands::menu::delete_menu_item,
            commands::menu::export_menu_csv,
            commands::menu::import_menu_csv,
            // Barcodes & label printing
            commands::barcodes::lookup_barcode,
            commands::barcodes::save_item_barcode,
            commands::barcodes::delete_item_barcode,
            commands::barcodes::generate_item_barcode,
            commands::barcodes::print_weighed_label,
            commands::barcodes::print_item_barcode_label,
            commands::barcodes::test_label_print,
            commands::barcodes::open_cash_drawer_local,
            commands::barcodes::print_raw_bytes_local,
            // Orders (POS)
            commands::orders::place_order,
            commands::orders::add_round_to_tab,
            // Tabs, holds & history
            commands::tabs::list_open_tabs,
            commands::tabs::list_held_orders,
            commands::tabs::recall_held_order,
            commands::tabs::discard_held_order,
            commands::tabs::list_order_history,
            commands::tabs::get_order_detail,
            commands::tabs::print_tab_bill,
            commands::tabs::reprint_receipt,
            commands::tabs::reprint_docket,
            commands::tabs::settle_tab,
            commands::tabs::transfer_tab,
            commands::tabs::merge_tabs,
            commands::tabs::split_tab,
            commands::tabs::void_order_item,
            commands::tabs::refund_settled_order,
            // Stock & suppliers
            commands::stock::restock_drink,
            commands::stock::adjust_stock,
            commands::stock::post_stock_count,
            commands::stock::list_stock_movements,
            commands::stock::list_suppliers,
            commands::stock::save_supplier,
            commands::stock::delete_supplier,
            // Reports
            commands::reports::get_sales_report,
            commands::reports::get_analysis_report,
            commands::reports::get_stock_reconciliation,
            commands::reports::export_sales_excel,
            commands::reports::export_stock_reconciliation_excel,
            commands::reports::export_sales_pdf,
            commands::reports::print_sales_summary,
            commands::reports::open_exports_folder,
            // Shifts
            commands::shifts::open_shift,
            commands::shifts::record_cash_drop,
            commands::shifts::get_shift_report,
            commands::shifts::close_shift,
            commands::shifts::list_shifts,
            commands::shifts::print_shift_report,
            // Settings & audit
            commands::settings::save_settings,
            commands::settings::save_staff,
            commands::settings::list_staff,
            commands::settings::update_role_permissions,
            commands::settings::save_payment_method,
            commands::settings::save_tax,
            commands::settings::delete_tax,
            commands::settings::list_audit_log,
            // Printing
            commands::printing::list_printers,
            commands::printing::save_local_printer_settings,
            commands::printing::test_print,
            commands::printing::list_failed_print_jobs,
            commands::printing::retry_print_job,
            commands::printing::dismiss_print_job,
            // LAN multi-lane host server
            lan_server::get_lan_status,
            lan_server::restart_lan_server,
            // Backup & restore
            commands::backup::backup_now,
            commands::backup::list_backups,
            commands::backup::restore_backup,
        ])
        .build(tauri::generate_context!())
        .expect("Error while building Hosila POS");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(db) = app_handle.try_state::<DbState>() {
                if let Ok(conn) = db.conn.lock() {
                    if crate::db::get_setting_bool(&conn, "setup_completed") {
                        let _ = create_backup_conn(&conn, &db.data_dir, "on_close");
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod integration_tests {
    use crate::commands::auth::{
        hash_pin, load_staff_user, verify_approver_pin_conn, verify_pin_hash, SessionState,
    };
    use crate::commands::backup::rotate_backups_for_tag;
    use crate::commands::barcodes::{
        lookup_barcode_conn, save_item_barcode_conn, BarcodeLookupResult, SaveItemBarcodeInput,
    };
    use crate::commands::menu::{delete_menu_item_conn, save_menu_item_conn, SaveMenuItemInput};
    use crate::commands::orders::{
        add_round_to_tab_conn, place_order_conn, AddRoundInput, OrderItemInput, PaymentInput,
        PlaceOrderInput,
    };
    use crate::commands::reports::{
        build_sales_report_conn, build_stock_reconciliation_conn,
        write_stock_reconciliation_excel_to_path, DateRangeInput, StockReconciliationInput,
    };
    use crate::commands::settings::{save_staff_conn, SaveStaffInput};
    use crate::commands::shifts::{
        build_shift_report_conn, close_shift_conn, open_shift_conn, CloseShiftInput,
    };
    use crate::commands::tabs::{
        list_held_orders_conn, merge_tabs_conn, recall_held_order_conn, refund_settled_order_conn,
        settle_tab_conn, split_tab_conn, void_order_item_conn, RefundOrderInput, SettleTabInput,
        SplitItemSelection, SplitTabInput, VoidItemInput,
    };
    use crate::db::{now_iso, set_setting, DbState};
    use crate::lan_server::LanServerState;
    use crate::models::StaffUser;
    use crate::print::labels::build_weighed_ean13;
    use rusqlite::{params, Connection};

    struct Fixture {
        db: DbState,
        owner: StaffUser,
        waiter_id: i64,
        drink_id: i64,
        food_id: i64,
        cash_pm_id: i64,
        card_pm_id: i64,
    }

    fn setup_fixture() -> Fixture {
        let db = DbState::open_in_memory().expect("in-memory db");
        let conn = db.lock_conn().unwrap();

        let owner_role: i64 = conn
            .query_row("SELECT id FROM roles WHERE name = 'Owner'", [], |r| r.get(0))
            .unwrap();
        let waiter_role: i64 = conn
            .query_row("SELECT id FROM roles WHERE name = 'Waiter'", [], |r| r.get(0))
            .unwrap();
        let h = hash_pin("1234").unwrap();
        conn.execute(
            "INSERT INTO staff(name, role_id, pin_hash, can_login, active, created_at) VALUES ('Amaka', ?1, ?2, 1, 1, ?3)",
            params![owner_role, h, now_iso()],
        )
        .unwrap();
        let owner_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO staff(name, role_id, pin_hash, can_login, active, created_at) VALUES ('Musa', ?1, '', 0, 1, ?2)",
            params![waiter_role, now_iso()],
        )
        .unwrap();
        let waiter_id = conn.last_insert_rowid();

        let drink_cat: i64 = conn
            .query_row("SELECT id FROM categories WHERE type = 'drink' LIMIT 1", [], |r| r.get(0))
            .unwrap();
        let food_cat: i64 = conn
            .query_row("SELECT id FROM categories WHERE type = 'food' LIMIT 1", [], |r| r.get(0))
            .unwrap();
        conn.execute(
            "INSERT INTO menu_items(category_id, type, name, unit, price, cost, track_stock, stock_qty, low_stock_at, available, archived, sort)
             VALUES (?1, 'drink', 'Star Lager', 'Bottle', 80000, 50000, 1, 10.0, 3.0, 1, 0, 1)",
            params![drink_cat],
        )
        .unwrap();
        let drink_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO menu_items(category_id, type, name, unit, price, cost, track_stock, stock_qty, low_stock_at, available, archived, sort)
             VALUES (?1, 'food', 'Jollof Rice', 'Portion', 250000, 0, 0, 0.0, 0.0, 1, 0, 1)",
            params![food_cat],
        )
        .unwrap();
        let food_id = conn.last_insert_rowid();

        let cash_pm_id: i64 = conn
            .query_row("SELECT id FROM payment_methods WHERE type = 'cash' LIMIT 1", [], |r| r.get(0))
            .unwrap();
        let card_pm_id: i64 = conn
            .query_row("SELECT id FROM payment_methods WHERE type = 'card' LIMIT 1", [], |r| r.get(0))
            .unwrap();

        let owner = load_staff_user(&conn, owner_id).unwrap().unwrap();
        drop(conn);
        Fixture {
            db,
            owner,
            waiter_id,
            drink_id,
            food_id,
            cash_pm_id,
            card_pm_id,
        }
    }

    fn get_stock(conn: &Connection, item_id: i64) -> f64 {
        conn.query_row(
            "SELECT stock_qty FROM menu_items WHERE id = ?1",
            params![item_id],
            |r| r.get(0),
        )
        .unwrap()
    }

    #[test]
    fn quick_sale_stock_deduction_exact_payment_and_rejects_overpay() {
        let f = setup_fixture();
        let mut conn = f.db.lock_conn().unwrap();

        // Card overpayment must be rejected (H3)
        let overpay = place_order_conn(
            &mut conn,
            &f.owner,
            &PlaceOrderInput {
                kind: "quick".into(),
                waiter_id: Some(f.waiter_id),
                lane_name: None,
                table_no: None,
                customer_name: None,
                items: vec![OrderItemInput { menu_item_id: f.drink_id, qty: 2.0, notes: None, barcode_id: None }],
                payments: Some(vec![PaymentInput {
                    method_id: f.card_pm_id,
                    amount: 200_000, // total is 160,000
                    tendered: Some(200_000),
                }]),
                discount_total: None,
                discount_reason: None,
                approver_pin: None,
                skip_docket: None,
            },
            None,
        );
        assert!(overpay.is_err(), "card overpayment must be rejected");
        assert_eq!(get_stock(&conn, f.drink_id), 10.0);

        // Cash with tendered > amount (change) and exact applied amount succeeds
        let ok = place_order_conn(
            &mut conn,
            &f.owner,
            &PlaceOrderInput {
                kind: "quick".into(),
                waiter_id: Some(f.waiter_id),
                lane_name: None,
                table_no: None,
                customer_name: Some("Walk-in".into()),
                items: vec![
                    OrderItemInput { menu_item_id: f.drink_id, qty: 2.0, notes: Some("chilled".into()), barcode_id: None },
                    OrderItemInput { menu_item_id: f.food_id, qty: 1.0, notes: None, barcode_id: None },
                ],
                payments: Some(vec![PaymentInput {
                    method_id: f.cash_pm_id,
                    amount: 410_000,
                    tendered: Some(500_000),
                }]),
                discount_total: None,
                discount_reason: None,
                approver_pin: None,
                skip_docket: None,
            },
            None,
        )
        .expect("quick sale should succeed");

        assert_eq!(ok.order.status, "settled");
        assert_eq!(ok.payments[0].change, 90_000);
        assert_eq!(get_stock(&conn, f.drink_id), 8.0);

        // Quick sale queues both docket AND receipt (2 print jobs)
        let job_count: i64 = conn.query_row("SELECT COUNT(*) FROM print_jobs", [], |r| r.get(0)).unwrap();
        assert_eq!(job_count, 2);

        // Insufficient stock rejected cleanly
        let too_many = place_order_conn(
            &mut conn,
            &f.owner,
            &PlaceOrderInput {
                kind: "tab".into(),
                waiter_id: Some(f.waiter_id),
                lane_name: None,
                table_no: Some("9".into()),
                customer_name: None,
                items: vec![OrderItemInput { menu_item_id: f.drink_id, qty: 50.0, notes: None, barcode_id: None }],
                payments: None,
                discount_total: None,
                discount_reason: None,
                approver_pin: None,
                skip_docket: None,
            },
            None,
        );
        assert!(too_many.is_err());
    }

    #[test]
    fn tab_rounds_void_split_merge_and_settle_flow() {
        let f = setup_fixture();
        let mut conn = f.db.lock_conn().unwrap();

        // Open tab with 2 drinks
        let tab = place_order_conn(
            &mut conn,
            &f.owner,
            &PlaceOrderInput {
                kind: "tab".into(),
                waiter_id: Some(f.waiter_id),
                lane_name: None,
                table_no: Some("5".into()),
                customer_name: Some("John".into()),
                items: vec![OrderItemInput { menu_item_id: f.drink_id, qty: 2.0, notes: None, barcode_id: None }],
                payments: None,
                discount_total: None,
                discount_reason: None,
                approver_pin: None,
                skip_docket: None,
            },
            None,
        )
        .unwrap();
        assert_eq!(get_stock(&conn, f.drink_id), 8.0);

        // Add Round 2 with 1 food item
        let tab2 = add_round_to_tab_conn(
            &mut conn,
            &f.owner,
            &AddRoundInput {
                order_id: tab.order.id,
                waiter_id: f.waiter_id,
                items: vec![OrderItemInput { menu_item_id: f.food_id, qty: 1.0, notes: None, barcode_id: None }],
            },
        )
        .unwrap();
        assert_eq!(tab2.rounds.len(), 2);
        assert_eq!(tab2.order.total, 410_000);

        // Void the drink item -> stock returns to 10.0, total drops to 250,000
        let drink_order_item_id = tab2.rounds[0].items[0].id;
        let after_void = void_order_item_conn(
            &mut conn,
            &f.owner,
            &VoidItemInput {
                order_id: tab.order.id,
                order_item_id: drink_order_item_id,
                reason: "Wrong order".into(),
                approver_pin: "1234".into(),
            },
            None,
        )
        .unwrap();
        assert_eq!(get_stock(&conn, f.drink_id), 10.0);
        assert_eq!(after_void.order.total, 250_000);

        // Split all remaining items out -> source tab closes as 'merged' (M6)
        let food_item_id = after_void.rounds[1].items[0].id;
        let split_dest = split_tab_conn(
            &mut conn,
            f.owner.id,
            &SplitTabInput {
                source_order_id: tab.order.id,
                selections: vec![SplitItemSelection { order_item_id: food_item_id, qty: 1.0 }],
                new_table_no: Some("6".into()),
                new_customer_name: None,
            },
        )
        .unwrap();
        let src_status: String = conn
            .query_row("SELECT status FROM orders WHERE id = ?1", params![tab.order.id], |r| r.get(0))
            .unwrap();
        assert_eq!(src_status, "merged");

        // Open another tab and merge into split_dest (M7: source becomes 'merged')
        let tab_other = place_order_conn(
            &mut conn,
            &f.owner,
            &PlaceOrderInput {
                kind: "tab".into(),
                waiter_id: Some(f.waiter_id),
                lane_name: None,
                table_no: Some("7".into()),
                customer_name: None,
                items: vec![OrderItemInput { menu_item_id: f.drink_id, qty: 1.0, notes: None, barcode_id: None }],
                payments: None,
                discount_total: None,
                discount_reason: None,
                approver_pin: None,
                skip_docket: None,
            },
            None,
        )
        .unwrap();
        let merged = merge_tabs_conn(&mut conn, f.owner.id, split_dest.order.id, tab_other.order.id).unwrap();
        assert_eq!(merged.order.total, 330_000);
        let merged_src_status: String = conn
            .query_row("SELECT status FROM orders WHERE id = ?1", params![tab_other.order.id], |r| r.get(0))
            .unwrap();
        assert_eq!(merged_src_status, "merged");

        // Settle with split tender (200,000 cash + 130,000 card)
        let settled = settle_tab_conn(
            &mut conn,
            &f.owner,
            &SettleTabInput {
                order_id: merged.order.id,
                payments: vec![
                    PaymentInput { method_id: f.cash_pm_id, amount: 200_000, tendered: Some(200_000) },
                    PaymentInput { method_id: f.card_pm_id, amount: 130_000, tendered: Some(130_000) },
                ],
                discount_total: None,
                discount_reason: None,
                approver_pin: None,
                lane_name: None,
            },
            None,
        )
        .unwrap();
        assert_eq!(settled.order.status, "settled");
        assert_eq!(settled.payments.len(), 2);
    }

    #[test]
    fn shift_z_snapshot_immutability_and_cash_refund_accounting() {
        let f = setup_fixture();
        let mut conn = f.db.lock_conn().unwrap();
        set_setting(&conn, "printer_mode", "none").unwrap();

        // Shift 1: open with 50,000 float, sell 2 drinks (160,000 cash) + 1 drink (80,000 cash)
        let sh1 = open_shift_conn(&conn, f.owner.id, 50_000, None).unwrap();
        let ord1 = place_order_conn(
            &mut conn,
            &f.owner,
            &PlaceOrderInput {
                kind: "quick".into(),
                waiter_id: Some(f.waiter_id),
                lane_name: None,
                table_no: None,
                customer_name: None,
                items: vec![OrderItemInput { menu_item_id: f.drink_id, qty: 2.0, notes: None, barcode_id: None }],
                payments: Some(vec![PaymentInput { method_id: f.cash_pm_id, amount: 160_000, tendered: Some(160_000) }]),
                discount_total: None,
                discount_reason: None,
                approver_pin: None,
                skip_docket: None,
            },
            None,
        )
        .unwrap();
        let ord2 = place_order_conn(
            &mut conn,
            &f.owner,
            &PlaceOrderInput {
                kind: "quick".into(),
                waiter_id: Some(f.waiter_id),
                lane_name: None,
                table_no: None,
                customer_name: None,
                items: vec![OrderItemInput { menu_item_id: f.drink_id, qty: 1.0, notes: None, barcode_id: None }],
                payments: Some(vec![PaymentInput { method_id: f.cash_pm_id, amount: 80_000, tendered: Some(80_000) }]),
                discount_total: None,
                discount_reason: None,
                approver_pin: None,
                skip_docket: None,
            },
            None,
        )
        .unwrap();

        // Same-shift refund of ord2 (80,000): expected cash must drop once (50k + 160k = 210k), stock returns +1
        refund_settled_order_conn(
            &mut conn,
            &f.owner,
            &RefundOrderInput {
                order_id: ord2.order.id,
                reason: "Mistake".into(),
                approver_pin: "1234".into(),
            },
            None,
        )
        .unwrap();
        assert_eq!(get_stock(&conn, f.drink_id), 8.0);
        let x1 = build_shift_report_conn(&conn, sh1.id, "X-REPORT").unwrap();
        assert_eq!(x1.expected_cash, 210_000);

        // Close Shift 1 -> freezes Z-report snapshot (expected_cash = 210,000, total_sales = 160,000)
        let z1 = close_shift_conn(
            &conn,
            &f.owner,
            &CloseShiftInput {
                shift_id: sh1.id,
                counted_cash: 210_000,
                notes: None,
                force_with_open_tabs: Some(false),
                print_z_report: Some(false),
            },
        )
        .unwrap();
        assert_eq!(z1.expected_cash, 210_000);

        // Open Shift 2 with 200,000 float, then refund ord1 (from closed Shift 1!)
        let sh2 = open_shift_conn(&conn, f.owner.id, 200_000, None).unwrap();
        refund_settled_order_conn(
            &mut conn,
            &f.owner,
            &RefundOrderInput {
                order_id: ord1.order.id,
                reason: "Late refund".into(),
                approver_pin: "1234".into(),
            },
            None,
        )
        .unwrap();

        // M1: Closed Shift 1 Z-report snapshot MUST remain untouched (210,000 expected cash, 160,000 sales)!
        let z1_reloaded = build_shift_report_conn(&conn, sh1.id, "Z-REPORT").unwrap();
        assert_eq!(z1_reloaded.expected_cash, 210_000);
        assert_eq!(z1_reloaded.total_sales, 160_000);

        // M2: Active Shift 2 expected cash MUST drop by 160,000 cash refund payout (200,000 - 160,000 = 40,000)!
        let x2 = build_shift_report_conn(&conn, sh2.id, "X-REPORT").unwrap();
        assert_eq!(x2.total_payouts, 160_000);
        assert_eq!(x2.expected_cash, 40_000);
        // Stock fully restored to 10.0
        assert_eq!(get_stock(&conn, f.drink_id), 10.0);

        // Verify sales report builds cleanly
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        let sales = build_sales_report_conn(
            &conn,
            &DateRangeInput { date_from: today.clone(), date_to: today, shift_id: None },
        )
        .unwrap();
        assert_eq!(sales.grand_total, 0);
    }

    #[test]
    fn staff_unique_pin_last_owner_lockout_and_menu_archive() {
        let f = setup_fixture();
        let conn = f.db.lock_conn().unwrap();
        let cashier_role: i64 = conn
            .query_row("SELECT id FROM roles WHERE name = 'Cashier'", [], |r| r.get(0))
            .unwrap();

        // H5: Duplicate PIN rejected
        let dup = save_staff_conn(
            &conn,
            f.owner.id,
            &SaveStaffInput {
                id: None,
                name: "Bola".into(),
                role_id: cashier_role,
                pin: Some("1234".into()),
                can_login: true,
                active: true,
            },
        );
        assert!(dup.is_err(), "duplicate PIN must be rejected");

        // H6: Cannot deactivate or demote last active Owner
        let demote = save_staff_conn(
            &conn,
            f.owner.id,
            &SaveStaffInput {
                id: Some(f.owner.id),
                name: "Amaka".into(),
                role_id: cashier_role,
                pin: None,
                can_login: true,
                active: true,
            },
        );
        assert!(demote.is_err(), "cannot demote last active Owner");

        let deactivate = save_staff_conn(
            &conn,
            f.owner.id,
            &SaveStaffInput {
                id: Some(f.owner.id),
                name: "Amaka".into(),
                role_id: f.owner.role_id,
                pin: None,
                can_login: true,
                active: false,
            },
        );
        assert!(deactivate.is_err(), "cannot deactivate last active Owner");

        // H4: 5 wrong approver PINs trigger lockout
        let session = SessionState::new();
        for _ in 0..4 {
            assert!(verify_approver_pin_conn(&conn, "9999", "approve_void", Some(f.owner.id), Some(&session)).is_err());
        }
        let fifth = verify_approver_pin_conn(&conn, "9999", "approve_void", Some(f.owner.id), Some(&session));
        assert!(fifth.unwrap_err().to_string().contains("Locked"));
        // Even correct PIN is blocked during lockout
        assert!(verify_approver_pin_conn(&conn, "1234", "approve_void", Some(f.owner.id), Some(&session)).is_err());
        assert!(verify_pin_hash("1234", &hash_pin("1234").unwrap()));

        // H2: Archiving menu item preserves stock_movements
        conn.execute(
            "INSERT INTO stock_movements(menu_item_id, qty_delta, kind, unit_cost, reason, by_id, created_at)
             VALUES (?1, 10.0, 'restock', 50000, 'Opening', ?2, ?3)",
            params![f.drink_id, f.owner.id, now_iso()],
        )
        .unwrap();
        delete_menu_item_conn(&conn, f.owner.id, f.drink_id).unwrap();
        let mv_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM stock_movements WHERE menu_item_id = ?1",
                params![f.drink_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(mv_count, 1, "stock history must survive item archival");
    }

    #[test]
    fn backup_rotation_never_touches_foreign_db_files() {
        let dir = std::env::temp_dir().join(format!("hosila_bk_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let foreign = dir.join("other_app.db");
        std::fs::write(&foreign, b"important").unwrap();
        std::fs::write(dir.join("hosila_pos_daily_20260101_000000.db"), b"1").unwrap();
        std::fs::write(dir.join("hosila_pos_daily_20260102_000000.db"), b"2").unwrap();
        std::fs::write(dir.join("hosila_pos_manual_20260101_000000.db"), b"m").unwrap();

        rotate_backups_for_tag(&dir, "daily", 1);

        assert!(foreign.exists(), "foreign .db file must NEVER be deleted (H1)");
        assert!(
            dir.join("hosila_pos_manual_20260101_000000.db").exists(),
            "manual backup must not be evicted by daily rotation (M4)"
        );
        let daily_left = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("hosila_pos_daily_"))
            .count();
        assert_eq!(daily_left, 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn retail_barcodes_weighed_pack_hold_recall_and_multi_lane_shifts() {
        let f = setup_fixture();
        let mut conn = f.db.lock_conn().unwrap();
        set_setting(&conn, "business_mode", "retail").unwrap();

        let retail_cat: i64 = conn
            .query_row("SELECT id FROM categories WHERE type = 'retail' LIMIT 1", [], |r| r.get(0))
            .unwrap();

        // 1. Create a weighed product (auto-assigned PLU) and a regular retail product with pack barcode
        let meat = save_menu_item_conn(
            &conn,
            f.owner.id,
            &SaveMenuItemInput {
                id: None,
                category_id: Some(retail_cat),
                r#type: "retail".into(),
                name: "Fresh Beef".into(),
                sku: Some("BEEF-KG".into()),
                plu: None,
                sold_by: Some("weight".into()),
                unit: Some("kg".into()),
                price: 600_000, // 6,000.00 / kg
                cost: Some(450_000),
                track_stock: Some(true),
                stock_qty: Some(25.0),
                low_stock_at: Some(5.0),
                available: Some(true),
                sort: Some(1),
                initial_barcode: None,
            },
        )
        .unwrap();
        assert_eq!(meat.plu.len(), 5, "weighed product should receive a 5-digit PLU");

        let soda = save_menu_item_conn(
            &conn,
            f.owner.id,
            &SaveMenuItemInput {
                id: None,
                category_id: Some(retail_cat),
                r#type: "retail".into(),
                name: "Coke 50cl".into(),
                sku: Some("COKE-50".into()),
                plu: None,
                sold_by: Some("unit".into()),
                unit: Some("Bottle".into()),
                price: 50_000, // 500.00 each
                cost: Some(35_000),
                track_stock: Some(true),
                stock_qty: Some(48.0),
                low_stock_at: Some(12.0),
                available: Some(true),
                sort: Some(2),
                initial_barcode: Some("5449000000996".into()),
            },
        )
        .unwrap();

        // Add 6-pack barcode with special pack price (270,000 for 6 instead of 300,000)
        let pack_bc = save_item_barcode_conn(
            &conn,
            &SaveItemBarcodeInput {
                id: None,
                menu_item_id: soda.id,
                barcode: "5449000000997".into(),
                pack_qty: Some(6.0),
                pack_price: Some(270_000),
                label: Some("6-Pack".into()),
            },
        )
        .unwrap();

        // Lookup weighed EAN-13 barcode (1.250 kg -> 750,000 kobo)
        let weighed_code = build_weighed_ean13(&meat.plu, 1.25).unwrap();
        match lookup_barcode_conn(&conn, &weighed_code).unwrap() {
            BarcodeLookupResult::Weighed { item, weight_kg, computed_price, .. } => {
                assert_eq!(item.id, meat.id);
                assert!((weight_kg - 1.25).abs() < 1e-6);
                assert_eq!(computed_price, 750_000);
            }
            other => panic!("expected Weighed lookup, got {:?}", other),
        }

        // Lookup pack barcode
        match lookup_barcode_conn(&conn, "5449000000997").unwrap() {
            BarcodeLookupResult::Item { item, qty, unit_price, .. } => {
                assert_eq!(item.id, soda.id);
                assert_eq!(qty, 6.0);
                assert_eq!(unit_price, 45_000);
            }
            other => panic!("expected Item pack lookup, got {:?}", other),
        }

        // 2. Multi-lane independent shifts: Main Till and Lane 2 open shifts concurrently
        let sh_main = open_shift_conn(&conn, f.owner.id, 100_000, Some("Main Till")).unwrap();
        let sh_lane2 = open_shift_conn(&conn, f.owner.id, 50_000, Some("Lane 2")).unwrap();
        assert_eq!(sh_main.lane_name, "Main Till");
        assert_eq!(sh_lane2.lane_name, "Lane 2");

        // 3. Hold a basket -> NO stock deducted, NO print job queued
        let held = place_order_conn(
            &mut conn,
            &f.owner,
            &PlaceOrderInput {
                kind: "hold".into(),
                waiter_id: None,
                lane_name: Some("Lane 2".into()),
                table_no: None,
                customer_name: Some("Mrs Bello".into()),
                items: vec![OrderItemInput {
                    menu_item_id: soda.id,
                    qty: 6.0,
                    notes: None,
                    barcode_id: Some(pack_bc.id),
                }],
                payments: None,
                discount_total: None,
                discount_reason: None,
                approver_pin: None,
                skip_docket: Some(true),
            },
            None,
        )
        .unwrap();
        assert_eq!(held.order.kind, "hold");
        assert_eq!(held.order.total, 270_000);
        assert_eq!(get_stock(&conn, soda.id), 48.0, "holding must NOT deduct stock");
        assert_eq!(list_held_orders_conn(&conn).unwrap().len(), 1);

        // Recall held basket -> marks hold as merged, returns items
        let recalled = recall_held_order_conn(&conn, held.order.id).unwrap();
        assert_eq!(recalled.rounds[0].items[0].qty, 6.0);
        assert_eq!(list_held_orders_conn(&conn).unwrap().len(), 0);

        // 4. Complete retail quick sale on Lane 2 with weighed meat + 6-pack soda (no waiter!)
        let sale = place_order_conn(
            &mut conn,
            &f.owner,
            &PlaceOrderInput {
                kind: "quick".into(),
                waiter_id: None,
                lane_name: Some("Lane 2".into()),
                table_no: None,
                customer_name: None,
                items: vec![
                    OrderItemInput { menu_item_id: meat.id, qty: 1.25, notes: None, barcode_id: None },
                    OrderItemInput { menu_item_id: soda.id, qty: 6.0, notes: None, barcode_id: Some(pack_bc.id) },
                ],
                payments: Some(vec![PaymentInput {
                    method_id: f.cash_pm_id,
                    amount: 1_020_000, // 750k + 270k
                    tendered: Some(1_100_000),
                }]),
                discount_total: None,
                discount_reason: None,
                approver_pin: None,
                skip_docket: Some(true),
            },
            None,
        )
        .unwrap();
        assert_eq!(sale.order.status, "settled");
        assert_eq!(sale.order.lane_name, "Lane 2");
        assert!(sale.order.waiter_id.is_none());
        assert!((get_stock(&conn, meat.id) - 23.75).abs() < 1e-6);
        assert_eq!(get_stock(&conn, soda.id), 42.0);

        // Pure retail quick sale queues ONLY 1 print job (Receipt, NO docket)
        let jobs: i64 = conn.query_row("SELECT COUNT(*) FROM print_jobs", [], |r| r.get(0)).unwrap();
        assert_eq!(jobs, 1, "retail quick sale should print receipt only, no kitchen docket");

        // Scanning receipt barcode finds the settled order
        match lookup_barcode_conn(&conn, &sale.order.number).unwrap() {
            BarcodeLookupResult::Receipt { order_id, status, .. } => {
                assert_eq!(order_id, sale.order.id);
                assert_eq!(status, "settled");
            }
            other => panic!("expected Receipt lookup, got {:?}", other),
        }

        // Sales report separates retail and breaks down by lane
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        let report = build_sales_report_conn(
            &conn,
            &DateRangeInput { date_from: today.clone(), date_to: today, shift_id: None },
        )
        .unwrap();
        assert_eq!(report.retail_subtotal, 1_020_000);
        assert_eq!(report.by_lane.len(), 1);
        assert_eq!(report.by_lane[0].name, "Lane 2");
    }

    #[test]
    fn lan_http_server_ping_auth_and_barcode_lookup() {
        use std::io::{Read, Write};
        use std::net::TcpStream;

        let f = setup_fixture();
        {
            let conn = f.db.lock_conn().unwrap();
            set_setting(&conn, "lan_pairing_code", "654321").unwrap();
            set_setting(&conn, "restaurant_name", "Hosila Mart").unwrap();
        }
        let session = SessionState::new();
        let lan = LanServerState::new();
        let port = lan.start(f.db.clone(), session.clone(), 0).expect("bind ephemeral port");

        // Helper to send raw HTTP/1.1 request over loopback
        let send_http = |req: &str| -> String {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
            stream.write_all(req.as_bytes()).unwrap();
            let mut resp = String::new();
            stream.read_to_string(&mut resp).unwrap();
            resp
        };

        // 1. Ping works without auth
        let ping = send_http("GET /api/ping HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
        assert!(ping.contains("200 OK"), "ping failed: {}", ping);
        assert!(ping.contains("Hosila Mart"));

        // 2. Wrong pairing key is rejected with 403
        let bad = send_http(
            "POST /api/invoke/get_bootstrap HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Hosila-Lan-Key: 000000\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
        );
        assert!(bad.contains("403"), "bad pairing key must return 403: {}", bad);

        // 3. Valid pairing key logs in via PIN and obtains session token
        let login_body = r#"{"pin":"1234"}"#;
        let login_req = format!(
            "POST /api/invoke/login_pin HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Hosila-Lan-Key: 654321\r\nX-Hosila-Lane: Lane 3\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            login_body.len(),
            login_body
        );
        let login_resp = send_http(&login_req);
        assert!(login_resp.contains("200 OK"), "login failed: {}", login_resp);
        assert!(login_resp.contains("session_token"));

        lan.stop();
    }

    #[test]
    fn bar_stock_reconciliation_opening_sales_restock_and_count_variance() {
        use crate::commands::stock::{adjust_stock_conn, restock_drink_conn, AdjustStockInput, RestockInput};

        let f = setup_fixture();
        let mut conn = f.db.lock_conn().unwrap();
        // Fixture starts with Star Lager (drink, cost 50,000, price 80,000) at 10.0 bottles

        // 1. Restock +12 bottles -> 22.0
        restock_drink_conn(
            &mut conn,
            f.owner.id,
            &RestockInput {
                menu_item_id: f.drink_id,
                qty: 12.0,
                packs: Some(1.0),
                units_per_pack: Some(12.0),
                unit_cost: 50_000,
                supplier_id: None,
                reason: Some("Weekly bar restock".into()),
            },
        )
        .unwrap();

        // 2. Sell 3 bottles (quick sale) -> 19.0
        place_order_conn(
            &mut conn,
            &f.owner,
            &PlaceOrderInput {
                kind: "quick".into(),
                waiter_id: Some(f.waiter_id),
                lane_name: None,
                table_no: None,
                customer_name: None,
                items: vec![OrderItemInput {
                    menu_item_id: f.drink_id,
                    qty: 3.0,
                    notes: None,
                    barcode_id: None,
                }],
                payments: Some(vec![PaymentInput {
                    method_id: f.cash_pm_id,
                    amount: 240_000,
                    tendered: Some(240_000),
                }]),
                discount_total: None,
                discount_reason: None,
                approver_pin: None,
                skip_docket: Some(true),
            },
            None,
        )
        .unwrap();

        // 3. Manual breakage adjustment -1 -> 18.0
        adjust_stock_conn(
            &mut conn,
            f.owner.id,
            &AdjustStockInput {
                menu_item_id: f.drink_id,
                qty_delta: -1.0,
                reason: "Broken bottle".into(),
            },
        )
        .unwrap();

        // 4. Physical stock count finds only 16 bottles (-2 shortage!)
        let now = now_iso();
        conn.execute(
            "UPDATE menu_items SET stock_qty = 16.0 WHERE id = ?1",
            params![f.drink_id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO stock_movements(menu_item_id, qty_delta, kind, unit_cost, reason, by_id, created_at)
             VALUES (?1, -2.0, 'count', 50000, 'Weekly bar audit count', ?2, ?3)",
            params![f.drink_id, f.owner.id, now],
        )
        .unwrap();

        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        let input = StockReconciliationInput {
            date_from: today.clone(),
            date_to: today.clone(),
            scope: Some("drink".into()),
        };
        let rec = build_stock_reconciliation_conn(&conn, &input).unwrap();
        assert_eq!(rec.rows.len(), 1);
        let row = &rec.rows[0];
        assert_eq!(row.opening_qty, 10.0);
        assert_eq!(row.restocked_qty, 12.0);
        assert_eq!(row.sold_qty, 3.0);
        assert_eq!(row.adjusted_qty, -1.0);
        assert_eq!(row.expected_closing_qty, 18.0);
        assert_eq!(row.actual_closing_qty, 16.0);
        assert_eq!(row.variance_qty, -2.0);
        assert!(row.has_physical_count);
        assert_eq!(row.actual_sales_net, 240_000);
        assert_eq!(row.variance_cost_value, -100_000);
        assert_eq!(row.variance_retail_value, -160_000);
        assert_eq!(row.closing_cost_value, 800_000);
        assert_eq!(rec.shortage_items_count, 1);

        // 5. Verify 2-sheet Excel workbook writes cleanly
        let xlsx_path = std::env::temp_dir().join(format!("hosila_bar_rec_test_{}.xlsx", std::process::id()));
        let _ = std::fs::remove_file(&xlsx_path);
        write_stock_reconciliation_excel_to_path(&conn, &input, &xlsx_path).unwrap();
        let meta = std::fs::metadata(&xlsx_path).expect("xlsx file should exist");
        assert!(meta.len() > 2000, "xlsx workbook should be non-empty");
        let _ = std::fs::remove_file(&xlsx_path);
    }
}
