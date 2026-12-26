use crate::error::{AppError, AppResult};
use crate::print::escpos::{clean_ascii, fmt_kobo};

const ESC: u8 = 0x1b;
const GS: u8 = 0x1d;
pub const DRAWER_KICK_BYTES: &[u8] = &[ESC, b'p', 0x00, 25, 250];

/// Computes the standard GS1 EAN-13 check digit for a 12-digit numeric prefix.
pub fn compute_ean13_check_digit(digits12: &str) -> AppResult<char> {
    if digits12.len() != 12 || !digits12.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::Validation("EAN-13 prefix must be exactly 12 digits.".into()));
    }
    let mut sum: u32 = 0;
    for (idx, ch) in digits12.chars().enumerate() {
        let d = ch.to_digit(10).unwrap_or(0);
        sum += if idx % 2 == 0 { d } else { d * 3 };
    }
    let check = (10 - (sum % 10)) % 10;
    Ok(char::from_digit(check, 10).unwrap_or('0'))
}

pub fn is_valid_ean13(code: &str) -> bool {
    if code.len() != 13 || !code.chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    let Ok(expected) = compute_ean13_check_digit(&code[..12]) else {
        return false;
    };
    code.chars().nth(12) == Some(expected)
}

/// Generates an internal non-weighed EAN-13 barcode (prefix 20 + 10-digit ID + check digit).
pub fn build_internal_ean13(seq: i64) -> AppResult<String> {
    let body = format!("20{:010}", seq.max(1) % 10_000_000_000);
    let check = compute_ean13_check_digit(&body)?;
    Ok(format!("{body}{check}"))
}

/// Encodes a weighed-item EAN-13 barcode:
/// `29` + 5-digit PLU + 5-digit weight in grams (up to 99.999 kg) + 1 check digit = 13 digits.
pub fn build_weighed_ean13(plu: &str, weight_kg: f64) -> AppResult<String> {
    if weight_kg <= 0.0 || !weight_kg.is_finite() {
        return Err(AppError::Validation("Weight must be greater than zero.".into()));
    }
    let grams = (weight_kg * 1000.0).round() as i64;
    if grams <= 0 || grams > 99_999 {
        return Err(AppError::Validation(
            "Weighed label supports 0.001 kg to 99.999 kg.".into(),
        ));
    }
    let plu_num: u64 = plu
        .trim()
        .parse()
        .map_err(|_| AppError::Validation("Weighed item PLU must be numeric (1–99999).".into()))?;
    if plu_num == 0 || plu_num > 99_999 {
        return Err(AppError::Validation("PLU must be between 00001 and 99999.".into()));
    }
    let prefix12 = format!("29{:05}{:05}", plu_num, grams);
    let check = compute_ean13_check_digit(&prefix12)?;
    Ok(format!("{prefix12}{check}"))
}

/// Decodes a prefix-29 weighed EAN-13 barcode into `(5-digit PLU, weight_kg)`.
pub fn decode_weighed_ean13(raw: &str) -> Option<(String, f64)> {
    let code = raw.trim();
    if !code.starts_with("29") || !is_valid_ean13(code) {
        return None;
    }
    let plu = code[2..7].to_string();
    let grams: u64 = code[7..12].parse().ok()?;
    if grams == 0 {
        return None;
    }
    Some((plu, (grams as f64) / 1000.0))
}

#[derive(Debug, Clone)]
pub struct BarcodeLabelPayload {
    pub store_name: String,
    pub item_name: String,
    pub subtitle: String, // e.g. "1.350 kg @ 4,500/kg" or "Bottle"
    pub price_kobo: i64,
    pub currency: String,
    pub barcode: String,
    pub width_mm: u32,
    pub height_mm: u32,
    pub copies: u32,
}

fn sanitize_quoted(val: &str, max_len: usize) -> String {
    clean_ascii(val)
        .replace('"', "'")
        .chars()
        .take(max_len)
        .collect()
}

/// Builds TSPL2 commands (Xprinter XP-365B/370B/420B, Gprinter, TSC, Rongta).
/// Standard 203 DPI = 8 dots per mm.
pub fn build_tspl_label(p: &BarcodeLabelPayload) -> Vec<u8> {
    let w = p.width_mm.clamp(30, 100);
    let h = p.height_mm.clamp(20, 80);
    let copies = p.copies.clamp(1, 50);

    let store = sanitize_quoted(&p.store_name, 26);
    let name = sanitize_quoted(&p.item_name, 26);
    let sub = sanitize_quoted(&p.subtitle, 28);
    let price = format!("{} {}", clean_ascii(&p.currency), fmt_kobo(p.price_kobo));
    let code = clean_ascii(&p.barcode);
    let sym = if is_valid_ean13(&code) { "EAN13" } else { "128" };

    let mut cmd = String::new();
    cmd.push_str(&format!("SIZE {} mm, {} mm\r\n", w, h));
    cmd.push_str("GAP 2 mm, 0 mm\r\n");
    cmd.push_str("DIRECTION 1\r\n");
    cmd.push_str("CLS\r\n");
    if !store.is_empty() {
        cmd.push_str(&format!("TEXT 16,10,\"1\",0,1,1,\"{}\"\r\n", store));
    }
    cmd.push_str(&format!("TEXT 16,32,\"2\",0,1,1,\"{}\"\r\n", name));
    if !sub.is_empty() {
        cmd.push_str(&format!("TEXT 16,60,\"1\",0,1,1,\"{}\"\r\n", sub));
    }
    cmd.push_str(&format!("TEXT 16,84,\"3\",0,1,1,\"{}\"\r\n", price));
    // Barcode placed in lower half (readable human text below)
    let bar_y = if h >= 30 { 122 } else { 96 };
    let bar_h = if h >= 30 { 68 } else { 44 };
    cmd.push_str(&format!(
        "BARCODE 20,{},\"{}\",{},1,0,2,2,\"{}\"\r\n",
        bar_y, sym, bar_h, code
    ));
    cmd.push_str(&format!("PRINT {},1\r\n", copies));
    cmd.into_bytes()
}

/// Builds ZPL II commands (Zebra ZD220/GK420/ZD421).
pub fn build_zpl_label(p: &BarcodeLabelPayload) -> Vec<u8> {
    let w_dots = p.width_mm.clamp(30, 100) * 8;
    let h_dots = p.height_mm.clamp(20, 80) * 8;
    let copies = p.copies.clamp(1, 50);

    let store = clean_ascii(&p.store_name).replace('^', " ").chars().take(26).collect::<String>();
    let name = clean_ascii(&p.item_name).replace('^', " ").chars().take(26).collect::<String>();
    let sub = clean_ascii(&p.subtitle).replace('^', " ").chars().take(28).collect::<String>();
    let price = format!("{} {}", clean_ascii(&p.currency), fmt_kobo(p.price_kobo));
    let code = clean_ascii(&p.barcode);

    let bar_cmd = if is_valid_ean13(&code) {
        format!("^FO24,116^BY2^BEN,64,Y,N^FD{}^FS", code)
    } else {
        format!("^FO24,116^BY2^BCN,64,Y,N,N^FD{}^FS", code)
    };

    let zpl = format!(
        "^XA^PW{}^LL{}\r\n^FO16,12^A0N,18,18^FD{}^FS\r\n^FO16,34^A0N,24,24^FD{}^FS\r\n^FO16,62^A0N,18,18^FD{}^FS\r\n^FO16,84^A0N,26,26^FD{}^FS\r\n{}\r\n^PQ{}\r\n^XZ\r\n",
        w_dots, h_dots, store, name, sub, price, bar_cmd, copies
    );
    zpl.into_bytes()
}

/// Builds a tear-off barcode label on a regular 80 mm ESC/POS thermal receipt printer.
pub fn build_escpos_80mm_label(p: &BarcodeLabelPayload, full_cut: bool) -> Vec<u8> {
    let copies = p.copies.clamp(1, 20);
    let mut out = Vec::with_capacity(512 * copies as usize);
    let code = clean_ascii(&p.barcode);
    let store = clean_ascii(&p.store_name);
    let name = clean_ascii(&p.item_name);
    let sub = clean_ascii(&p.subtitle);
    let price = format!("{} {}", clean_ascii(&p.currency), fmt_kobo(p.price_kobo));

    for _ in 0..copies {
        out.extend_from_slice(&[ESC, b'@', ESC, b'M', 0x00, ESC, b'a', 0x01]);
        if !store.is_empty() {
            out.extend_from_slice(store.as_bytes());
            out.push(b'\n');
        }
        out.extend_from_slice(&[ESC, b'E', 0x01]);
        out.extend_from_slice(name.as_bytes());
        out.push(b'\n');
        out.extend_from_slice(&[ESC, b'E', 0x00]);
        if !sub.is_empty() {
            out.extend_from_slice(sub.as_bytes());
            out.push(b'\n');
        }
        out.extend_from_slice(&[ESC, b'E', 0x01]);
        out.extend_from_slice(price.as_bytes());
        out.push(b'\n');
        out.extend_from_slice(&[ESC, b'E', 0x00]);

        // Print native ESC/POS barcode (EAN-13 if 13 digits, else Code 128)
        append_escpos_barcode(&mut out, &code);
        out.extend_from_slice(b"\n\n");
        out.extend_from_slice(if full_cut {
            &[GS, b'V', b'A', 0x00]
        } else {
            &[GS, b'V', b'A', 0x03]
        });
    }
    out
}

/// Appends centered ESC/POS native barcode (`GS k`): EAN-13 (m=67) or Code 128 Subset B (m=73).
pub fn append_escpos_barcode(out: &mut Vec<u8>, code: &str) {
    let clean = clean_ascii(code);
    if clean.is_empty() {
        return;
    }
    out.extend_from_slice(&[
        ESC, b'a', 0x01, // Center
        GS, b'H', 0x02,  // HRI text below barcode
        GS, b'h', 64,    // Barcode height = 64 dots
        GS, b'w', 2,     // Module width = 2
    ]);
    if is_valid_ean13(&clean) {
        let b = clean.as_bytes();
        out.extend_from_slice(&[GS, b'k', 67, b.len() as u8]);
        out.extend_from_slice(b);
    } else {
        // Code 128 Subset B: prefix `{B`
        let data = format!("{{B{}", clean);
        let b = data.as_bytes();
        if b.len() <= 255 {
            out.extend_from_slice(&[GS, b'k', 73, b.len() as u8]);
            out.extend_from_slice(b);
        }
    }
    out.push(b'\n');
    out.extend_from_slice(&[ESC, b'a', 0x00]); // Back to Left
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weighed_ean13_roundtrip_and_check_digit() {
        let code = build_weighed_ean13("00104", 1.35).unwrap();
        assert_eq!(code.len(), 13);
        assert!(code.starts_with("290010401350"));
        assert!(is_valid_ean13(&code));

        let (plu, weight) = decode_weighed_ean13(&code).expect("must decode weighed barcode");
        assert_eq!(plu, "00104");
        assert!((weight - 1.35).abs() < 1e-6);

        // Tampered digit fails validation
        let bad = format!("{}9", &code[..12]);
        if bad != code {
            assert!(decode_weighed_ean13(&bad).is_none());
        }
    }

    #[test]
    fn internal_ean13_and_tspl_zpl_generation() {
        let code = build_internal_ean13(42).unwrap();
        assert!(code.starts_with("200000000042"));
        assert!(is_valid_ean13(&code));

        let p = BarcodeLabelPayload {
            store_name: "Hosila Mart".into(),
            item_name: "Fresh Beef".into(),
            subtitle: "1.350 kg @ 4,500/kg".into(),
            price_kobo: 607_500,
            currency: "NGN".into(),
            barcode: code.clone(),
            width_mm: 50,
            height_mm: 30,
            copies: 2,
        };
        let tspl = String::from_utf8_lossy(&build_tspl_label(&p)).to_string();
        assert!(tspl.contains("SIZE 50 mm, 30 mm"));
        assert!(tspl.contains("\"EAN13\""));
        assert!(tspl.contains("PRINT 2,1"));

        let zpl = String::from_utf8_lossy(&build_zpl_label(&p)).to_string();
        assert!(zpl.contains("^XA"));
        assert!(zpl.contains("^BEN"));
        assert!(zpl.contains("^PQ2"));
    }
}
