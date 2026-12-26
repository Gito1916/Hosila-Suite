use chrono::{Local, NaiveDateTime};

use crate::models::{PaymentRecord, ShiftReport, SalesReport, TaxLine};

pub const LINE_WIDTH: usize = 48;
const ESC: u8 = 0x1b;
const GS: u8 = 0x1d;

const INIT_PRINTER: &[u8] = &[ESC, b'@'];
const FONT_A: &[u8] = &[ESC, b'M', 0x00];
const ALIGN_LEFT: &[u8] = &[ESC, b'a', 0x00];
const ALIGN_CENTER: &[u8] = &[ESC, b'a', 0x01];
const BOLD_ON: &[u8] = &[ESC, b'E', 0x01];
const BOLD_OFF: &[u8] = &[ESC, b'E', 0x00];
const CUT_PARTIAL: &[u8] = &[GS, b'V', b'A', 0x03];
const CUT_FULL: &[u8] = &[GS, b'V', b'A', 0x00];
const DRAWER_KICK: &[u8] = &[ESC, b'p', 0x00, 25, 250];

#[derive(Debug, Clone)]
pub struct RestaurantProfile {
    pub name: String,
    pub address: String,
    pub phone: String,
    pub email: String,
    pub tin: String,
    pub currency: String,
    pub receipt_header: String,
    pub receipt_footer: String,
}

#[derive(Debug, Clone)]
pub struct DocketItem {
    pub name: String,
    pub unit: String,
    pub qty: f64,
    pub line_total: i64,
    pub notes: String,
}

#[derive(Debug, Clone)]
pub struct DocketPayload {
    pub order_number: String,
    pub round_no: i64,
    pub is_additional_round: bool,
    pub table_no: String,
    pub customer_name: String,
    pub order_type: String,
    pub waiter_name: String,
    pub cashier_name: String,
    pub placed_at: String,
    pub items: Vec<DocketItem>,
    pub full_cut: bool,
}

#[derive(Debug, Clone)]
pub struct ReceiptItem {
    pub name: String,
    pub unit: String,
    pub qty: f64,
    pub line_total: i64,
}

#[derive(Debug, Clone)]
pub enum ReceiptStatus {
    Unsettled,
    Paid,
    PaidReprint,
}

#[derive(Debug, Clone)]
pub struct ReceiptPayload {
    pub restaurant: RestaurantProfile,
    pub order_number: String,
    pub table_no: String,
    pub customer_name: String,
    pub order_type: String,
    pub waiter_name: String,
    pub cashier_name: String,
    pub created_at: String,
    pub items: Vec<ReceiptItem>,
    pub subtotal: i64,
    pub discount_total: i64,
    pub tax_lines: Vec<TaxLine>,
    pub total: i64,
    pub status: ReceiptStatus,
    pub payments: Vec<PaymentRecord>,
    pub full_cut: bool,
    pub kick_drawer: bool,
}

pub fn clean_ascii(val: &str) -> String {
    let replaced = val
        .trim()
        .replace('₦', "NGN ")
        .replace('—', "-")
        .replace('–', "-")
        .replace('·', "-")
        .replace('•', "-")
        .replace('\u{2018}', "'")
        .replace('\u{2019}', "'")
        .replace('\u{201c}', "\"")
        .replace('\u{201d}', "\"");
    replaced
        .chars()
        .filter(|c| c.is_ascii() && (*c >= ' ' || *c == '\t'))
        .collect()
}

pub fn fmt_kobo(kobo: i64) -> String {
    let neg = kobo < 0;
    let abs = kobo.unsigned_abs();
    let major = abs / 100;
    let minor = abs % 100;
    let major_str = fmt_thousands(major);
    if neg {
        format!("-{}.{:02}", major_str, minor)
    } else {
        format!("{}.{:02}", major_str, minor)
    }
}

fn fmt_thousands(n: u64) -> String {
    let s = n.to_string();
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, &b) in bytes.iter().enumerate() {
        if i > 0 && (bytes.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(b as char);
    }
    out
}

pub fn fmt_qty(qty: f64) -> String {
    format!("{:.2}", qty)
}

fn short_unit(unit: &str) -> String {
    let u = clean_ascii(unit);
    if u.is_empty() {
        return "Por".to_string();
    }
    let low = u.to_lowercase();
    if low.starts_with("portion") {
        "Por".to_string()
    } else if low.starts_with("bottle") {
        "Btl".to_string()
    } else if low.starts_with("glass") {
        "Gls".to_string()
    } else if low.starts_with("plate") {
        "Plt".to_string()
    } else if low.starts_with("piece") {
        "Pcs".to_string()
    } else {
        u.chars().take(6).collect()
    }
}

fn two_col(left: &str, right: &str) -> String {
    let mut l = clean_ascii(left);
    let r = clean_ascii(right);
    let max_left = LINE_WIDTH.saturating_sub(r.len() + 1).max(1);
    if l.len() > max_left {
        l.truncate(max_left);
    }
    let spaces = LINE_WIDTH.saturating_sub(l.len() + r.len()).max(1);
    format!("{}{}{}", l, " ".repeat(spaces), r)
}

fn wrap_ascii(text: &str, width: usize) -> Vec<String> {
    let clean = clean_ascii(text);
    if clean.is_empty() {
        return vec![String::new()];
    }
    let mut lines = Vec::new();
    let mut current = String::new();
    for word in clean.split_whitespace() {
        if current.is_empty() {
            if word.len() <= width {
                current.push_str(word);
            } else {
                let mut rest = word;
                while rest.len() > width {
                    lines.push(rest[..width].to_string());
                    rest = &rest[width..];
                }
                current.push_str(rest);
            }
        } else if current.len() + 1 + word.len() <= width {
            current.push(' ');
            current.push_str(word);
        } else {
            lines.push(current);
            current = String::new();
            let mut rest = word;
            while rest.len() > width {
                lines.push(rest[..width].to_string());
                rest = &rest[width..];
            }
            current.push_str(rest);
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }
    lines
}

fn short_ref(ref_str: &str) -> String {
    let s = clean_ascii(ref_str);
    if s.is_empty() {
        return "-".to_string();
    }
    let parts: Vec<&str> = s.split('-').collect();
    if parts.len() >= 2 {
        parts.last().unwrap_or(&"-").to_string()
    } else {
        s
    }
}

fn parse_dt(iso: &str) -> NaiveDateTime {
    NaiveDateTime::parse_from_str(iso, "%Y-%m-%dT%H:%M:%S")
        .or_else(|_| NaiveDateTime::parse_from_str(iso, "%Y-%m-%d %H:%M:%S"))
        .unwrap_or_else(|_| Local::now().naive_local())
}

fn fmt_date(dt: NaiveDateTime) -> String {
    dt.format("%m/%d/%Y").to_string()
}

fn fmt_time(dt: NaiveDateTime) -> String {
    let s = dt.format("%I:%M:%S %p").to_string();
    s.strip_prefix('0').unwrap_or(&s).to_string()
}

fn push_line(out: &mut Vec<u8>, line: &str) {
    out.extend_from_slice(line.as_bytes());
    out.push(b'\n');
}

fn dotted_total(label: &str, amount_str: &str) -> String {
    let block_width = 29usize;
    let dots = block_width
        .saturating_sub(label.len() + amount_str.len())
        .max(2);
    let row = format!("{}{}{}", label, ".".repeat(dots), amount_str);
    if row.len() >= LINE_WIDTH {
        row
    } else {
        format!("{}{}", " ".repeat(LINE_WIDTH - row.len()), row)
    }
}

pub fn build_escpos_docket(p: &DocketPayload) -> Vec<u8> {
    let eq_line = "=".repeat(LINE_WIDTH);
    let dt = parse_dt(&p.placed_at);
    let now = Local::now().naive_local();

    let mut out = Vec::with_capacity(1024);
    out.extend_from_slice(INIT_PRINTER);
    out.extend_from_slice(FONT_A);

    out.extend_from_slice(ALIGN_CENTER);
    out.extend_from_slice(BOLD_ON);
    push_line(&mut out, "BAR / RESTAURANT");
    out.extend_from_slice(BOLD_OFF);
    out.extend_from_slice(ALIGN_LEFT);

    if p.is_additional_round {
        push_line(&mut out, &two_col("DOCKET", &format!("ROUND {}", p.round_no)));
    } else {
        push_line(&mut out, "DOCKET");
    }
    push_line(&mut out, &eq_line);

    let table_val = if p.table_no.trim().is_empty() {
        "-".to_string()
    } else {
        clean_ascii(&p.table_no)
    };
    let kot_val = short_ref(&p.order_number);
    let cust_val = if p.customer_name.trim().is_empty() {
        "Guest".to_string()
    } else {
        clean_ascii(&p.customer_name).to_uppercase()
    };
    let otype = if p.order_type.trim().is_empty() {
        "Dine In".to_string()
    } else {
        clean_ascii(&p.order_type)
    };

    push_line(&mut out, &two_col(&format!("Table#: {}", table_val), &format!("KOT#: {}", kot_val)));
    push_line(&mut out, &two_col(&format!("Customer: {}", cust_val), &format!("Type: {}", otype)));
    push_line(&mut out, &format!("Waiter: {}", clean_ascii(&p.waiter_name)));
    push_line(&mut out, &two_col(&format!("Date: {}", fmt_date(dt)), &format!("Time: {}", fmt_time(dt))));
    push_line(&mut out, &eq_line);

    for it in &p.items {
        let qty_s = fmt_qty(it.qty);
        let unit_s = short_unit(&it.unit);
        let total_s = fmt_kobo(it.line_total);
        push_line(&mut out, &format!("Qty: {} {}", qty_s, unit_s));
        for (idx, line) in wrap_ascii(&it.name, LINE_WIDTH - 11).iter().enumerate() {
            let prefix = if idx == 0 { "Item Name: " } else { "           " };
            push_line(&mut out, &format!("{}{}", prefix, line));
        }
        if !it.notes.trim().is_empty() {
            let note = clean_ascii(&it.notes);
            let truncated: String = note.chars().take(LINE_WIDTH - 6).collect();
            push_line(&mut out, &format!("Note: {}", truncated));
        }
        push_line(&mut out, &format!("Total: {}", total_s));
        push_line(&mut out, &eq_line);
    }

    out.push(b'\n');
    push_line(&mut out, &format!("Cashier :{}", clean_ascii(&p.cashier_name)));
    push_line(&mut out, &format!("Printed Time :{}", fmt_time(now)));
    out.extend_from_slice(b"\n\n\n");
    out.extend_from_slice(if p.full_cut { CUT_FULL } else { CUT_PARTIAL });
    out
}

pub fn build_escpos_receipt(p: &ReceiptPayload) -> Vec<u8> {
    let eq_line = "=".repeat(LINE_WIDTH);
    let dash_line = "-".repeat(LINE_WIDTH);
    let dt = parse_dt(&p.created_at);
    let now = Local::now().naive_local();

    let mut out = Vec::with_capacity(2048);
    out.extend_from_slice(INIT_PRINTER);
    out.extend_from_slice(FONT_A);

    if p.kick_drawer {
        out.extend_from_slice(DRAWER_KICK);
    }

    // Centered Restaurant Header
    out.extend_from_slice(ALIGN_CENTER);
    out.extend_from_slice(BOLD_ON);
    let rname = if p.restaurant.name.trim().is_empty() {
        "HOSILA POS".to_string()
    } else {
        clean_ascii(&p.restaurant.name).to_uppercase()
    };
    push_line(&mut out, &rname);
    out.extend_from_slice(BOLD_OFF);

    let mut contact = Vec::new();
    if !p.restaurant.address.trim().is_empty() {
        contact.push(clean_ascii(&p.restaurant.address));
    }
    if !p.restaurant.phone.trim().is_empty() {
        contact.push(clean_ascii(&p.restaurant.phone));
    }
    if !p.restaurant.email.trim().is_empty() {
        contact.push(clean_ascii(&p.restaurant.email));
    }
    if !contact.is_empty() {
        for line in wrap_ascii(&contact.join(", "), 42) {
            push_line(&mut out, &line);
        }
    }
    if !p.restaurant.tin.trim().is_empty() {
        push_line(&mut out, &format!("TIN/VAT: {}", clean_ascii(&p.restaurant.tin)));
    }
    if !p.restaurant.receipt_header.trim().is_empty() {
        for line in wrap_ascii(&p.restaurant.receipt_header, 42) {
            push_line(&mut out, &line);
        }
    }

    out.push(b'\n');
    out.extend_from_slice(BOLD_ON);
    push_line(&mut out, "RECEIPT");
    out.extend_from_slice(BOLD_OFF);
    out.extend_from_slice(ALIGN_LEFT);
    push_line(&mut out, &eq_line);

    let rcpt_ref = short_ref(&p.order_number);
    let table_val = clean_ascii(&p.table_no);
    let waiter_val: String = clean_ascii(&p.waiter_name).chars().take(15).collect();
    let guest_val: String = if p.customer_name.trim().is_empty() {
        "GUEST".to_string()
    } else {
        clean_ascii(&p.customer_name).to_uppercase().chars().take(18).collect()
    };
    let otype = if p.order_type.trim().is_empty() {
        "Dine In".to_string()
    } else {
        clean_ascii(&p.order_type)
    };

    push_line(&mut out, &two_col(&format!("Receipt #: {}", rcpt_ref), &format!("Date: {}", fmt_date(dt))));
    if !table_val.is_empty() {
        push_line(&mut out, &two_col(&format!("Table #: {}", table_val), &format!("Time: {}", fmt_time(dt))));
    } else {
        push_line(&mut out, &two_col(&format!("Order Type: {}", otype), &format!("Time: {}", fmt_time(dt))));
    }
    if !waiter_val.is_empty() {
        push_line(&mut out, &two_col(&format!("Waiter: {}", waiter_val), &format!("Guest: {}", guest_val)));
        push_line(&mut out, &format!("Order Type: {}", otype));
    } else if guest_val != "GUEST" {
        push_line(&mut out, &format!("Customer: {}", guest_val));
    }
    push_line(&mut out, &eq_line);

    // Table Header: Item Name (22) | Qty (5) | Unit (8) | Amount (12) + 1 space = 48
    push_line(
        &mut out,
        &format!("{:<22}{:>5} {:<8}{:>12}", "Item Name", "Qty", "Unit", "Amount"),
    );
    push_line(&mut out, &eq_line);

    for it in &p.items {
        let name_lines = wrap_ascii(&it.name, 21);
        let qty_s = fmt_qty(it.qty);
        let unit_s: String = clean_ascii(if it.unit.is_empty() { "Portion" } else { &it.unit })
            .chars()
            .take(8)
            .collect();
        let amt_s = fmt_kobo(it.line_total);
        push_line(
            &mut out,
            &format!(
                "{:<22}{:>5} {:<8}{:>12}",
                name_lines.first().map(|s| s.as_str()).unwrap_or(""),
                qty_s,
                unit_s,
                amt_s
            ),
        );
        for extra in name_lines.iter().skip(1) {
            push_line(&mut out, extra);
        }
        out.push(b'\n');
    }

    push_line(&mut out, &eq_line);

    let bill_base = if !p.tax_lines.is_empty() || p.discount_total > 0 {
        p.subtotal
    } else {
        p.total
    };
    push_line(&mut out, &dotted_total("Bill Amount", &fmt_kobo(bill_base)));
    if p.discount_total > 0 {
        push_line(&mut out, &dotted_total("Discount", &format!("-{}", fmt_kobo(p.discount_total))));
    }
    for tx in &p.tax_lines {
        let tx_name: String = clean_ascii(&tx.name).chars().take(14).collect();
        push_line(&mut out, &dotted_total(&tx_name, &fmt_kobo(tx.amount)));
    }
    out.extend_from_slice(BOLD_ON);
    push_line(&mut out, &dotted_total("Payable", &fmt_kobo(p.total)));
    out.extend_from_slice(BOLD_OFF);
    push_line(&mut out, &eq_line);

    // Status line
    let status_label = match p.status {
        ReceiptStatus::Unsettled => "UNSETTLED",
        ReceiptStatus::Paid => "PAID",
        ReceiptStatus::PaidReprint => "PAID - REPRINT",
    };
    out.extend_from_slice(ALIGN_CENTER);
    out.extend_from_slice(BOLD_ON);
    push_line(&mut out, status_label);
    out.extend_from_slice(BOLD_OFF);
    out.extend_from_slice(ALIGN_LEFT);
    push_line(&mut out, &dash_line);

    // Footer
    out.extend_from_slice(ALIGN_CENTER);
    match p.status {
        ReceiptStatus::Unsettled => {
            push_line(&mut out, "This is not a receipt of payment");
        }
        ReceiptStatus::Paid | ReceiptStatus::PaidReprint => {
            let footer = if p.restaurant.receipt_footer.trim().is_empty() {
                "Thank You for your Patronage".to_string()
            } else {
                clean_ascii(&p.restaurant.receipt_footer)
            };
            for line in wrap_ascii(&footer, 44) {
                push_line(&mut out, &line);
            }
        }
    }
    out.extend_from_slice(ALIGN_LEFT);

    push_line(&mut out, &format!("Cashier: {}", clean_ascii(&p.cashier_name)));
    push_line(&mut out, &format!("Bill Printed Time: {}", fmt_time(now)));

    match p.status {
        ReceiptStatus::Unsettled => {
            push_line(&mut out, "Payment Type: ");
        }
        ReceiptStatus::Paid | ReceiptStatus::PaidReprint => {
            let active_pays: Vec<&PaymentRecord> = p.payments.iter().filter(|x| !x.refunded).collect();
            if active_pays.len() <= 1 {
                let ptype = active_pays
                    .first()
                    .map(|x| clean_ascii(&x.method_name))
                    .unwrap_or_default();
                push_line(&mut out, &format!("Payment Type: {}", ptype));
                if let Some(pay) = active_pays.first() {
                    if pay.change > 0 {
                        push_line(&mut out, &two_col("Tendered:", &fmt_kobo(pay.tendered)));
                        push_line(&mut out, &two_col("Change:", &fmt_kobo(pay.change)));
                    }
                }
            } else {
                push_line(&mut out, "Payment Breakdown:");
                let mut total_change = 0i64;
                for pay in &active_pays {
                    push_line(&mut out, &two_col(&format!("  {}", clean_ascii(&pay.method_name)), &fmt_kobo(pay.amount)));
                    total_change += pay.change;
                }
                if total_change > 0 {
                    push_line(&mut out, &two_col("Change:", &fmt_kobo(total_change)));
                }
            }
        }
    }

    // Print scannable Code 128 order barcode on settled receipts for instant Returns
    if matches!(p.status, ReceiptStatus::Paid | ReceiptStatus::PaidReprint) && !p.order_number.trim().is_empty() {
        out.push(b'\n');
        crate::print::labels::append_escpos_barcode(&mut out, &p.order_number);
    }

    out.extend_from_slice(b"\n\n\n");
    out.extend_from_slice(if p.full_cut { CUT_FULL } else { CUT_PARTIAL });
    out
}

pub fn build_escpos_test_page(restaurant_name: &str, full_cut: bool, kick_drawer: bool) -> Vec<u8> {
    let eq_line = "=".repeat(LINE_WIDTH);
    let now = Local::now().naive_local();
    let mut out = Vec::with_capacity(512);
    out.extend_from_slice(INIT_PRINTER);
    out.extend_from_slice(FONT_A);
    if kick_drawer {
        out.extend_from_slice(DRAWER_KICK);
    }
    out.extend_from_slice(ALIGN_CENTER);
    out.extend_from_slice(BOLD_ON);
    push_line(&mut out, &clean_ascii(restaurant_name).to_uppercase());
    push_line(&mut out, "HOSILA POS - PRINTER TEST");
    out.extend_from_slice(BOLD_OFF);
    out.extend_from_slice(ALIGN_LEFT);
    push_line(&mut out, &eq_line);
    push_line(&mut out, "123456789012345678901234567890123456789012345678");
    push_line(&mut out, &two_col("Paper Width:", "80mm (48 cols)"));
    push_line(&mut out, &two_col("Cut Mode:", if full_cut { "Full Cut" } else { "Partial Cut" }));
    push_line(&mut out, &two_col("Date:", &fmt_date(now)));
    push_line(&mut out, &two_col("Time:", &fmt_time(now)));
    push_line(&mut out, &eq_line);
    out.extend_from_slice(ALIGN_CENTER);
    push_line(&mut out, "Printer connection OK");
    out.extend_from_slice(b"\n\n\n");
    out.extend_from_slice(if full_cut { CUT_FULL } else { CUT_PARTIAL });
    out
}

pub fn build_escpos_sales_summary(restaurant: &RestaurantProfile, report: &SalesReport, full_cut: bool) -> Vec<u8> {
    let eq_line = "=".repeat(LINE_WIDTH);
    let dash_line = "-".repeat(LINE_WIDTH);
    let now = Local::now().naive_local();
    let mut out = Vec::with_capacity(2048);
    out.extend_from_slice(INIT_PRINTER);
    out.extend_from_slice(FONT_A);
    out.extend_from_slice(ALIGN_CENTER);
    out.extend_from_slice(BOLD_ON);
    push_line(&mut out, &clean_ascii(&restaurant.name).to_uppercase());
    push_line(&mut out, "SALES SUMMARY REPORT");
    out.extend_from_slice(BOLD_OFF);
    push_line(&mut out, &format!("{} to {}", clean_ascii(&report.date_from), clean_ascii(&report.date_to)));
    out.extend_from_slice(ALIGN_LEFT);
    push_line(&mut out, &eq_line);
    push_line(&mut out, &two_col("Orders Settled:", &report.orders_count.to_string()));
    if report.retail_subtotal > 0 || !report.retail.is_empty() {
        push_line(&mut out, &two_col("Retail Sales:", &fmt_kobo(report.retail_subtotal)));
    }
    if report.drinks_subtotal > 0 || !report.drinks.is_empty() {
        push_line(&mut out, &two_col("Drinks Sales:", &fmt_kobo(report.drinks_subtotal)));
    }
    if report.food_subtotal > 0 || !report.food.is_empty() {
        push_line(&mut out, &two_col("Food Sales:", &fmt_kobo(report.food_subtotal)));
    }
    if report.discount_total > 0 {
        push_line(&mut out, &two_col("Discounts:", &format!("-{}", fmt_kobo(report.discount_total))));
    }
    push_line(&mut out, &two_col("Tax Total:", &fmt_kobo(report.tax_total)));
    out.extend_from_slice(BOLD_ON);
    push_line(&mut out, &two_col("GRAND TOTAL:", &fmt_kobo(report.grand_total)));
    out.extend_from_slice(BOLD_OFF);
    push_line(&mut out, &dash_line);
    push_line(&mut out, "BY PAYMENT METHOD");
    for pm in &report.by_payment_method {
        push_line(&mut out, &two_col(&format!("{} ({})", clean_ascii(&pm.name), pm.count), &fmt_kobo(pm.amount)));
    }
    if !report.by_waiter.is_empty() {
        push_line(&mut out, &dash_line);
        push_line(&mut out, "BY WAITER");
        for w in &report.by_waiter {
            push_line(&mut out, &two_col(&format!("{} ({})", clean_ascii(&w.name), w.count), &fmt_kobo(w.amount)));
        }
    }
    if report.by_lane.len() > 1 {
        push_line(&mut out, &dash_line);
        push_line(&mut out, "BY LANE");
        for l in &report.by_lane {
            push_line(&mut out, &two_col(&format!("{} ({})", clean_ascii(&l.name), l.count), &fmt_kobo(l.amount)));
        }
    }
    push_line(&mut out, &eq_line);
    push_line(&mut out, &format!("Printed: {} {}", fmt_date(now), fmt_time(now)));
    out.extend_from_slice(b"\n\n\n");
    out.extend_from_slice(if full_cut { CUT_FULL } else { CUT_PARTIAL });
    out
}

pub fn build_escpos_shift_report(restaurant: &RestaurantProfile, report: &ShiftReport, full_cut: bool) -> Vec<u8> {
    let eq_line = "=".repeat(LINE_WIDTH);
    let dash_line = "-".repeat(LINE_WIDTH);
    let now = Local::now().naive_local();
    let mut out = Vec::with_capacity(1536);
    out.extend_from_slice(INIT_PRINTER);
    out.extend_from_slice(FONT_A);
    out.extend_from_slice(ALIGN_CENTER);
    out.extend_from_slice(BOLD_ON);
    push_line(&mut out, &clean_ascii(&restaurant.name).to_uppercase());
    push_line(&mut out, &clean_ascii(&report.report_type));
    out.extend_from_slice(BOLD_OFF);
    out.extend_from_slice(ALIGN_LEFT);
    push_line(&mut out, &eq_line);
    push_line(&mut out, &two_col("Shift #:", &report.shift.id.to_string()));
    if !report.shift.lane_name.trim().is_empty() {
        push_line(&mut out, &two_col("Lane:", &clean_ascii(&report.shift.lane_name)));
    }
    push_line(&mut out, &two_col("Opened By:", &clean_ascii(&report.shift.opened_by_name)));
    push_line(&mut out, &two_col("Opened At:", &clean_ascii(&report.shift.opened_at)));
    if let Some(ref closed) = report.shift.closed_at {
        push_line(&mut out, &two_col("Closed By:", &clean_ascii(&report.shift.closed_by_name)));
        push_line(&mut out, &two_col("Closed At:", &clean_ascii(closed)));
    }
    push_line(&mut out, &dash_line);
    push_line(&mut out, &two_col("Opening Float:", &fmt_kobo(report.shift.opening_float)));
    push_line(&mut out, &two_col("Cash Sales:", &fmt_kobo(report.cash_sales)));
    push_line(&mut out, &two_col("Safe Drops:", &format!("-{}", fmt_kobo(report.total_safe_drops))));
    push_line(&mut out, &two_col("Payouts:", &format!("-{}", fmt_kobo(report.total_payouts))));
    out.extend_from_slice(BOLD_ON);
    push_line(&mut out, &two_col("Expected Cash:", &fmt_kobo(report.expected_cash)));
    if let Some(counted) = report.counted_cash {
        push_line(&mut out, &two_col("Counted Cash:", &fmt_kobo(counted)));
    }
    if let Some(var) = report.cash_variance {
        push_line(&mut out, &two_col("Cash Variance:", &fmt_kobo(var)));
    }
    out.extend_from_slice(BOLD_OFF);
    push_line(&mut out, &dash_line);
    push_line(&mut out, "PAYMENT TOTALS");
    for m in &report.method_totals {
        push_line(&mut out, &two_col(&format!("{} ({})", clean_ascii(&m.name), m.count), &fmt_kobo(m.amount)));
    }
    push_line(&mut out, &dash_line);
    push_line(&mut out, &two_col("Total Sales:", &fmt_kobo(report.total_sales)));
    push_line(&mut out, &two_col("Orders:", &report.orders_count.to_string()));
    push_line(&mut out, &two_col("Discounts:", &fmt_kobo(report.discount_total)));
    push_line(&mut out, &two_col("Voided Items:", &format!("{} ({})", report.voided_items_count, fmt_kobo(report.voided_items_value))));
    push_line(&mut out, &eq_line);
    push_line(&mut out, &format!("Printed: {} {}", fmt_date(now), fmt_time(now)));
    out.extend_from_slice(b"\n\n\n");
    out.extend_from_slice(if full_cut { CUT_FULL } else { CUT_PARTIAL });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn docket_contains_waiter_cashier_and_no_room() {
        let bytes = build_escpos_docket(&DocketPayload {
            order_number: "POS-0123".into(),
            round_no: 2,
            is_additional_round: true,
            table_no: "5".into(),
            customer_name: "John".into(),
            order_type: "Dine In".into(),
            waiter_name: "Musa".into(),
            cashier_name: "Amaka".into(),
            placed_at: "2026-12-25T15:59:06".into(),
            items: vec![DocketItem {
                name: "Star Lager".into(),
                unit: "Bottle".into(),
                qty: 2.0,
                line_total: 160_000,
                notes: "chilled".into(),
            }],
            full_cut: false,
        });
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("BAR / RESTAURANT"));
        assert!(text.contains("ROUND 2"));
        assert!(text.contains("Waiter: Musa"));
        assert!(text.contains("Cashier :Amaka"));
        assert!(text.contains("1,600.00"));
        assert!(!text.to_lowercase().contains("room"));
        assert!(bytes.ends_with(CUT_PARTIAL));
    }

    #[test]
    fn receipt_statuses_and_ascii_clean() {
        let base = ReceiptPayload {
            restaurant: RestaurantProfile {
                name: "Hosila Lounge".into(),
                address: "12 Marina Rd".into(),
                phone: "08012345678".into(),
                email: "".into(),
                tin: "TIN-999".into(),
                currency: "NGN".into(),
                receipt_header: "".into(),
                receipt_footer: "Thank You for your Patronage".into(),
            },
            order_number: "POS-0005".into(),
            table_no: "3".into(),
            customer_name: "Ada".into(),
            order_type: "Dine In".into(),
            waiter_name: "Musa".into(),
            cashier_name: "Amaka".into(),
            created_at: "2026-12-25T16:00:00".into(),
            items: vec![ReceiptItem {
                name: "Jollof Rice".into(),
                unit: "Portion".into(),
                qty: 1.0,
                line_total: 250_000,
            }],
            subtotal: 250_000,
            discount_total: 0,
            tax_lines: vec![],
            total: 250_000,
            status: ReceiptStatus::Unsettled,
            payments: vec![],
            full_cut: true,
            kick_drawer: false,
        };
        let bytes = build_escpos_receipt(&base);
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("UNSETTLED"));
        assert!(text.contains("This is not a receipt of payment"));
        assert!(text.contains("Waiter: Musa"));
        assert!(text.contains("Cashier: Amaka"));
        assert!(!text.to_lowercase().contains("room"));
        assert!(bytes.ends_with(CUT_FULL));
    }
}
