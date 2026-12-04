# Hosila PMS — Release Notes

## Version 1.1.0
**Release Date:** December 4, 2026  
**Installer:** `Hosila-PMS-Setup.exe` (`Windows x64`, Standalone Host + LAN Edition)

> **Safe Non-Destructive Upgrade (v1.0.0 → v1.1.0):**  
> Running `Hosila-PMS-Setup.exe` on a PC with an existing `v1.0.0` installation automatically enters **Upgrade Mode**. It creates a pre-upgrade ZIP backup of your hotel database in `C:\ProgramData\Hosila PMS\data\backups\`, updates only the application and runtime files, and preserves all rooms, guests, stays, folios, menu items, staff accounts, accounting ledgers, and license data.

---

### Added
- **Finance Sales Tab (`Restaurant Sales` & `Room Sales`):**
  - Added a dedicated **Sales** tab inside **Finance** with **Restaurant Sales** and **Room Sales** sub-tabs for any selected date range.
  - **Restaurant Sales** breaks down every item sold with **Item Code**, **Item**, **Units** (`Portion`, `Bottle`, `Can`, `Shot`, `Glass`, `Plate`, `Bowl`, etc.), **Unit Price**, **Units Sold**, and **Total Amount**.
  - **Room Sales** breaks down room revenue by **Room**, **Category / Rack Rate**, **Rate Sold** (highlighting discounted or premium rates), **Units Sold** (room-nights), and **Total Sales**.
  - Click any column header in either table to sort from **most to least** or **least to most** (ascending/descending), filter with quick search, and export or print the exact visible rows and totals.
- **Bulk Restaurant Menu Import (CSV / Excel / Google Sheets):**
  - Added **Import Menu (CSV)** in **Settings → Restaurant Menu** so properties can migrate an existing menu in seconds instead of adding items one by one.
  - Includes a built-in column format guide (`item_code`, `name`, `category`, `unit`, `price`, `description`, `available`), a downloadable **CSV Template**, CSV/TSV file upload or direct spreadsheet copy-paste, live row validation preview, and duplicate handling (**Skip** or **Update** existing items).
- **Menu Item Codes & Serving Units:**
  - Added **Item Code** (SKU/PLU) and **Unit / Measure** (`Portion`, `Bottle`, `Can`, `Shot`, `Glass`, `Plate`, `Bowl`, `Cup`, `Pack`, `Slice`, `Whole`, `Jug`, `Carafe`) to Restaurant Menu items and POS order records.
- **Admin & Staff Password Reset + Host PC Recovery:**
  - Added **Reset Password / Change Password** directly in **Settings → Staff & Shifts** for Management and Accountant accounts.
  - Added a **"Forgot admin or staff password?"** recovery workflow on the Sign-In screen using the Host PC's private recovery key (`host-recovery-key.txt` in the Data Folder), plus Management controls in Settings to reveal, copy, or regenerate the key.
- **Show / Hide Password Toggle (Eye Icon):**
  - Added a password visibility eye toggle to the **Sign-In** screen, **Initial Setup / Onboarding** password fields, **Host Password Recovery**, **Add Staff Account**, and **Reset Password** modals so staff can verify what they type before submitting.
- **Stop Local Server & Pause / Resume LAN Sync Controls:**
  - Added a **LAN Sync Active / Paused** toggle in **Settings → LAN Sync** to temporarily restrict access to the Host PC without shutting down the server.
  - Added a **Stop Local Server** button (with confirmation) in **Settings → LAN Sync** for Management, plus a **Stop Local Server / Start Local Server** option directly in the Windows System Tray menu.

---

### Changed & Improved
- **Higher-Contrast, Easier-to-Read Typography:**
  - Deepened primary and secondary text contrast across both **Light Mode** and **Dark Mode** (labels, table headers, muted captions, badges, and input placeholders) and tuned font rendering for sharper legibility on Windows monitors.
- **Guest Directory Column Sorting:**
  - Every column header in the **Guest Directory** table (**Guest Name**, **Contact**, **Document ID**, **Stays**, **Lifetime Spend**) is now clickable to reorder guests ascending or descending across all pages and within any lodging date filter.
- **WYSIWYG Table Printing & Excel Export:**
  - Printing or exporting to Excel (`.xlsx`) from the **Guest Directory** or **Finance → Sales** tabs now outputs a clean, structured table containing the exact filtered columns, rows, sort order, and totals currently shown on screen rather than a page snapshot.

---

### Fixed
- **Duplicate Server Instance `EADDRINUSE` Crash (`0.0.0.0:3000`):**
  - Fixed an issue where launching Hosila PMS while an elevated instance was already running (or waking from sleep under load) could attempt to start a second server process and emit an unhandled `WebSocketServer` `EADDRINUSE` stack trace in `server.log`.
  - Added graceful error handling on both HTTP and WebSocket servers, improved single-instance Mutex and `/api/health` port checks in the Windows launcher, and added clean `server.pid` tracking for reliable stop/restart lifecycle management.
