pub mod escpos;
pub mod labels;
pub mod queue;
pub mod spool;

use rusqlite::Connection;

use crate::db::{get_setting, get_setting_bool, get_setting_i64};
use crate::print::escpos::RestaurantProfile;

pub fn label_dimensions(conn: &Connection) -> (u32, u32) {
    let w = get_setting_i64(conn, "label_width_mm", 50).clamp(30, 100) as u32;
    let h = get_setting_i64(conn, "label_height_mm", 30).clamp(20, 80) as u32;
    (w, h)
}

pub fn load_restaurant_profile(conn: &Connection) -> RestaurantProfile {
    RestaurantProfile {
        name: get_setting(conn, "restaurant_name"),
        address: get_setting(conn, "restaurant_address"),
        phone: get_setting(conn, "restaurant_phone"),
        email: get_setting(conn, "restaurant_email"),
        tin: get_setting(conn, "restaurant_tin"),
        currency: {
            let c = get_setting(conn, "currency");
            if c.trim().is_empty() { "NGN".into() } else { c }
        },
        receipt_header: get_setting(conn, "receipt_header"),
        receipt_footer: get_setting(conn, "receipt_footer"),
    }
}

pub fn is_full_cut(conn: &Connection) -> bool {
    get_setting(conn, "printer_cut_mode").trim().eq_ignore_ascii_case("full")
}

pub fn is_drawer_kick_enabled(conn: &Connection) -> bool {
    get_setting_bool(conn, "printer_drawer_kick")
}
