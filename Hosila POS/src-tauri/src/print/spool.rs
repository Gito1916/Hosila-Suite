use std::io::Write;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::time::Duration;

use crate::error::{AppError, AppResult};
use crate::models::WindowsPrinterInfo;

pub fn send_raw_tcp(host: &str, port: u16, data: &[u8]) -> AppResult<()> {
    let addr_str = format!("{}:{}", host.trim(), port);
    let addrs: Vec<SocketAddr> = addr_str
        .to_socket_addrs()
        .map_err(|e| AppError::Print(format!("Invalid printer address '{}': {}", addr_str, e)))?
        .collect();
    let addr = addrs
        .first()
        .ok_or_else(|| AppError::Print(format!("Could not resolve printer address '{}'", addr_str)))?;
    let mut stream = TcpStream::connect_timeout(addr, Duration::from_secs(4))
        .map_err(|e| AppError::Print(format!("Could not connect to printer {}: {}", addr_str, e)))?;
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    stream
        .write_all(data)
        .map_err(|e| AppError::Print(format!("Failed writing to TCP printer {}: {}", addr_str, e)))?;
    stream
        .flush()
        .map_err(|e| AppError::Print(format!("Failed flushing TCP printer {}: {}", addr_str, e)))?;
    Ok(())
}

#[cfg(windows)]
pub fn send_raw_windows_printer(printer_name: &str, data: &[u8], doc_name: &str) -> AppResult<()> {
    use std::ffi::c_void;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Graphics::Printing::{
        ClosePrinter, EndDocPrinter, EndPagePrinter, OpenPrinterW, StartDocPrinterW,
        StartPagePrinter, WritePrinter, DOC_INFO_1W,
    };

    if printer_name.trim().is_empty() {
        return Err(AppError::Print("No Windows printer selected in Settings.".into()));
    }

    let mut pname_w: Vec<u16> = printer_name.encode_utf16().chain(std::iter::once(0)).collect();
    let mut doc_w: Vec<u16> = doc_name.encode_utf16().chain(std::iter::once(0)).collect();
    let mut raw_w: Vec<u16> = "RAW".encode_utf16().chain(std::iter::once(0)).collect();

    unsafe {
        let mut handle = HANDLE::default();
        OpenPrinterW(PCWSTR(pname_w.as_mut_ptr()), &mut handle, None).map_err(|e| {
            AppError::Print(format!("Could not open Windows printer '{}': {}", printer_name, e))
        })?;

        let res = (|| -> AppResult<()> {
            let doc_info = DOC_INFO_1W {
                pDocName: PWSTR(doc_w.as_mut_ptr()),
                pOutputFile: PWSTR::null(),
                pDatatype: PWSTR(raw_w.as_mut_ptr()),
            };
            let job_id = StartDocPrinterW(
                handle,
                1,
                &doc_info as *const DOC_INFO_1W,
            );
            if job_id == 0 {
                return Err(AppError::Print(format!(
                    "StartDocPrinter failed for '{}'",
                    printer_name
                )));
            }

            let page_res = (|| -> AppResult<()> {
                if !StartPagePrinter(handle).as_bool() {
                    return Err(AppError::Print("StartPagePrinter failed".into()));
                }
                let mut written: u32 = 0;
                let ok = WritePrinter(
                    handle,
                    data.as_ptr() as *const c_void,
                    data.len() as u32,
                    &mut written,
                );
                let _ = EndPagePrinter(handle);
                if !ok.as_bool() {
                    return Err(AppError::Print("WritePrinter failed".into()));
                }
                Ok(())
            })();

            let _ = EndDocPrinter(handle);
            page_res
        })();

        let _ = ClosePrinter(handle);
        res
    }
}

#[cfg(not(windows))]
pub fn send_raw_windows_printer(_printer_name: &str, _data: &[u8], _doc_name: &str) -> AppResult<()> {
    Err(AppError::Print(
        "Windows raw spooler printing is only supported on Windows.".into(),
    ))
}

#[cfg(windows)]
pub fn list_windows_printers() -> Vec<WindowsPrinterInfo> {
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Graphics::Printing::{
        EnumPrintersW, GetDefaultPrinterW, PRINTER_ENUM_CONNECTIONS, PRINTER_ENUM_LOCAL,
        PRINTER_INFO_2W,
    };

    unsafe {
        // Default printer name
        let mut def_len: u32 = 0;
        let _ = GetDefaultPrinterW(PWSTR::null(), &mut def_len);
        let default_name = if def_len > 0 {
            let mut buf = vec![0u16; def_len as usize];
            if GetDefaultPrinterW(PWSTR(buf.as_mut_ptr()), &mut def_len).as_bool() {
                pwstr_to_string(PWSTR(buf.as_mut_ptr()))
            } else {
                String::new()
            }
        } else {
            String::new()
        };

        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let mut needed: u32 = 0;
        let mut returned: u32 = 0;
        let _ = EnumPrintersW(flags, PCWSTR::null(), 2, None, &mut needed, &mut returned);
        if needed == 0 {
            return Vec::new();
        }
        let mut buf = vec![0u8; needed as usize];
        if EnumPrintersW(
            flags,
            PCWSTR::null(),
            2,
            Some(buf.as_mut_slice()),
            &mut needed,
            &mut returned,
        )
        .is_err()
        {
            return Vec::new();
        }

        let slice = std::slice::from_raw_parts(
            buf.as_ptr() as *const PRINTER_INFO_2W,
            returned as usize,
        );
        let mut list = Vec::with_capacity(slice.len());
        for info in slice {
            let name = pwstr_to_string(info.pPrinterName);
            if name.is_empty() {
                continue;
            }
            let port = pwstr_to_string(info.pPortName);
            let is_default = !default_name.is_empty() && name.eq_ignore_ascii_case(&default_name);
            list.push(WindowsPrinterInfo {
                name,
                port,
                is_default,
            });
        }
        list.sort_by(|a, b| b.is_default.cmp(&a.is_default).then(a.name.cmp(&b.name)));
        list
    }
}

#[cfg(windows)]
unsafe fn pwstr_to_string(ptr: windows::core::PWSTR) -> String {
    if ptr.is_null() {
        return String::new();
    }
    let mut len = 0usize;
    while *ptr.0.add(len) != 0 {
        len += 1;
    }
    let slice = std::slice::from_raw_parts(ptr.0, len);
    String::from_utf16_lossy(slice).trim().to_string()
}

#[cfg(not(windows))]
pub fn list_windows_printers() -> Vec<WindowsPrinterInfo> {
    Vec::new()
}
