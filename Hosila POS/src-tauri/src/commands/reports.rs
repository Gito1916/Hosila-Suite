use std::path::PathBuf;

use chrono::Local;
use rusqlite::{params, Connection};
use rust_xlsxwriter::{Format, Workbook};
use serde::Deserialize;
use tauri::State;

use crate::commands::auth::{require_perm, SessionState};
use crate::db::DbState;
use crate::error::{AppError, AppResult};
use crate::models::{
    AnalysisReport, NamedAmount, SalesReport, SalesReportItemRow, StockReconciliationReport,
    StockReconciliationRow,
};
use crate::print::escpos::{build_escpos_sales_summary, clean_ascii, fmt_kobo};
use crate::print::queue::{enqueue_print_job, PrintQueue};
use crate::print::{is_full_cut, load_restaurant_profile};

#[derive(Deserialize)]
pub struct DateRangeInput {
    pub date_from: String,
    pub date_to: String,
    pub shift_id: Option<i64>,
}

#[derive(Deserialize)]
pub struct StockReconciliationInput {
    pub date_from: String,
    pub date_to: String,
    /// `"drink"` (default — Bar drinks) or `"all"` (all tracked stock items)
    pub scope: Option<String>,
}

fn normalize_range(date_from: &str, date_to: &str) -> (String, String, String, String) {
    let today = Local::now().format("%Y-%m-%d").to_string();
    let f = if date_from.trim().is_empty() { today.clone() } else { date_from.trim().to_string() };
    let t = if date_to.trim().is_empty() { today } else { date_to.trim().to_string() };
    (f.clone(), t.clone(), format!("{}T00:00:00", f), format!("{}T23:59:59", t))
}

pub fn build_sales_report_conn(conn: &Connection, input: &DateRangeInput) -> AppResult<SalesReport> {
    let (df_label, dt_label, dfrom, dto) = normalize_range(&input.date_from, &input.date_to);

    // Item-level sales from settled orders; proportional discount allocation per item line
    let mut stmt = conn.prepare(
        "SELECT oi.name,
                COALESCE(c.name, 'Uncategorised') AS cat_name,
                oi.type,
                oi.unit_price,
                COALESCE(SUM(oi.qty), 0) AS units_sold,
                COALESCE(SUM(oi.line_total), 0) AS gross,
                COALESCE(SUM(CASE WHEN o.subtotal > 0 THEN CAST(ROUND(CAST(oi.line_total AS REAL) * o.discount_total / o.subtotal) AS INTEGER) ELSE 0 END), 0) AS disc
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         LEFT JOIN menu_items m ON m.id = oi.menu_item_id
         LEFT JOIN categories c ON c.id = m.category_id
         WHERE o.status = 'settled'
           AND oi.voided = 0
           AND COALESCE(o.settled_at, o.opened_at) >= ?1
           AND COALESCE(o.settled_at, o.opened_at) <= ?2
           AND (?3 IS NULL OR o.shift_id = ?3)
         GROUP BY oi.name, cat_name, oi.type, oi.unit_price
         ORDER BY gross DESC, oi.name ASC",
    )?;

    let mut drinks = Vec::new();
    let mut food = Vec::new();
    let mut retail = Vec::new();
    let mut drinks_subtotal = 0i64;
    let mut food_subtotal = 0i64;
    let mut retail_subtotal = 0i64;

    let rows = stmt.query_map(params![dfrom, dto, input.shift_id], |r| {
        let gross: i64 = r.get(5)?;
        let discounts: i64 = r.get(6)?;
        Ok(SalesReportItemRow {
            item_name: r.get(0)?,
            category_name: r.get(1)?,
            item_type: r.get(2)?,
            unit_price: r.get(3)?,
            units_sold: r.get(4)?,
            gross,
            discounts,
            net: (gross - discounts).max(0),
        })
    })?;
    for row in rows.flatten() {
        if row.item_type == "drink" {
            drinks_subtotal += row.net;
            drinks.push(row);
        } else if row.item_type == "retail" {
            retail_subtotal += row.net;
            retail.push(row);
        } else {
            food_subtotal += row.net;
            food.push(row);
        }
    }

    let (orders_count, discount_total, tax_total, grand_total): (i64, i64, i64, i64) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(discount_total), 0), COALESCE(SUM(tax_total), 0), COALESCE(SUM(total), 0)
         FROM orders
         WHERE status = 'settled'
           AND COALESCE(settled_at, opened_at) >= ?1
           AND COALESCE(settled_at, opened_at) <= ?2
           AND (?3 IS NULL OR shift_id = ?3)",
        params![dfrom, dto, input.shift_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;

    let mut pm_stmt = conn.prepare(
        "SELECT pm.name, COALESCE(SUM(p.amount), 0), COUNT(DISTINCT p.order_id)
         FROM payments p
         JOIN payment_methods pm ON pm.id = p.method_id
         JOIN orders o ON o.id = p.order_id
         WHERE p.refunded = 0 AND o.status = 'settled'
           AND COALESCE(o.settled_at, o.opened_at) >= ?1
           AND COALESCE(o.settled_at, o.opened_at) <= ?2
           AND (?3 IS NULL OR o.shift_id = ?3)
         GROUP BY pm.id, pm.name
         ORDER BY SUM(p.amount) DESC",
    )?;
    let by_payment_method: Vec<NamedAmount> = pm_stmt
        .query_map(params![dfrom, dto, input.shift_id], |r| {
            Ok(NamedAmount {
                name: r.get(0)?,
                amount: r.get(1)?,
                count: r.get(2)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();

    let mut w_stmt = conn.prepare(
        "SELECT s.name, COALESCE(SUM(o.total), 0), COUNT(*)
         FROM orders o
         JOIN staff s ON s.id = o.waiter_id
         WHERE o.status = 'settled'
           AND o.waiter_id IS NOT NULL
           AND COALESCE(o.settled_at, o.opened_at) >= ?1
           AND COALESCE(o.settled_at, o.opened_at) <= ?2
           AND (?3 IS NULL OR o.shift_id = ?3)
         GROUP BY s.id, s.name
         ORDER BY SUM(o.total) DESC",
    )?;
    let by_waiter: Vec<NamedAmount> = w_stmt
        .query_map(params![dfrom, dto, input.shift_id], |r| {
            Ok(NamedAmount {
                name: r.get(0)?,
                amount: r.get(1)?,
                count: r.get(2)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();

    let mut l_stmt = conn.prepare(
        "SELECT COALESCE(NULLIF(o.lane_name, ''), 'Main Till') AS ln, COALESCE(SUM(o.total), 0), COUNT(*)
         FROM orders o
         WHERE o.status = 'settled'
           AND COALESCE(o.settled_at, o.opened_at) >= ?1
           AND COALESCE(o.settled_at, o.opened_at) <= ?2
           AND (?3 IS NULL OR o.shift_id = ?3)
         GROUP BY ln
         ORDER BY SUM(o.total) DESC",
    )?;
    let by_lane: Vec<NamedAmount> = l_stmt
        .query_map(params![dfrom, dto, input.shift_id], |r| {
            Ok(NamedAmount {
                name: r.get(0)?,
                amount: r.get(1)?,
                count: r.get(2)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();

    Ok(SalesReport {
        date_from: df_label,
        date_to: dt_label,
        drinks,
        food,
        retail,
        drinks_subtotal,
        food_subtotal,
        retail_subtotal,
        discount_total,
        tax_total,
        grand_total,
        orders_count,
        by_payment_method,
        by_waiter,
        by_lane,
    })
}

#[tauri::command]
pub fn get_sales_report(
    input: DateRangeInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<SalesReport> {
    let conn = db.lock_conn()?;
    let _ = require_perm(&conn, &session, "finance_reports")?;
    build_sales_report_conn(&conn, &input)
}

pub fn build_analysis_report_conn(conn: &Connection, input: &DateRangeInput) -> AppResult<AnalysisReport> {
    let (df_label, dt_label, dfrom, dto) = normalize_range(&input.date_from, &input.date_to);

    let (orders_count, total_revenue, discounts_total): (i64, i64, i64) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(total), 0), COALESCE(SUM(discount_total), 0)
         FROM orders
         WHERE status = 'settled'
           AND COALESCE(settled_at, opened_at) >= ?1
           AND COALESCE(settled_at, opened_at) <= ?2",
        params![dfrom, dto],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let avg_bill = if orders_count > 0 { total_revenue / orders_count } else { 0 };

    // M5: Compute net drink & food revenue (after proportional order discounts) strictly from settled orders
    let drink_revenue: i64 = conn.query_row(
        "SELECT COALESCE(SUM(
            oi.line_total - CASE WHEN o.subtotal > 0
                THEN CAST(ROUND(CAST(oi.line_total AS REAL) * o.discount_total / o.subtotal) AS INTEGER)
                ELSE 0 END
         ), 0)
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.status = 'settled' AND oi.voided = 0 AND oi.type = 'drink'
           AND COALESCE(o.settled_at, o.opened_at) >= ?1 AND COALESCE(o.settled_at, o.opened_at) <= ?2",
        params![dfrom, dto],
        |r| r.get(0),
    )?;
    let food_revenue: i64 = conn.query_row(
        "SELECT COALESCE(SUM(
            oi.line_total - CASE WHEN o.subtotal > 0
                THEN CAST(ROUND(CAST(oi.line_total AS REAL) * o.discount_total / o.subtotal) AS INTEGER)
                ELSE 0 END
         ), 0)
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.status = 'settled' AND oi.voided = 0 AND oi.type = 'food'
           AND COALESCE(o.settled_at, o.opened_at) >= ?1 AND COALESCE(o.settled_at, o.opened_at) <= ?2",
        params![dfrom, dto],
        |r| r.get(0),
    )?;

    let mut top_drinks_stmt = conn.prepare(
        "SELECT oi.name, COALESCE(SUM(oi.line_total), 0), CAST(ROUND(COALESCE(SUM(oi.qty), 0)) AS INTEGER)
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.status = 'settled' AND oi.voided = 0 AND oi.type = 'drink'
           AND COALESCE(o.settled_at, o.opened_at) >= ?1 AND COALESCE(o.settled_at, o.opened_at) <= ?2
         GROUP BY oi.name
         ORDER BY SUM(oi.qty) DESC, SUM(oi.line_total) DESC
         LIMIT 10",
    )?;
    let top_drinks: Vec<NamedAmount> = top_drinks_stmt
        .query_map(params![dfrom, dto], |r| {
            Ok(NamedAmount {
                name: r.get(0)?,
                amount: r.get(1)?,
                count: r.get(2)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();

    let mut top_food_stmt = conn.prepare(
        "SELECT oi.name, COALESCE(SUM(oi.line_total), 0), CAST(ROUND(COALESCE(SUM(oi.qty), 0)) AS INTEGER)
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.status = 'settled' AND oi.voided = 0 AND oi.type = 'food'
           AND COALESCE(o.settled_at, o.opened_at) >= ?1 AND COALESCE(o.settled_at, o.opened_at) <= ?2
         GROUP BY oi.name
         ORDER BY SUM(oi.qty) DESC, SUM(oi.line_total) DESC
         LIMIT 10",
    )?;
    let top_food: Vec<NamedAmount> = top_food_stmt
        .query_map(params![dfrom, dto], |r| {
            Ok(NamedAmount {
                name: r.get(0)?,
                amount: r.get(1)?,
                count: r.get(2)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();

    let mut hr_stmt = conn.prepare(
        "SELECT SUBSTR(COALESCE(settled_at, opened_at), 12, 2) AS hr, COALESCE(SUM(total), 0), COUNT(*)
         FROM orders
         WHERE status = 'settled'
           AND COALESCE(settled_at, opened_at) >= ?1 AND COALESCE(settled_at, opened_at) <= ?2
         GROUP BY hr
         ORDER BY hr ASC",
    )?;
    let revenue_by_hour: Vec<NamedAmount> = hr_stmt
        .query_map(params![dfrom, dto], |r| {
            let hr: String = r.get(0)?;
            Ok(NamedAmount {
                name: format!("{}:00", hr),
                amount: r.get(1)?,
                count: r.get(2)?,
            })
        })?
        .filter_map(|r| r.ok())
        .collect();

    // Current stock-tracked inventory value (drinks + retail) at cost and retail (non-archived)
    let (inventory_value_cost, inventory_value_retail): (i64, i64) = conn.query_row(
        "SELECT COALESCE(CAST(ROUND(SUM(CASE WHEN stock_qty > 0 THEN stock_qty * cost ELSE 0 END)) AS INTEGER), 0),
                COALESCE(CAST(ROUND(SUM(CASE WHEN stock_qty > 0 THEN stock_qty * price ELSE 0 END)) AS INTEGER), 0)
         FROM menu_items WHERE type IN ('drink', 'retail') AND track_stock = 1 AND archived = 0",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;

    // M5: Settled stock-tracked consumption (qty & COGS)
    let (inventory_consumed_qty, inventory_consumed_cost): (f64, i64) = conn.query_row(
        "SELECT COALESCE(SUM(oi.qty), 0.0),
                COALESCE(CAST(ROUND(SUM(oi.qty * COALESCE(NULLIF(oi.unit_cost, 0), m.cost, 0))) AS INTEGER), 0)
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         LEFT JOIN menu_items m ON m.id = oi.menu_item_id
         WHERE o.status = 'settled' AND oi.voided = 0 AND oi.type IN ('drink', 'retail')
           AND COALESCE(o.settled_at, o.opened_at) >= ?1 AND COALESCE(o.settled_at, o.opened_at) <= ?2",
        params![dfrom, dto],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;

    let stock_revenue: i64 = conn.query_row(
        "SELECT COALESCE(SUM(
            oi.line_total - CASE WHEN o.subtotal > 0
                THEN CAST(ROUND(CAST(oi.line_total AS REAL) * o.discount_total / o.subtotal) AS INTEGER)
                ELSE 0 END
         ), 0)
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.status = 'settled' AND oi.voided = 0 AND oi.type IN ('drink', 'retail')
           AND COALESCE(o.settled_at, o.opened_at) >= ?1 AND COALESCE(o.settled_at, o.opened_at) <= ?2",
        params![dfrom, dto],
        |r| r.get(0),
    )?;

    let drink_gross_margin_bp = if stock_revenue > 0 {
        let profit = (stock_revenue - inventory_consumed_cost) as i128;
        ((profit * 10_000) / (stock_revenue as i128)) as i64
    } else {
        0
    };

    let (voids_count, voids_value): (i64, i64) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(oi.line_total), 0)
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE oi.voided = 1 AND o.opened_at >= ?1 AND o.opened_at <= ?2",
        params![dfrom, dto],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;

    Ok(AnalysisReport {
        date_from: df_label,
        date_to: dt_label,
        total_revenue,
        drink_revenue,
        food_revenue,
        orders_count,
        avg_bill,
        top_drinks,
        top_food,
        revenue_by_hour,
        inventory_value_cost,
        inventory_value_retail,
        inventory_consumed_qty: inventory_consumed_qty.max(0.0),
        inventory_consumed_cost: inventory_consumed_cost.max(0),
        drink_gross_margin_bp,
        voids_count,
        voids_value,
        discounts_total,
    })
}

#[tauri::command]
pub fn get_analysis_report(
    input: DateRangeInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<AnalysisReport> {
    let conn = db.lock_conn()?;
    let _ = require_perm(&conn, &session, "finance_reports")?;
    build_analysis_report_conn(&conn, &input)
}

fn exports_dir(db: &DbState) -> AppResult<PathBuf> {
    let dir = db.data_dir.join("exports");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

#[tauri::command]
pub fn export_sales_excel(
    input: DateRangeInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<String> {
    let conn = db.lock_conn()?;
    let _ = require_perm(&conn, &session, "finance_reports")?;
    let report = build_sales_report_conn(&conn, &input)?;
    let restaurant = load_restaurant_profile(&conn);

    let mut wb = Workbook::new();
    let ws = wb.add_worksheet();
    let _ = ws.set_name("Sales Report");

    let bold = Format::new().set_bold();
    let money_fmt = Format::new().set_num_format("#,##0.00");
    let bold_money = Format::new().set_bold().set_num_format("#,##0.00");

    let _ = ws.write_string_with_format(0, 0, &restaurant.name, &bold);
    let _ = ws.write_string(1, 0, &format!("Sales Report: {} to {}", report.date_from, report.date_to));

    let headers = ["Group", "Item", "Category", "Unit Price", "Units Sold", "Gross", "Discounts", "Net"];
    for (c, h) in headers.iter().enumerate() {
        let _ = ws.write_string_with_format(3, c as u16, *h, &bold);
    }

    let mut r = 4u32;
    if !report.retail.is_empty() {
        for item in &report.retail {
            let _ = ws.write_string(r, 0, "Retail");
            let _ = ws.write_string(r, 1, &item.item_name);
            let _ = ws.write_string(r, 2, &item.category_name);
            let _ = ws.write_number_with_format(r, 3, item.unit_price as f64 / 100.0, &money_fmt);
            let _ = ws.write_number(r, 4, item.units_sold);
            let _ = ws.write_number_with_format(r, 5, item.gross as f64 / 100.0, &money_fmt);
            let _ = ws.write_number_with_format(r, 6, item.discounts as f64 / 100.0, &money_fmt);
            let _ = ws.write_number_with_format(r, 7, item.net as f64 / 100.0, &money_fmt);
            r += 1;
        }
        let _ = ws.write_string_with_format(r, 0, "Retail Subtotal", &bold);
        let _ = ws.write_number_with_format(r, 7, report.retail_subtotal as f64 / 100.0, &bold_money);
        r += 2;
    }
    for item in &report.drinks {
        let _ = ws.write_string(r, 0, "Drinks");
        let _ = ws.write_string(r, 1, &item.item_name);
        let _ = ws.write_string(r, 2, &item.category_name);
        let _ = ws.write_number_with_format(r, 3, item.unit_price as f64 / 100.0, &money_fmt);
        let _ = ws.write_number(r, 4, item.units_sold);
        let _ = ws.write_number_with_format(r, 5, item.gross as f64 / 100.0, &money_fmt);
        let _ = ws.write_number_with_format(r, 6, item.discounts as f64 / 100.0, &money_fmt);
        let _ = ws.write_number_with_format(r, 7, item.net as f64 / 100.0, &money_fmt);
        r += 1;
    }
    let _ = ws.write_string_with_format(r, 0, "Drinks Subtotal", &bold);
    let _ = ws.write_number_with_format(r, 7, report.drinks_subtotal as f64 / 100.0, &bold_money);
    r += 2;

    for item in &report.food {
        let _ = ws.write_string(r, 0, "Food");
        let _ = ws.write_string(r, 1, &item.item_name);
        let _ = ws.write_string(r, 2, &item.category_name);
        let _ = ws.write_number_with_format(r, 3, item.unit_price as f64 / 100.0, &money_fmt);
        let _ = ws.write_number(r, 4, item.units_sold);
        let _ = ws.write_number_with_format(r, 5, item.gross as f64 / 100.0, &money_fmt);
        let _ = ws.write_number_with_format(r, 6, item.discounts as f64 / 100.0, &money_fmt);
        let _ = ws.write_number_with_format(r, 7, item.net as f64 / 100.0, &money_fmt);
        r += 1;
    }
    let _ = ws.write_string_with_format(r, 0, "Food Subtotal", &bold);
    let _ = ws.write_number_with_format(r, 7, report.food_subtotal as f64 / 100.0, &bold_money);
    r += 2;

    let _ = ws.write_string_with_format(r, 0, "Discounts Total", &bold);
    let _ = ws.write_number_with_format(r, 7, report.discount_total as f64 / 100.0, &bold_money);
    r += 1;
    let _ = ws.write_string_with_format(r, 0, "Tax Total", &bold);
    let _ = ws.write_number_with_format(r, 7, report.tax_total as f64 / 100.0, &bold_money);
    r += 1;
    let _ = ws.write_string_with_format(r, 0, "Grand Total", &bold);
    let _ = ws.write_number_with_format(r, 7, report.grand_total as f64 / 100.0, &bold_money);
    r += 2;

    let _ = ws.write_string_with_format(r, 0, "Payment Method", &bold);
    let _ = ws.write_string_with_format(r, 1, "Orders", &bold);
    let _ = ws.write_string_with_format(r, 2, "Amount", &bold);
    r += 1;
    for pm in &report.by_payment_method {
        let _ = ws.write_string(r, 0, &pm.name);
        let _ = ws.write_number(r, 1, pm.count as f64);
        let _ = ws.write_number_with_format(r, 2, pm.amount as f64 / 100.0, &money_fmt);
        r += 1;
    }
    r += 1;
    let _ = ws.write_string_with_format(r, 0, "Waiter", &bold);
    let _ = ws.write_string_with_format(r, 1, "Orders", &bold);
    let _ = ws.write_string_with_format(r, 2, "Amount", &bold);
    r += 1;
    for w in &report.by_waiter {
        let _ = ws.write_string(r, 0, &w.name);
        let _ = ws.write_number(r, 1, w.count as f64);
        let _ = ws.write_number_with_format(r, 2, w.amount as f64 / 100.0, &money_fmt);
        r += 1;
    }

    let _ = ws.set_column_width(0, 16.0);
    let _ = ws.set_column_width(1, 28.0);
    let _ = ws.set_column_width(2, 18.0);
    let _ = ws.set_column_width(3, 14.0);
    let _ = ws.set_column_width(4, 12.0);
    let _ = ws.set_column_width(5, 14.0);
    let _ = ws.set_column_width(6, 14.0);
    let _ = ws.set_column_width(7, 15.0);

    let dir = exports_dir(&db)?;
    let ts = Local::now().format("%Y%m%d_%H%M%S");
    let path = dir.join(format!("sales_report_{}_{}_{}.xlsx", report.date_from, report.date_to, ts));
    wb.save(&path).map_err(|e| AppError::Export(e.to_string()))?;
    Ok(path.to_string_lossy().to_string())
}

/// Pure-Rust zero-dependency PDF 1.4 writer for crisp tabular Sales Reports (A4 portrait, Helvetica/Courier).
fn generate_simple_pdf(lines: &[String]) -> Vec<u8> {
    let lines_per_page = 56usize;
    let pages: Vec<&[String]> = if lines.is_empty() {
        vec![&[]]
    } else {
        lines.chunks(lines_per_page).collect()
    };

    let mut pdf = Vec::<u8>::new();
    let mut offsets = Vec::<usize>::new();

    pdf.extend_from_slice(b"%PDF-1.4\n");

    let num_pages = pages.len();
    // Object IDs:
    // 1 = Catalog
    // 2 = Pages
    // 3 = Font (Courier)
    // 4..4+num_pages = Page objects
    // 4+num_pages..4+2*num_pages = Content stream objects
    let first_page_id = 4usize;
    let first_stream_id = first_page_id + num_pages;

    let push_obj = |pdf: &mut Vec<u8>, offsets: &mut Vec<usize>, id: usize, body: &[u8]| {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n", id).as_bytes());
        pdf.extend_from_slice(body);
        pdf.extend_from_slice(b"\nendobj\n");
    };

    push_obj(&mut pdf, &mut offsets, 1, b"<< /Type /Catalog /Pages 2 0 R >>");

    let kids: Vec<String> = (0..num_pages)
        .map(|i| format!("{} 0 R", first_page_id + i))
        .collect();
    push_obj(
        &mut pdf,
        &mut offsets,
        2,
        format!("<< /Type /Pages /Kids [{}] /Count {} >>", kids.join(" "), num_pages).as_bytes(),
    );

    push_obj(
        &mut pdf,
        &mut offsets,
        3,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
    );

    for i in 0..num_pages {
        let page_id = first_page_id + i;
        let stream_id = first_stream_id + i;
        push_obj(
            &mut pdf,
            &mut offsets,
            page_id,
            format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents {} 0 R >>",
                stream_id
            )
            .as_bytes(),
        );
    }

    for (i, chunk) in pages.iter().enumerate() {
        let stream_id = first_stream_id + i;
        let mut stream = String::from("BT\n/F1 9 Tf\n36 804 Td\n13 TL\n");
        for line in *chunk {
            let escaped = clean_ascii(line)
                .replace('\\', "\\\\")
                .replace('(', "\\(")
                .replace(')', "\\)");
            stream.push_str(&format!("({}) Tj T*\n", escaped));
        }
        stream.push_str("ET\n");
        let body = format!(
            "<< /Length {} >>\nstream\n{}endstream",
            stream.len(),
            stream
        );
        push_obj(&mut pdf, &mut offsets, stream_id, body.as_bytes());
    }

    let xref_pos = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n", offsets.len() + 1).as_bytes());
    pdf.extend_from_slice(b"0000000000 65535 f \n");
    for off in &offsets {
        pdf.extend_from_slice(format!("{:010} 00000 n \n", off).as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
            offsets.len() + 1,
            xref_pos
        )
        .as_bytes(),
    );
    pdf
}

#[tauri::command]
pub fn export_sales_pdf(
    input: DateRangeInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<String> {
    let conn = db.lock_conn()?;
    let _ = require_perm(&conn, &session, "finance_reports")?;
    let report = build_sales_report_conn(&conn, &input)?;
    let restaurant = load_restaurant_profile(&conn);

    let mut lines = Vec::new();
    let hr = "-".repeat(88);
    lines.push(format!("{} - SALES REPORT", clean_ascii(&restaurant.name).to_uppercase()));
    lines.push(format!("Period: {} to {}    Orders: {}", report.date_from, report.date_to, report.orders_count));
    lines.push(hr.clone());
    lines.push(format!(
        "{:<26} {:<14} {:>10} {:>6} {:>10} {:>9} {:>10}",
        "Item", "Category", "Unit Price", "Qty", "Gross", "Disc", "Net"
    ));
    lines.push(hr.clone());

    if !report.retail.is_empty() {
        lines.push("RETAIL".into());
        for it in &report.retail {
            lines.push(format!(
                "{:<26} {:<14} {:>10} {:>6.1} {:>10} {:>9} {:>10}",
                clean_ascii(&it.item_name).chars().take(25).collect::<String>(),
                clean_ascii(&it.category_name).chars().take(13).collect::<String>(),
                fmt_kobo(it.unit_price),
                it.units_sold,
                fmt_kobo(it.gross),
                fmt_kobo(it.discounts),
                fmt_kobo(it.net),
            ));
        }
        lines.push(format!("{:>77} {:>10}", "Retail Subtotal:", fmt_kobo(report.retail_subtotal)));
        lines.push(String::new());
    }

    lines.push("DRINKS".into());
    for it in &report.drinks {
        lines.push(format!(
            "{:<26} {:<14} {:>10} {:>6.1} {:>10} {:>9} {:>10}",
            clean_ascii(&it.item_name).chars().take(25).collect::<String>(),
            clean_ascii(&it.category_name).chars().take(13).collect::<String>(),
            fmt_kobo(it.unit_price),
            it.units_sold,
            fmt_kobo(it.gross),
            fmt_kobo(it.discounts),
            fmt_kobo(it.net),
        ));
    }
    lines.push(format!("{:>77} {:>10}", "Drinks Subtotal:", fmt_kobo(report.drinks_subtotal)));
    lines.push(String::new());

    lines.push("FOOD".into());
    for it in &report.food {
        lines.push(format!(
            "{:<26} {:<14} {:>10} {:>6.1} {:>10} {:>9} {:>10}",
            clean_ascii(&it.item_name).chars().take(25).collect::<String>(),
            clean_ascii(&it.category_name).chars().take(13).collect::<String>(),
            fmt_kobo(it.unit_price),
            it.units_sold,
            fmt_kobo(it.gross),
            fmt_kobo(it.discounts),
            fmt_kobo(it.net),
        ));
    }
    lines.push(format!("{:>77} {:>10}", "Food Subtotal:", fmt_kobo(report.food_subtotal)));
    lines.push(hr.clone());
    lines.push(format!("{:>77} {:>10}", "Discounts:", fmt_kobo(report.discount_total)));
    lines.push(format!("{:>77} {:>10}", "Tax Total:", fmt_kobo(report.tax_total)));
    lines.push(format!("{:>77} {:>10}", "GRAND TOTAL:", fmt_kobo(report.grand_total)));
    lines.push(hr.clone());

    lines.push("BY PAYMENT METHOD".into());
    for pm in &report.by_payment_method {
        lines.push(format!("  {:<30} ({:>4} orders)  {:>14}", clean_ascii(&pm.name), pm.count, fmt_kobo(pm.amount)));
    }
    lines.push(String::new());
    lines.push("BY WAITER".into());
    for w in &report.by_waiter {
        lines.push(format!("  {:<30} ({:>4} orders)  {:>14}", clean_ascii(&w.name), w.count, fmt_kobo(w.amount)));
    }

    let bytes = generate_simple_pdf(&lines);
    let dir = exports_dir(&db)?;
    let ts = Local::now().format("%Y%m%d_%H%M%S");
    let path = dir.join(format!("sales_report_{}_{}_{}.pdf", report.date_from, report.date_to, ts));
    std::fs::write(&path, bytes)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn print_sales_summary(
    input: DateRangeInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
    print_queue: State<'_, PrintQueue>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    let _ = require_perm(&conn, &session, "finance_reports")?;
    let report = build_sales_report_conn(&conn, &input)?;
    let restaurant = load_restaurant_profile(&conn);
    let full_cut = is_full_cut(&conn);
    let bytes = build_escpos_sales_summary(&restaurant, &report, full_cut);
    enqueue_print_job(&conn, "Sales Summary", &bytes)?;
    print_queue.notify();
    Ok(())
}

#[tauri::command]
pub fn open_exports_folder(
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<()> {
    let conn = db.lock_conn()?;
    let _ = require_perm(&conn, &session, "finance_reports")?;
    let dir = exports_dir(&db)?;
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("explorer.exe")
            .arg(&dir)
            .spawn();
    }
    Ok(())
}

fn round_qty(q: f64) -> f64 {
    let r = (q * 1000.0).round() / 1000.0;
    if r.abs() < 1e-9 {
        0.0
    } else {
        r
    }
}

pub fn build_stock_reconciliation_conn(
    conn: &Connection,
    input: &StockReconciliationInput,
) -> AppResult<StockReconciliationReport> {
    let (df_label, dt_label, dfrom, dto) = normalize_range(&input.date_from, &input.date_to);
    let scope = match input.scope.as_deref().map(str::trim) {
        Some("all") => "all".to_string(),
        _ => "drink".to_string(),
    };

    // Include active tracked items in scope, plus any archived tracked items that moved during [dfrom, dto]
    let mut item_stmt = conn.prepare(
        "SELECT m.id,
                m.name,
                COALESCE(c.name, 'Uncategorised') AS cat_name,
                m.type,
                m.unit,
                m.cost,
                m.price,
                m.stock_qty
         FROM menu_items m
         LEFT JOIN categories c ON c.id = m.category_id
         WHERE m.track_stock = 1
           AND (?1 = 'all' OR m.type = 'drink')
           AND (
             m.archived = 0
             OR EXISTS (
               SELECT 1 FROM stock_movements sm
               WHERE sm.menu_item_id = m.id
                 AND sm.created_at >= ?2
                 AND sm.created_at <= ?3
             )
           )
         ORDER BY cat_name ASC, m.name ASC",
    )?;

    let raw_items: Vec<(i64, String, String, String, String, i64, i64, f64)> = item_stmt
        .query_map(params![scope, dfrom, dto], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    // Pre-aggregate actual settled net sales per menu_item_id during [dfrom, dto]
    let mut sales_by_item = std::collections::HashMap::<i64, i64>::new();
    {
        let mut s_stmt = conn.prepare(
            "SELECT oi.menu_item_id,
                    COALESCE(SUM(
                      oi.line_total - CASE
                        WHEN o.subtotal > 0 THEN CAST(ROUND(CAST(oi.line_total AS REAL) * o.discount_total / o.subtotal) AS INTEGER)
                        ELSE 0
                      END
                    ), 0)
             FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
             WHERE o.status = 'settled'
               AND oi.voided = 0
               AND oi.menu_item_id IS NOT NULL
               AND COALESCE(o.settled_at, o.opened_at) >= ?1
               AND COALESCE(o.settled_at, o.opened_at) <= ?2
             GROUP BY oi.menu_item_id",
        )?;
        let s_rows = s_stmt.query_map(params![dfrom, dto], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
        })?;
        for (item_id, net) in s_rows.flatten() {
            sales_by_item.insert(item_id, net.max(0));
        }
    }

    let mut rows = Vec::with_capacity(raw_items.len());
    let mut counted_items_count = 0usize;
    let mut shortage_items_count = 0usize;
    let mut total_opening_qty = 0.0f64;
    let mut total_restocked_qty = 0.0f64;
    let mut total_sold_qty = 0.0f64;
    let mut total_expected_closing_qty = 0.0f64;
    let mut total_actual_closing_qty = 0.0f64;
    let mut total_variance_qty = 0.0f64;
    let mut total_sold_retail_value = 0i64;
    let mut total_actual_sales_net = 0i64;
    let mut total_variance_cost_value = 0i64;
    let mut total_variance_retail_value = 0i64;
    let mut total_closing_cost_value = 0i64;

    for (item_id, item_name, category_name, item_type, unit, unit_cost, unit_price, current_qty) in
        raw_items
    {
        let delta_after: f64 = conn.query_row(
            "SELECT COALESCE(SUM(qty_delta), 0.0)
             FROM stock_movements
             WHERE menu_item_id = ?1 AND created_at > ?2",
            params![item_id, dto],
            |r| r.get(0),
        )?;

        let (restocked, sold_delta, adjusted, count_delta, count_events, delta_in_period): (
            f64,
            f64,
            f64,
            f64,
            i64,
            f64,
        ) = conn.query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN kind = 'restock' THEN qty_delta ELSE 0.0 END), 0.0),
                COALESCE(SUM(CASE WHEN kind IN ('sale', 'void_return', 'refund_return') THEN qty_delta ELSE 0.0 END), 0.0),
                COALESCE(SUM(CASE WHEN kind = 'adjust' THEN qty_delta ELSE 0.0 END), 0.0),
                COALESCE(SUM(CASE WHEN kind = 'count' THEN qty_delta ELSE 0.0 END), 0.0),
                COALESCE(SUM(CASE WHEN kind = 'count' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(qty_delta), 0.0)
             FROM stock_movements
             WHERE menu_item_id = ?1
               AND created_at >= ?2
               AND created_at <= ?3",
            params![item_id, dfrom, dto],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )?;

        let actual_closing_qty = round_qty(current_qty - delta_after);
        let opening_qty = round_qty(actual_closing_qty - delta_in_period);
        let restocked_qty = round_qty(restocked);
        let sold_qty = round_qty(-sold_delta);
        let adjusted_qty = round_qty(adjusted);
        let variance_qty = round_qty(count_delta);
        let expected_closing_qty = round_qty(opening_qty + restocked_qty - sold_qty + adjusted_qty);
        let has_physical_count = count_events > 0;

        let sold_retail_value = (sold_qty * unit_price as f64).round() as i64;
        let actual_sales_net = *sales_by_item.get(&item_id).unwrap_or(&0);
        let variance_cost_value = (variance_qty * unit_cost as f64).round() as i64;
        let variance_retail_value = (variance_qty * unit_price as f64).round() as i64;
        let closing_cost_value = (actual_closing_qty * unit_cost as f64).round() as i64;

        if has_physical_count {
            counted_items_count += 1;
        }
        if variance_qty < -1e-9 {
            shortage_items_count += 1;
        }

        total_opening_qty = round_qty(total_opening_qty + opening_qty);
        total_restocked_qty = round_qty(total_restocked_qty + restocked_qty);
        total_sold_qty = round_qty(total_sold_qty + sold_qty);
        total_expected_closing_qty = round_qty(total_expected_closing_qty + expected_closing_qty);
        total_actual_closing_qty = round_qty(total_actual_closing_qty + actual_closing_qty);
        total_variance_qty = round_qty(total_variance_qty + variance_qty);
        total_sold_retail_value += sold_retail_value;
        total_actual_sales_net += actual_sales_net;
        total_variance_cost_value += variance_cost_value;
        total_variance_retail_value += variance_retail_value;
        total_closing_cost_value += closing_cost_value;

        rows.push(StockReconciliationRow {
            menu_item_id: item_id,
            item_name,
            category_name,
            item_type,
            unit,
            unit_cost,
            unit_price,
            opening_qty,
            restocked_qty,
            sold_qty,
            adjusted_qty,
            expected_closing_qty,
            actual_closing_qty,
            variance_qty,
            has_physical_count,
            sold_retail_value,
            actual_sales_net,
            variance_cost_value,
            variance_retail_value,
            closing_cost_value,
        });
    }

    let items_count = rows.len();
    Ok(StockReconciliationReport {
        date_from: df_label,
        date_to: dt_label,
        scope,
        rows,
        items_count,
        counted_items_count,
        shortage_items_count,
        total_opening_qty,
        total_restocked_qty,
        total_sold_qty,
        total_expected_closing_qty,
        total_actual_closing_qty,
        total_variance_qty,
        total_sold_retail_value,
        total_actual_sales_net,
        total_variance_cost_value,
        total_variance_retail_value,
        total_closing_cost_value,
    })
}

#[tauri::command]
pub fn get_stock_reconciliation(
    input: StockReconciliationInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<StockReconciliationReport> {
    let conn = db.lock_conn()?;
    let _ = require_perm(&conn, &session, "finance_reports")?;
    build_stock_reconciliation_conn(&conn, &input)
}

pub fn write_stock_reconciliation_excel_to_path(
    conn: &Connection,
    input: &StockReconciliationInput,
    path: &std::path::Path,
) -> AppResult<StockReconciliationReport> {
    let report = build_stock_reconciliation_conn(conn, input)?;
    let restaurant = load_restaurant_profile(conn);
    let (_, _, dfrom, dto) = normalize_range(&input.date_from, &input.date_to);

    let mut wb = Workbook::new();
    let bold = Format::new().set_bold();
    let money_fmt = Format::new().set_num_format("#,##0.00");
    let bold_money = Format::new().set_bold().set_num_format("#,##0.00");
    let qty_fmt = Format::new().set_num_format("#,##0.##");
    let bold_qty = Format::new().set_bold().set_num_format("#,##0.##");

    // Sheet 1: Bar Stock Reconciliation
    {
        let ws = wb.add_worksheet();
        let sheet_title = if report.scope == "all" {
            "Stock Reconciliation"
        } else {
            "Bar Stock Reconciliation"
        };
        let _ = ws.set_name(sheet_title);

        let _ = ws.write_string_with_format(0, 0, &restaurant.name, &bold);
        let _ = ws.write_string(
            1,
            0,
            &format!(
                "{} — {} to {} ({} items, {} with physical count, {} shortage(s))",
                sheet_title,
                report.date_from,
                report.date_to,
                report.items_count,
                report.counted_items_count,
                report.shortage_items_count
            ),
        );

        let headers = [
            "Item",
            "Category",
            "Unit",
            "Opening",
            "Restocked",
            "Net Sold",
            "Adjustments",
            "Expected Closing",
            "Actual Closing",
            "Variance",
            "Count Posted",
            "Unit Cost",
            "Unit Price",
            "Settled Sales",
            "Variance (Cost)",
            "Variance (Retail)",
            "Closing Value (Cost)",
        ];
        for (c, h) in headers.iter().enumerate() {
            let _ = ws.write_string_with_format(3, c as u16, *h, &bold);
        }

        let mut r = 4u32;
        for row in &report.rows {
            let _ = ws.write_string(r, 0, &row.item_name);
            let _ = ws.write_string(r, 1, &row.category_name);
            let _ = ws.write_string(r, 2, &row.unit);
            let _ = ws.write_number_with_format(r, 3, row.opening_qty, &qty_fmt);
            let _ = ws.write_number_with_format(r, 4, row.restocked_qty, &qty_fmt);
            let _ = ws.write_number_with_format(r, 5, row.sold_qty, &qty_fmt);
            let _ = ws.write_number_with_format(r, 6, row.adjusted_qty, &qty_fmt);
            let _ = ws.write_number_with_format(r, 7, row.expected_closing_qty, &qty_fmt);
            let _ = ws.write_number_with_format(r, 8, row.actual_closing_qty, &qty_fmt);
            let _ = ws.write_number_with_format(r, 9, row.variance_qty, &qty_fmt);
            let _ = ws.write_string(r, 10, if row.has_physical_count { "Yes" } else { "No" });
            let _ = ws.write_number_with_format(r, 11, row.unit_cost as f64 / 100.0, &money_fmt);
            let _ = ws.write_number_with_format(r, 12, row.unit_price as f64 / 100.0, &money_fmt);
            let _ =
                ws.write_number_with_format(r, 13, row.actual_sales_net as f64 / 100.0, &money_fmt);
            let _ = ws.write_number_with_format(
                r,
                14,
                row.variance_cost_value as f64 / 100.0,
                &money_fmt,
            );
            let _ = ws.write_number_with_format(
                r,
                15,
                row.variance_retail_value as f64 / 100.0,
                &money_fmt,
            );
            let _ = ws.write_number_with_format(
                r,
                16,
                row.closing_cost_value as f64 / 100.0,
                &money_fmt,
            );
            r += 1;
        }

        // Totals Row
        r += 1;
        let _ = ws.write_string_with_format(r, 0, "TOTAL", &bold);
        let _ = ws.write_number_with_format(r, 3, report.total_opening_qty, &bold_qty);
        let _ = ws.write_number_with_format(r, 4, report.total_restocked_qty, &bold_qty);
        let _ = ws.write_number_with_format(r, 5, report.total_sold_qty, &bold_qty);
        let _ = ws.write_number_with_format(r, 7, report.total_expected_closing_qty, &bold_qty);
        let _ = ws.write_number_with_format(r, 8, report.total_actual_closing_qty, &bold_qty);
        let _ = ws.write_number_with_format(r, 9, report.total_variance_qty, &bold_qty);
        let _ = ws.write_number_with_format(
            r,
            13,
            report.total_actual_sales_net as f64 / 100.0,
            &bold_money,
        );
        let _ = ws.write_number_with_format(
            r,
            14,
            report.total_variance_cost_value as f64 / 100.0,
            &bold_money,
        );
        let _ = ws.write_number_with_format(
            r,
            15,
            report.total_variance_retail_value as f64 / 100.0,
            &bold_money,
        );
        let _ = ws.write_number_with_format(
            r,
            16,
            report.total_closing_cost_value as f64 / 100.0,
            &bold_money,
        );

        let widths = [
            28.0, 18.0, 10.0, 11.0, 11.0, 11.0, 12.0, 16.0, 14.0, 11.0, 13.0, 13.0, 13.0, 15.0,
            15.0, 16.0, 18.0,
        ];
        for (c, w) in widths.iter().enumerate() {
            let _ = ws.set_column_width(c as u16, *w);
        }
    }

    // Sheet 2: Backing Stock Movements Ledger for the Audit Period
    {
        let ws = wb.add_worksheet();
        let _ = ws.set_name("Stock Movements");
        let _ = ws.write_string_with_format(
            0,
            0,
            &format!("Stock Movements Ledger ({} to {})", report.date_from, report.date_to),
            &bold,
        );

        let headers = [
            "Date / Time",
            "Item",
            "Unit",
            "Type",
            "Qty Delta",
            "Unit Cost",
            "Supplier",
            "Order #",
            "Reason",
            "Staff",
        ];
        for (c, h) in headers.iter().enumerate() {
            let _ = ws.write_string_with_format(2, c as u16, *h, &bold);
        }

        let mut stmt = conn.prepare(
            "SELECT sm.created_at,
                    m.name,
                    m.unit,
                    sm.kind,
                    sm.qty_delta,
                    sm.unit_cost,
                    COALESCE(sup.name, ''),
                    COALESCE(o.number, ''),
                    sm.reason,
                    COALESCE(st.name, '')
             FROM stock_movements sm
             JOIN menu_items m ON m.id = sm.menu_item_id
             LEFT JOIN suppliers sup ON sup.id = sm.supplier_id
             LEFT JOIN orders o ON o.id = sm.ref_order_id
             LEFT JOIN staff st ON st.id = sm.by_id
             WHERE m.track_stock = 1
               AND (?1 = 'all' OR m.type = 'drink')
               AND sm.created_at >= ?2
               AND sm.created_at <= ?3
             ORDER BY sm.created_at ASC, sm.id ASC",
        )?;
        let mut r = 3u32;
        let mv_rows = stmt.query_map(params![report.scope, dfrom, dto], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, f64>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, String>(9)?,
            ))
        })?;
        for mv in mv_rows.flatten() {
            let _ = ws.write_string(r, 0, &mv.0);
            let _ = ws.write_string(r, 1, &mv.1);
            let _ = ws.write_string(r, 2, &mv.2);
            let _ = ws.write_string(r, 3, &mv.3);
            let _ = ws.write_number_with_format(r, 4, mv.4, &qty_fmt);
            let _ = ws.write_number_with_format(r, 5, mv.5 as f64 / 100.0, &money_fmt);
            let _ = ws.write_string(r, 6, &mv.6);
            let _ = ws.write_string(r, 7, &mv.7);
            let _ = ws.write_string(r, 8, &mv.8);
            let _ = ws.write_string(r, 9, &mv.9);
            r += 1;
        }

        let widths = [22.0, 26.0, 10.0, 14.0, 11.0, 13.0, 20.0, 14.0, 28.0, 18.0];
        for (c, w) in widths.iter().enumerate() {
            let _ = ws.set_column_width(c as u16, *w);
        }
    }

    wb.save(path).map_err(|e| AppError::Export(e.to_string()))?;
    Ok(report)
}

#[tauri::command]
pub fn export_stock_reconciliation_excel(
    input: StockReconciliationInput,
    db: State<'_, DbState>,
    session: State<'_, SessionState>,
) -> AppResult<String> {
    let conn = db.lock_conn()?;
    let _ = require_perm(&conn, &session, "finance_reports")?;
    let (df_label, dt_label, _, _) = normalize_range(&input.date_from, &input.date_to);
    let prefix = if input.scope.as_deref() == Some("all") {
        "stock_reconciliation"
    } else {
        "bar_reconciliation"
    };
    let dir = exports_dir(&db)?;
    let ts = Local::now().format("%Y%m%d_%H%M%S");
    let path = dir.join(format!("{}_{}_{}_{}.xlsx", prefix, df_label, dt_label, ts));
    write_stock_reconciliation_excel_to_path(&conn, &input, &path)?;
    Ok(path.to_string_lossy().to_string())
}
